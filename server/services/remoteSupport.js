import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { getSchemaVersion, getSetting, localDateString, setSetting } from '../db/database.js';
import { DEFAULT_SHOP_SETTINGS, DEFAULT_SYSTEM_SETTINGS } from '../db/seed.js';

const CHUNK_CHARS = 450_000;
const HEARTBEAT_MS = 45_000;
const PONG_TIMEOUT_MS = 15_000;
const CLOCK_DRIFT_WARN_MS = 5 * 60 * 1000;
const SUPPORT_SESSION_TTL_MS = 90_000;
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length'
]);

export function getOrCreateRemoteIdentity(db) {
  const existing = getSetting(db, 'remote_identity', null);
  if (existing && existing.installId && existing.installSecret) {
    return existing;
  }
  const identity = {
    installId: crypto.randomUUID(),
    installSecret: crypto.randomBytes(24).toString('hex')
  };
  setSetting(db, 'remote_identity', identity);
  return identity;
}

export function createRemoteSupportClient({
  db,
  getLocalPort,
  internalProxySecret,
  backupsDir,
  logger = null,
  appVersion = '1.3.1',
  relayUrlOverride = '',
  enrollSecret = '',
  wsImpl = globalThis.WebSocket,
  fetchImpl = globalThis.fetch
}) {
  const identity = getOrCreateRemoteIdentity(db);

  let ws = null;
  let stopped = false;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let pongTimer = null;
  let stableTimer = null;
  let backoffMs = 2000;
  let connected = false;
  let connecting = false;
  let lastConnectedAt = null;
  let lastError = '';
  let clockDriftMs = 0;
  let supportSessionUntil = 0;
  let supportActorName = '';
  let lastCloudBackupAt = getSetting(db, 'last_cloud_backup_at', null);
  let lastCloudBackupError = '';
  let pendingBackupReason = null;
  let uploadingBackup = false;

  const chat = {
    open: false,
    sessionId: null,
    adminName: 'Soporte Técnico',
    messages: [],
    unreadCount: 0
  };

  function getSysSettings() {
    return { ...DEFAULT_SYSTEM_SETTINGS, ...(getSetting(db, 'system', {}) || {}) };
  }

  function getRelayUrl() {
    if (relayUrlOverride) return relayUrlOverride.replace(/\/+$/, '');
    const sys = getSysSettings();
    return String(sys.cloudRelayUrl || DEFAULT_SYSTEM_SETTINGS.cloudRelayUrl).replace(/\/+$/, '');
  }

  function isEnabled() {
    const sys = getSysSettings();
    return sys.remoteSupportEnabled !== false;
  }

  function getShopName() {
    const shop = getSetting(db, 'shop', DEFAULT_SHOP_SETTINGS);
    return String(shop?.name || DEFAULT_SHOP_SETTINGS.name).trim();
  }

  function collectShopStats() {
    try {
      const today = localDateString();
      const ordersToday = Number(
        db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status != 'cancelled' AND created_at BETWEEN ? AND ?")
          .get(`${today} 00:00:00`, `${today} 23:59:59`)?.c
      ) || 0;
      const productsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM products WHERE active = 1').get()?.c) || 0;
      const openCash = Boolean(db.prepare("SELECT id FROM cash_sessions WHERE status = 'open' LIMIT 1").get());
      const recentErrorsCount = logger
        ? logger.readRecentEvents(20, ['ERROR', 'FATAL']).length
        : 0;
      let lastBackupAt = lastCloudBackupAt || null;
      return {
        ordersToday,
        productsCount,
        openCash,
        recentErrorsCount,
        lastBackupAt,
        freeMemMb: Math.round(os.freemem() / (1024 * 1024))
      };
    } catch {
      return {};
    }
  }

  function clearTimers() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
  }

  function sendJson(obj) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch (err) {
      lastError = err?.message || 'Error enviando datos al túnel.';
      return false;
    }
  }

  function scheduleReconnect() {
    if (stopped || !isEnabled()) return;
    if (reconnectTimer) return;
    const jitter = Math.floor(Math.random() * backoffMs * 0.25);
    const delayMs = backoffMs + jitter;
    backoffMs = Math.min(60_000, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
    if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
  }

  function startHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (!connected || !ws || ws.readyState !== 1) return;
      const sent = sendJson({
        type: 'ping',
        shopName: getShopName(),
        appVersion,
        stats: collectShopStats(),
        clientTimeMs: Date.now()
      });
      if (!sent) return;
      if (pongTimer) clearTimeout(pongTimer);
      pongTimer = setTimeout(() => {
        pongTimer = null;
        try { ws?.close(); } catch { /* ignore */ }
      }, PONG_TIMEOUT_MS);
      if (typeof pongTimer.unref === 'function') pongTimer.unref();
    }, HEARTBEAT_MS);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  }

  async function handleHttpReq(msg) {
    const reqId = msg.reqId;
    const method = String(msg.method || 'GET').toUpperCase();
    const rawPath = String(msg.path || '/');
    const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const port = getLocalPort();
    if (!port) {
      sendJson({
        type: 'http_res',
        reqId,
        status: 503,
        headers: { 'content-type': 'application/json' },
        bodyBase64: Buffer.from(JSON.stringify({ error: 'Servidor local no listo.' })).toString('base64')
      });
      return;
    }

    const remoteContext = msg.remoteContext || {};
    if (remoteContext.mode === 'support') {
      supportSessionUntil = Date.now() + SUPPORT_SESSION_TTL_MS;
      supportActorName = String(remoteContext.actorName || 'Soporte Técnico').slice(0, 80);
    }

    const reqHeaders = {};
    if (msg.headers && typeof msg.headers === 'object') {
      for (const [k, v] of Object.entries(msg.headers)) {
        const lower = k.toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host' || lower.startsWith('x-stocksys-')) continue;
        reqHeaders[k] = String(v);
      }
    }
    reqHeaders['x-stocksys-proxy-secret'] = internalProxySecret;
    reqHeaders['x-stocksys-remote-mode'] = remoteContext.mode === 'support' ? 'support' : 'owner';
    reqHeaders['x-stocksys-remote-readonly'] = remoteContext.readOnly ? '1' : '0';
    reqHeaders['x-stocksys-remote-actor'] = String(remoteContext.actorName || '');
    reqHeaders['x-stocksys-remote-shop-label'] = String(remoteContext.shopLabel || getShopName());

    const init = {
      method,
      headers: reqHeaders,
      redirect: 'manual'
    };
    if (method !== 'GET' && method !== 'HEAD' && msg.bodyBase64) {
      init.body = Buffer.from(msg.bodyBase64, 'base64');
    }

    try {
      const resp = await fetchImpl(`http://127.0.0.1:${port}${safePath}`, init);
      const resHeaders = {};
      resp.headers.forEach((v, k) => {
        const lower = k.toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'content-encoding') return;
        resHeaders[k] = v;
      });
      const arrayBuf = await resp.arrayBuffer();
      const bodyBase64 = Buffer.from(arrayBuf).toString('base64');

      if (bodyBase64.length <= CHUNK_CHARS) {
        sendJson({
          type: 'http_res',
          reqId,
          status: resp.status,
          headers: resHeaders,
          bodyBase64
        });
      } else {
        const totalChunks = Math.ceil(bodyBase64.length / CHUNK_CHARS);
        sendJson({
          type: 'http_res_start',
          reqId,
          status: resp.status,
          headers: resHeaders,
          totalChunks
        });
        for (let i = 0; i < totalChunks; i++) {
          const slice = bodyBase64.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS);
          sendJson({
            type: 'http_res_chunk',
            reqId,
            index: i,
            dataBase64: slice
          });
        }
        sendJson({ type: 'http_res_end', reqId });
      }
    } catch (err) {
      const errBody = Buffer.from(JSON.stringify({ error: `Error proxy local: ${err.message}` })).toString('base64');
      sendJson({
        type: 'http_res',
        reqId,
        status: 502,
        headers: { 'content-type': 'application/json' },
        bodyBase64: errBody
      });
    }
  }

  function handleMessage(rawData) {
    let msg = null;
    try {
      msg = JSON.parse(typeof rawData === 'string' ? rawData : rawData.toString());
    } catch {
      return;
    }
    if (!msg || !msg.type) return;

    if (msg.type === 'pong' || msg.type === 'hello_ack') {
      if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
      if (typeof msg.serverTimeMs === 'number' && Number.isFinite(msg.serverTimeMs)) {
        clockDriftMs = Date.now() - msg.serverTimeMs;
      }
      if (msg.type === 'hello_ack' && msg.chat && typeof msg.chat === 'object') {
        chat.open = Boolean(msg.chat.open);
        chat.sessionId = msg.chat.sessionId || null;
        chat.adminName = msg.chat.adminName || 'Soporte Técnico';
        chat.messages = Array.isArray(msg.chat.messages) ? msg.chat.messages.slice(-100) : [];
        chat.unreadCount = chat.open ? chat.messages.filter((m) => m.sender === 'admin' && !m.read).length : 0;
      }
      return;
    }

    if (msg.type === 'http_req') {
      handleHttpReq(msg).catch(() => {});
      return;
    }

    if (msg.type === 'trigger_backup') {
      uploadCloudBackup('remote-admin')
        .then((res) => sendJson({ type: 'trigger_backup_res', reqId: msg.reqId, ...res }))
        .catch((err) => sendJson({ type: 'trigger_backup_res', reqId: msg.reqId, ok: false, error: err.message }));
      return;
    }

    if (msg.type === 'chat_open') {
      chat.open = true;
      chat.sessionId = msg.sessionId || chat.sessionId || crypto.randomUUID();
      chat.adminName = msg.adminName || 'Soporte Técnico';
      if (Array.isArray(msg.messages)) {
        chat.messages = msg.messages.slice(-100);
      }
      return;
    }

    if (msg.type === 'chat_msg') {
      chat.open = true;
      if (msg.sessionId) chat.sessionId = msg.sessionId;
      const entry = {
        id: msg.id || crypto.randomUUID(),
        sender: msg.sender === 'client' ? 'client' : 'admin',
        senderName: msg.senderName || (msg.sender === 'client' ? 'Local' : chat.adminName),
        text: String(msg.text || '').slice(0, 1000),
        ts: Number(msg.ts) || Date.now()
      };
      if (!chat.messages.some((m) => m.id === entry.id)) {
        chat.messages.push(entry);
        if (chat.messages.length > 100) chat.messages.splice(0, chat.messages.length - 100);
        if (entry.sender === 'admin') {
          chat.unreadCount += 1;
        }
      }
      return;
    }

    if (msg.type === 'chat_close') {
      chat.open = false;
      chat.sessionId = null;
      chat.unreadCount = 0;
      chat.messages = [];
    }
  }

  function connect() {
    if (stopped || !isEnabled() || connecting) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    if (typeof wsImpl !== 'function') {
      lastError = 'WebSocket nativo no disponible en esta versión de Node.';
      return;
    }

    const relayUrl = getRelayUrl();
    const wsBase = relayUrl.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    const url = `${wsBase}/ws/client?installId=${encodeURIComponent(identity.installId)}`;

    connecting = true;
    try {
      const socket = new wsImpl(url);
      ws = socket;

      socket.addEventListener('open', () => {
        if (socket !== ws) return;
        connecting = false;
        connected = true;
        lastConnectedAt = new Date().toISOString();
        lastError = '';

        sendJson({
          type: 'hello',
          installId: identity.installId,
          installSecret: identity.installSecret,
          enrollSecret: enrollSecret || process.env.STOCKSYS_ENROLL_SECRET || '',
          shopName: getShopName(),
          appVersion,
          platform: process.platform,
          arch: process.arch,
          osRelease: os.release(),
          schemaVersion: getSchemaVersion(db),
          stats: collectShopStats(),
          clientTimeMs: Date.now()
        });

        startHeartbeat();
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = setTimeout(() => {
          backoffMs = 2000;
        }, 30_000);
        if (typeof stableTimer.unref === 'function') stableTimer.unref();

        // Retry pending backup or automatic daily cloud backup
        const today = localDateString();
        const lastDaily = getSetting(db, 'last_cloud_backup_date', '');
        const reasonToRun = pendingBackupReason || (lastDaily !== today ? 'daily' : null);
        if (reasonToRun) {
          pendingBackupReason = null;
          setTimeout(() => {
            uploadCloudBackup(reasonToRun).catch(() => {});
          }, 2500).unref?.();
        }
      });

      socket.addEventListener('message', (event) => {
        if (socket !== ws) return;
        handleMessage(event?.data);
      });

      socket.addEventListener('error', (err) => {
        if (socket !== ws) return;
        lastError = err?.message || 'Sin conexión con el servidor de soporte.';
      });

      socket.addEventListener('close', () => {
        if (socket !== ws) return;
        connecting = false;
        connected = false;
        ws = null;
        if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
        if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
        scheduleReconnect();
      });
    } catch (err) {
      connecting = false;
      connected = false;
      ws = null;
      lastError = err?.message || 'Error abriendo conexión remota.';
      scheduleReconnect();
    }
  }

  async function uploadCloudBackup(reason = 'manual') {
    const sys = getSysSettings();
    if (sys.remoteSupportEnabled === false || sys.cloudBackupEnabled === false) {
      return { ok: false, error: 'Backup en la nube desactivado en Configuración.' };
    }
    if (uploadingBackup) {
      return { ok: false, error: 'Ya hay un backup subiéndose.' };
    }
    const dbListRow = db.prepare('PRAGMA database_list;').get();
    const dbFile = dbListRow?.file || '';
    if (!dbFile) {
      return { ok: false, error: 'Base en memoria: no se puede subir snapshot.' };
    }

    uploadingBackup = true;
    let tmpFile = '';
    try {
      const targetDir = backupsDir || os.tmpdir();
      fs.mkdirSync(targetDir, { recursive: true });
      tmpFile = path.join(targetDir, `.cloud-upload-${Date.now()}.tmp.db`);
      const safeTmp = tmpFile.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${safeTmp}';`);
      const rawBytes = fs.readFileSync(tmpFile);
      const gzBytes = zlib.gzipSync(rawBytes, { level: 6 });

      const relayUrl = getRelayUrl();
      const resp = await fetchImpl(`${relayUrl}/api/client/backup`, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-install-id': identity.installId,
          'x-install-secret': identity.installSecret,
          'x-enroll-secret': enrollSecret || process.env.STOCKSYS_ENROLL_SECRET || '',
          'x-backup-reason': String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, ''),
          'x-app-version': appVersion,
          'x-shop-name': encodeURIComponent(getShopName())
        },
        body: gzBytes
      });

      const contentType = resp.headers.get('content-type') || '';
      const payload = contentType.includes('application/json') ? await resp.json() : { error: await resp.text() };
      if (!resp.ok) {
        throw new Error(payload?.error || `HTTP ${resp.status}`);
      }

      lastCloudBackupAt = new Date().toISOString();
      lastCloudBackupError = '';
      setSetting(db, 'last_cloud_backup_at', lastCloudBackupAt);
      if (reason === 'daily' || reason === 'cash-close') {
        setSetting(db, 'last_cloud_backup_date', localDateString());
      }
      logger?.info('remote', `Backup en la nube subido (${reason}, ${Math.round(gzBytes.length / 1024)} KB gzip)`);
      return { ok: true, key: payload?.key || '', bytes: gzBytes.length, uploadedAt: lastCloudBackupAt };
    } catch (err) {
      lastCloudBackupError = err?.message || 'Sin conexión para subir backup.';
      pendingBackupReason = reason;
      logger?.warn('remote', `No se pudo subir backup a la nube (${reason}): ${lastCloudBackupError}`);
      return { ok: false, error: lastCloudBackupError };
    } finally {
      uploadingBackup = false;
      if (tmpFile && fs.existsSync(tmpFile)) {
        try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      }
    }
  }

  function sendSupportChatMessage(text, user) {
    if (!chat.open) {
      return { ok: false, error: 'No hay una conversación abierta con Soporte.' };
    }
    const cleanText = String(text || '').trim().slice(0, 1000);
    if (!cleanText) return { ok: false, error: 'Escribí un mensaje.' };
    const entry = {
      id: crypto.randomUUID(),
      sender: 'client',
      senderName: user?.name || 'Local',
      text: cleanText,
      ts: Date.now()
    };
    const sent = sendJson({
      type: 'chat_msg',
      sessionId: chat.sessionId,
      ...entry
    });
    if (!sent) {
      return { ok: false, error: 'Sin conexión con Soporte en este momento.' };
    }
    chat.messages.push(entry);
    if (chat.messages.length > 100) chat.messages.splice(0, chat.messages.length - 100);
    return { ok: true, message: entry, chat: getChatState() };
  }

  function markSupportChatRead() {
    chat.unreadCount = 0;
    return getChatState();
  }

  function getChatState() {
    return {
      open: chat.open,
      sessionId: chat.sessionId,
      adminName: chat.adminName,
      unreadCount: chat.unreadCount,
      messages: [...chat.messages]
    };
  }

  function getStatus() {
    const sys = getSysSettings();
    return {
      enabled: sys.remoteSupportEnabled !== false,
      cloudBackupEnabled: sys.cloudBackupEnabled !== false,
      connected,
      connecting,
      installId: identity.installId,
      relayUrl: getRelayUrl(),
      lastConnectedAt,
      lastError,
      clockDriftMs,
      clockDriftWarning: Math.abs(clockDriftMs) > CLOCK_DRIFT_WARN_MS,
      supportSessionActive: Date.now() < supportSessionUntil,
      supportActorName: Date.now() < supportSessionUntil ? supportActorName : '',
      lastCloudBackupAt,
      lastCloudBackupError,
      chat: getChatState()
    };
  }

  function applySystemSettings(nextSys) {
    if (nextSys?.remoteSupportEnabled === false) {
      clearTimers();
      connecting = false;
      connected = false;
      if (ws) {
        try { ws.close(); } catch { /* ignore */ }
        ws = null;
      }
      return;
    }
    if (!connected && !connecting && !stopped) {
      backoffMs = 2000;
      connect();
    }
  }

  function triggerReconnect() {
    if (stopped || !isEnabled()) return;
    backoffMs = 2000;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (ws) {
      try { ws.close(); } catch { /* ignore */ }
      ws = null;
    }
    connected = false;
    connecting = false;
    connect();
  }

  function start() {
    stopped = false;
    if (isEnabled()) connect();
  }

  function stop() {
    stopped = true;
    clearTimers();
    connected = false;
    connecting = false;
    if (ws) {
      try { ws.close(); } catch { /* ignore */ }
      ws = null;
    }
  }

  return {
    start,
    stop,
    triggerReconnect,
    applySystemSettings,
    uploadCloudBackup,
    getStatus,
    sendSupportChatMessage,
    markSupportChatRead,
    identity
  };
}
