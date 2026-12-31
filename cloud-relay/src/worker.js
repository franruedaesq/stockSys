import { DurableObject } from 'cloudflare:workers';
import {
  base64ToBytes,
  bytesToBase64,
  decryptBytes,
  encryptBytes,
  hashPassword,
  sha256Hex,
  signToken,
  timingSafeEqualStr,
  verifyPassword,
  verifyToken
} from './crypto.js';
import {
  renderAdminDashboardPage,
  renderAdminLoginPage,
  renderOfflinePage,
  renderOwnerLoginPage
} from './ui.js';

const ADMIN_COOKIE = 'stocksys_admin';
const ADMIN_TARGET_COOKIE = 'stocksys_admin_target';
const OWNER_COOKIE = 'stocksys_owner';
const LATEST_RELEASE_VERSION = '1.3.0';
const MAX_BACKUPS_PER_SHOP = 14;
const PROXY_TIMEOUT_MS = 25_000;

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function makeCookie(name, value, { maxAge = 60 * 60 * 24 * 7, path = '/' } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookie(name, path = '/') {
  return `${name}=; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function htmlResp(html, status = 200, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...extraHeaders }
  });
}

function redirectResp(location, cookies = []) {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(null, { status: 302, headers });
}

function mapShopRow(r) {
  if (!r) return null;
  let stats = {};
  try { stats = JSON.parse(r.stats_json || '{}'); } catch { stats = {}; }
  return {
    installId: r.install_id,
    shopName: r.shop_name || 'Local',
    alias: r.alias || '',
    phone: r.phone || '',
    notes: r.notes || '',
    commercialStatus: r.commercial_status || 'pilot',
    appVersion: r.app_version || '',
    platform: r.platform || '',
    arch: r.arch || '',
    osRelease: r.os_release || '',
    schemaVersion: Number(r.schema_version) || 0,
    online: Boolean(r.online),
    lastSeenAt: r.last_seen_at || null,
    lastBackupAt: r.last_backup_at || null,
    lastBackupKey: r.last_backup_key || '',
    clockDriftMs: Number(r.clock_drift_ms) || 0,
    stats,
    webEnabled: Boolean(r.web_enabled),
    webUsername: r.web_username || '',
    webReadOnly: Boolean(r.web_read_only),
    createdAt: r.created_at
  };
}

export class RegistryDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS shops (
          install_id TEXT PRIMARY KEY,
          install_secret_hash TEXT NOT NULL,
          shop_name TEXT NOT NULL DEFAULT 'Local',
          alias TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          commercial_status TEXT NOT NULL DEFAULT 'pilot',
          app_version TEXT NOT NULL DEFAULT '',
          platform TEXT NOT NULL DEFAULT '',
          arch TEXT NOT NULL DEFAULT '',
          os_release TEXT NOT NULL DEFAULT '',
          schema_version INTEGER NOT NULL DEFAULT 0,
          online INTEGER NOT NULL DEFAULT 0,
          last_seen_at TEXT,
          last_backup_at TEXT,
          last_backup_key TEXT NOT NULL DEFAULT '',
          clock_drift_ms INTEGER NOT NULL DEFAULT 0,
          stats_json TEXT NOT NULL DEFAULT '{}',
          web_enabled INTEGER NOT NULL DEFAULT 0,
          web_username TEXT UNIQUE,
          web_password_hash TEXT NOT NULL DEFAULT '',
          web_read_only INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rate_limits (
          bucket_key TEXT PRIMARY KEY,
          hits INTEGER NOT NULL DEFAULT 0,
          window_start INTEGER NOT NULL
        );
      `);
    });
  }

  async checkRateLimit(bucketKey, maxHits = 5, windowMs = 15 * 60 * 1000) {
    const now = Date.now();
    const rows = this.ctx.storage.sql.exec(
      'SELECT hits, window_start FROM rate_limits WHERE bucket_key = ?',
      bucketKey
    ).toArray();
    if (rows.length === 0 || now - Number(rows[0].window_start) > windowMs) {
      this.ctx.storage.sql.exec(
        'INSERT INTO rate_limits (bucket_key, hits, window_start) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET hits = 1, window_start = ?',
        bucketKey, now, now
      );
      return { allowed: true, remaining: maxHits - 1 };
    }
    const nextHits = Number(rows[0].hits) + 1;
    this.ctx.storage.sql.exec(
      'UPDATE rate_limits SET hits = ? WHERE bucket_key = ?',
      nextHits, bucketKey
    );
    return { allowed: nextHits <= maxHits, remaining: Math.max(0, maxHits - nextHits) };
  }

  async clearRateLimit(bucketKey) {
    this.ctx.storage.sql.exec('DELETE FROM rate_limits WHERE bucket_key = ?', bucketKey);
  }

  async upsertShopHello(payload) {
    const installId = String(payload.installId || '').trim();
    const installSecret = String(payload.installSecret || '').trim();
    if (!installId || !installSecret) {
      return { ok: false, error: 'installId e installSecret son obligatorios.' };
    }
    const secretHash = await sha256Hex(installSecret);
    const nowIso = new Date().toISOString();
    const drift = typeof payload.clientTimeMs === 'number' && Number.isFinite(payload.clientTimeMs)
      ? Math.round(payload.clientTimeMs - Date.now())
      : 0;

    const existing = this.ctx.storage.sql.exec(
      'SELECT install_id, install_secret_hash FROM shops WHERE install_id = ?',
      installId
    ).toArray();

    if (existing.length > 0) {
      if (!timingSafeEqualStr(existing[0].install_secret_hash, secretHash)) {
        return { ok: false, error: 'installSecret inválido para esta instalación.' };
      }
      this.ctx.storage.sql.exec(
        `UPDATE shops SET
          shop_name = ?, app_version = ?, platform = ?, arch = ?, os_release = ?,
          schema_version = ?, online = 1, last_seen_at = ?, clock_drift_ms = ?, stats_json = ?
         WHERE install_id = ?`,
        String(payload.shopName || 'Local').slice(0, 120),
        String(payload.appVersion || '').slice(0, 24),
        String(payload.platform || '').slice(0, 24),
        String(payload.arch || '').slice(0, 24),
        String(payload.osRelease || '').slice(0, 40),
        Number(payload.schemaVersion) || 0,
        nowIso,
        drift,
        JSON.stringify(payload.stats || {}),
        installId
      );
    } else {
      this.ctx.storage.sql.exec(
        `INSERT INTO shops (
          install_id, install_secret_hash, shop_name, app_version, platform, arch, os_release,
          schema_version, online, last_seen_at, clock_drift_ms, stats_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        installId,
        secretHash,
        String(payload.shopName || 'Local').slice(0, 120),
        String(payload.appVersion || '').slice(0, 24),
        String(payload.platform || '').slice(0, 24),
        String(payload.arch || '').slice(0, 24),
        String(payload.osRelease || '').slice(0, 40),
        Number(payload.schemaVersion) || 0,
        nowIso,
        drift,
        JSON.stringify(payload.stats || {}),
        nowIso
      );
    }
    return { ok: true, serverTimeMs: Date.now() };
  }

  async verifyShopSecret(installId, installSecret) {
    const cleanId = String(installId || '').trim();
    const cleanSec = String(installSecret || '').trim();
    if (!cleanId || !cleanSec) return false;
    const rows = this.ctx.storage.sql.exec(
      'SELECT install_secret_hash FROM shops WHERE install_id = ?',
      cleanId
    ).toArray();
    if (rows.length === 0) return false;
    const h = await sha256Hex(cleanSec);
    return timingSafeEqualStr(rows[0].install_secret_hash, h);
  }

  async updateShopHeartbeat(payload) {
    const installId = String(payload.installId || '').trim();
    if (!installId) return;
    const nowIso = new Date().toISOString();
    const drift = typeof payload.clientTimeMs === 'number' && Number.isFinite(payload.clientTimeMs)
      ? Math.round(payload.clientTimeMs - Date.now())
      : 0;
    this.ctx.storage.sql.exec(
      `UPDATE shops SET
        shop_name = COALESCE(NULLIF(?, ''), shop_name),
        app_version = COALESCE(NULLIF(?, ''), app_version),
        online = 1,
        last_seen_at = ?,
        clock_drift_ms = ?,
        stats_json = ?
       WHERE install_id = ?`,
      String(payload.shopName || '').slice(0, 120),
      String(payload.appVersion || '').slice(0, 24),
      nowIso,
      drift,
      JSON.stringify(payload.stats || {}),
      installId
    );
  }

  async setShopOnline(installId, isOnline) {
    this.ctx.storage.sql.exec(
      'UPDATE shops SET online = ?, last_seen_at = ? WHERE install_id = ?',
      isOnline ? 1 : 0,
      new Date().toISOString(),
      String(installId || '')
    );
  }

  async recordBackup(installId, key, shopName = '') {
    const nowIso = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `UPDATE shops SET
        last_backup_at = ?,
        last_backup_key = ?,
        shop_name = COALESCE(NULLIF(?, ''), shop_name)
       WHERE install_id = ?`,
      nowIso,
      String(key || ''),
      String(shopName || '').slice(0, 120),
      String(installId || '')
    );
  }

  async listShops() {
    const rows = this.ctx.storage.sql.exec('SELECT * FROM shops ORDER BY online DESC, last_seen_at DESC').toArray();
    return rows.map(mapShopRow);
  }

  async getShop(installId) {
    const rows = this.ctx.storage.sql.exec('SELECT * FROM shops WHERE install_id = ?', String(installId || '')).toArray();
    return rows.length > 0 ? mapShopRow(rows[0]) : null;
  }

  async updateShopMeta(installId, patch = {}) {
    const existing = await this.getShop(installId);
    if (!existing) return null;
    const status = ['pilot', 'active', 'paused'].includes(patch.commercialStatus)
      ? patch.commercialStatus
      : existing.commercialStatus;
    this.ctx.storage.sql.exec(
      'UPDATE shops SET alias = ?, phone = ?, notes = ?, commercial_status = ? WHERE install_id = ?',
      String(patch.alias ?? existing.alias).trim().slice(0, 120),
      String(patch.phone ?? existing.phone).trim().slice(0, 60),
      String(patch.notes ?? existing.notes).trim().slice(0, 1000),
      status,
      String(installId)
    );
    return this.getShop(installId);
  }

  async setShopWebAccess(installId, { enabled, username, password, readOnly }) {
    const existing = this.ctx.storage.sql.exec('SELECT * FROM shops WHERE install_id = ?', String(installId || '')).toArray();
    if (existing.length === 0) return { ok: false, error: 'Local no encontrado.' };
    const row = existing[0];
    const cleanUser = String(username ?? row.web_username ?? '').trim().toLowerCase().slice(0, 60);
    if (enabled && (!cleanUser || cleanUser.length < 3)) {
      return { ok: false, error: 'Ingresá un usuario válido (mín. 3 caracteres).' };
    }
    let nextHash = row.web_password_hash || '';
    if (password && String(password).length > 0) {
      if (String(password).length < 8) {
        return { ok: false, error: 'La contraseña web debe tener al menos 8 caracteres.' };
      }
      nextHash = await hashPassword(String(password));
    }
    if (enabled && !nextHash) {
      return { ok: false, error: 'Definí una contraseña de al menos 8 caracteres para habilitar el acceso web.' };
    }
    try {
      this.ctx.storage.sql.exec(
        'UPDATE shops SET web_enabled = ?, web_username = ?, web_password_hash = ?, web_read_only = ? WHERE install_id = ?',
        enabled ? 1 : 0,
        cleanUser || null,
        nextHash,
        readOnly ? 1 : 0,
        String(installId)
      );
      return { ok: true, shop: await this.getShop(installId) };
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return { ok: false, error: 'Ese usuario web ya está asignado a otro local.' };
      }
      return { ok: false, error: err.message };
    }
  }

  async verifyOwnerWebLogin(username, password) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!cleanUser || !password) return null;
    const rows = this.ctx.storage.sql.exec(
      'SELECT * FROM shops WHERE web_username = ? AND web_enabled = 1',
      cleanUser
    ).toArray();
    if (rows.length === 0) return null;
    const row = rows[0];
    const ok = await verifyPassword(String(password), row.web_password_hash);
    if (!ok) return null;
    return mapShopRow(row);
  }

  async deleteShop(installId) {
    this.ctx.storage.sql.exec('DELETE FROM shops WHERE install_id = ?', String(installId || ''));
    return { ok: true };
  }
}

export class TunnelDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.pendingHttp = new Map();
    this.pendingChunks = new Map();
    this.pendingBackups = new Map();
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS chat_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          open INTEGER NOT NULL DEFAULT 0,
          session_id TEXT,
          admin_name TEXT NOT NULL DEFAULT 'Soporte Técnico'
        );
        CREATE TABLE IF NOT EXISTS chat_messages (
          id TEXT PRIMARY KEY,
          sender TEXT NOT NULL,
          sender_name TEXT NOT NULL,
          text TEXT NOT NULL,
          ts INTEGER NOT NULL
        );
        INSERT OR IGNORE INTO chat_state (id, open, session_id, admin_name) VALUES (1, 0, NULL, 'Soporte Técnico');
      `);
    });
  }

  getClientSocket() {
    const sockets = this.ctx.getWebSockets('client');
    for (let i = sockets.length - 1; i >= 0; i--) {
      if (sockets[i].readyState === 1) return sockets[i];
    }
    return sockets.length > 0 ? sockets[sockets.length - 1] : null;
  }

  getChatState() {
    const st = this.ctx.storage.sql.exec('SELECT open, session_id, admin_name FROM chat_state WHERE id = 1').one();
    const msgs = this.ctx.storage.sql.exec('SELECT id, sender, sender_name AS senderName, text, ts FROM chat_messages ORDER BY ts ASC LIMIT 100').toArray();
    return {
      open: Boolean(st.open),
      sessionId: st.session_id || null,
      adminName: st.admin_name || 'Soporte Técnico',
      messages: msgs
    };
  }

  sendToClient(obj) {
    const ws = this.getClientSocket();
    if (!ws) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const installId = url.searchParams.get('installId') || '';

    // Client WebSocket upgrade
    if (url.pathname === '/ws/client') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      // Close stale sockets from previous sessions of the same installId
      for (const old of this.ctx.getWebSockets('client')) {
        try { old.close(1000, 'replaced'); } catch { /* ignore */ }
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.serializeAttachment({ installId, authed: false });
      this.ctx.acceptWebSocket(server, ['client']);
      return new Response(null, { status: 101, webSocket: client });
    }

    // Internal HTTP proxy forwarding
    if (url.pathname === '/__proxy') {
      const ws = this.getClientSocket();
      if (!ws) {
        return Response.json({ error: 'LOCAL_OFFLINE' }, { status: 503 });
      }
      const payload = await request.json();
      const reqId = crypto.randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pendingHttp.delete(reqId);
          this.pendingChunks.delete(reqId);
          resolve(Response.json({ error: 'Tiempo de espera agotado conectando con la PC del local.' }, { status: 504 }));
        }, PROXY_TIMEOUT_MS);

        this.pendingHttp.set(reqId, { resolve, timer });
        const sent = this.sendToClient({ type: 'http_req', reqId, ...payload });
        if (!sent) {
          clearTimeout(timer);
          this.pendingHttp.delete(reqId);
          resolve(Response.json({ error: 'LOCAL_OFFLINE' }, { status: 503 }));
        }
      });
    }

    // Trigger remote backup upload
    if (url.pathname === '/__trigger_backup' && request.method === 'POST') {
      const ws = this.getClientSocket();
      if (!ws) return Response.json({ ok: false, error: 'El local está sin conexión.' }, { status: 503 });
      const reqId = crypto.randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pendingBackups.delete(reqId);
          resolve(Response.json({ ok: false, error: 'Timeout esperando el backup del local.' }, { status: 504 }));
        }, 45_000);
        this.pendingBackups.set(reqId, { resolve, timer });
        this.sendToClient({ type: 'trigger_backup', reqId });
      });
    }

    // Chat state / actions
    if (url.pathname === '/__chat' && request.method === 'GET') {
      return Response.json(this.getChatState());
    }
    if (url.pathname === '/__chat/open' && request.method === 'POST') {
      const sessionId = crypto.randomUUID();
      this.ctx.storage.sql.exec("UPDATE chat_state SET open = 1, session_id = ?, admin_name = 'Soporte Técnico' WHERE id = 1", sessionId);
      const state = this.getChatState();
      this.sendToClient({ type: 'chat_open', sessionId: state.sessionId, adminName: state.adminName, messages: state.messages });
      return Response.json(state);
    }
    if (url.pathname === '/__chat/close' && request.method === 'POST') {
      this.ctx.storage.sql.exec('UPDATE chat_state SET open = 0, session_id = NULL WHERE id = 1');
      this.ctx.storage.sql.exec('DELETE FROM chat_messages');
      this.sendToClient({ type: 'chat_close' });
      return Response.json(this.getChatState());
    }
    if (url.pathname === '/__chat/send' && request.method === 'POST') {
      const body = await request.json();
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!text) return Response.json({ error: 'Mensaje vacío.' }, { status: 400 });
      const cur = this.getChatState();
      const sessionId = cur.sessionId || crypto.randomUUID();
      if (!cur.open) {
        this.ctx.storage.sql.exec("UPDATE chat_state SET open = 1, session_id = ? WHERE id = 1", sessionId);
      }
      const msg = {
        id: crypto.randomUUID(),
        sender: 'admin',
        senderName: 'Soporte Técnico',
        text,
        ts: Date.now()
      };
      this.ctx.storage.sql.exec(
        'INSERT INTO chat_messages (id, sender, sender_name, text, ts) VALUES (?, ?, ?, ?, ?)',
        msg.id, msg.sender, msg.senderName, msg.text, msg.ts
      );
      this.sendToClient({ type: 'chat_msg', sessionId, ...msg });
      return Response.json(this.getChatState());
    }

    return new Response('Not found', { status: 404 });
  }

  resolveProxyResponse(reqId, status, headersObj, bodyBase64) {
    const entry = this.pendingHttp.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pendingHttp.delete(reqId);
    this.pendingChunks.delete(reqId);

    const headers = new Headers();
    if (headersObj && typeof headersObj === 'object') {
      for (const [k, v] of Object.entries(headersObj)) {
        try { headers.set(k, String(v)); } catch { /* ignore */ }
      }
    }
    const body = bodyBase64 ? base64ToBytes(bodyBase64) : null;
    entry.resolve(new Response(status === 204 || status === 304 ? null : body, { status, headers }));
  }

  async webSocketMessage(ws, raw) {
    let msg = null;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    if (!msg || !msg.type) return;
    const meta = ws.deserializeAttachment() || {};
    const registry = this.env.REGISTRY.getByName('global');

    if (msg.type === 'hello') {
      if (this.env.CLIENT_ENROLL_SECRET) {
        if (!timingSafeEqualStr(msg.enrollSecret || '', this.env.CLIENT_ENROLL_SECRET)) {
          ws.send(JSON.stringify({ type: 'error', error: 'enrollSecret inválido.' }));
          ws.close(1008, 'unauthorized');
          return;
        }
      }
      const res = await registry.upsertShopHello(msg);
      if (!res.ok) {
        ws.send(JSON.stringify({ type: 'error', error: res.error }));
        ws.close(1008, 'unauthorized');
        return;
      }
      ws.serializeAttachment({ installId: msg.installId, authed: true });
      ws.send(JSON.stringify({
        type: 'hello_ack',
        serverTimeMs: Date.now(),
        chat: this.getChatState()
      }));
      return;
    }

    if (!meta.authed) {
      ws.close(1008, 'not authenticated');
      return;
    }

    if (msg.type === 'ping') {
      await registry.updateShopHeartbeat({ ...msg, installId: meta.installId });
      ws.send(JSON.stringify({ type: 'pong', serverTimeMs: Date.now() }));
      return;
    }

    if (msg.type === 'http_res') {
      this.resolveProxyResponse(msg.reqId, Number(msg.status) || 200, msg.headers, msg.bodyBase64 || '');
      return;
    }

    if (msg.type === 'http_res_start') {
      this.pendingChunks.set(msg.reqId, {
        status: Number(msg.status) || 200,
        headers: msg.headers || {},
        chunks: new Array(Number(msg.totalChunks) || 0)
      });
      return;
    }

    if (msg.type === 'http_res_chunk') {
      const buf = this.pendingChunks.get(msg.reqId);
      if (buf) buf.chunks[Number(msg.index)] = msg.dataBase64 || '';
      return;
    }

    if (msg.type === 'http_res_end') {
      const buf = this.pendingChunks.get(msg.reqId);
      if (buf) this.resolveProxyResponse(msg.reqId, buf.status, buf.headers, buf.chunks.join(''));
      return;
    }

    if (msg.type === 'trigger_backup_res') {
      const entry = this.pendingBackups.get(msg.reqId);
      if (entry) {
        clearTimeout(entry.timer);
        this.pendingBackups.delete(msg.reqId);
        entry.resolve(Response.json(msg, { status: msg.ok ? 200 : 502 }));
      }
      return;
    }

    if (msg.type === 'chat_msg') {
      const id = String(msg.id || crypto.randomUUID());
      const text = String(msg.text || '').trim().slice(0, 1000);
      if (!text) return;
      this.ctx.storage.sql.exec(
        'INSERT OR IGNORE INTO chat_messages (id, sender, sender_name, text, ts) VALUES (?, ?, ?, ?, ?)',
        id, 'client', String(msg.senderName || 'Local').slice(0, 80), text, Number(msg.ts) || Date.now()
      );
    }
  }

  async webSocketClose(ws) {
    const meta = ws.deserializeAttachment() || {};
    for (const [reqId, entry] of this.pendingHttp.entries()) {
      clearTimeout(entry.timer);
      entry.resolve(Response.json({ error: 'LOCAL_OFFLINE' }, { status: 503 }));
      this.pendingHttp.delete(reqId);
    }
    this.pendingChunks.clear();
    if (meta.installId && this.getClientSocket() === null) {
      try {
        const registry = this.env.REGISTRY.getByName('global');
        await registry.setShopOnline(meta.installId, false);
      } catch { /* ignore */ }
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}

async function gunzipToUint8(gzBytes) {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(gzBytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function getAdminSession(request, env) {
  const cookies = parseCookies(request.headers.get('cookie'));
  const tok = cookies[ADMIN_COOKIE];
  if (!tok) return null;
  const payload = await verifyToken(tok, env.SESSION_SECRET);
  if (!payload || payload.role !== 'admin') return null;
  return { payload, targetInstallId: cookies[ADMIN_TARGET_COOKIE] || '' };
}

async function getOwnerSession(request, env) {
  const cookies = parseCookies(request.headers.get('cookie'));
  const tok = cookies[OWNER_COOKIE];
  if (!tok) return null;
  const payload = await verifyToken(tok, env.SESSION_SECRET);
  if (!payload || payload.role !== 'owner' || !payload.installId) return null;
  return payload;
}

async function proxyToShop(request, env, installId, remoteContext, isAdmin) {
  const url = new URL(request.url);
  const registry = env.REGISTRY.getByName('global');
  const shop = await registry.getShop(installId);
  const shopLabel = shop ? (shop.alias ? `${shop.alias} — ${shop.shopName}` : shop.shopName) : 'Local';

  let bodyBase64 = '';
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const ab = await request.arrayBuffer();
    if (ab.byteLength > 0) bodyBase64 = bytesToBase64(new Uint8Array(ab));
  }

  const fwdHeaders = {};
  request.headers.forEach((v, k) => {
    const lower = k.toLowerCase();
    if (lower === 'cookie' || lower === 'host' || lower.startsWith('cf-') || lower.startsWith('x-stocksys-')) return;
    fwdHeaders[k] = v;
  });

  const tunnel = env.TUNNEL.getByName(installId);
  const proxyRes = await tunnel.fetch('https://internal/__proxy', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: fwdHeaders,
      bodyBase64,
      remoteContext: { ...remoteContext, shopLabel }
    })
  });

  if (proxyRes.status === 503) {
    if ((request.headers.get('accept') || '').includes('text/html') && !url.pathname.startsWith('/api/')) {
      return htmlResp(renderOfflinePage({ shopName: shopLabel, isAdmin }), 503);
    }
    return Response.json({ error: `${shopLabel} está sin conexión.` }, { status: 503 });
  }
  return proxyRes;
}

async function readFormOrJson(request) {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) return request.json();
  const fd = await request.formData();
  const obj = {};
  for (const [k, v] of fd.entries()) obj[k] = v;
  return obj;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    const registry = env.REGISTRY.getByName('global');

    // Public health check
    if (p === '/health') {
      return Response.json({ ok: true, service: 'stocksys-relay', serverTimeMs: Date.now() });
    }

    // Desktop client WebSocket tunnel
    if (p === '/ws/client') {
      const installId = (url.searchParams.get('installId') || '').trim();
      if (!installId) return new Response('installId requerido', { status: 400 });
      const tunnel = env.TUNNEL.getByName(installId);
      return tunnel.fetch(request);
    }

    // Desktop client encrypted R2 backup upload
    if (p === '/api/client/backup' && request.method === 'POST') {
      const installId = (request.headers.get('x-install-id') || '').trim();
      const installSecret = (request.headers.get('x-install-secret') || '').trim();
      const enrollSecret = (request.headers.get('x-enroll-secret') || '').trim();
      if (!installId || !installSecret) {
        return Response.json({ error: 'Credenciales de instalación faltantes.' }, { status: 401 });
      }
      if (env.CLIENT_ENROLL_SECRET && !timingSafeEqualStr(enrollSecret, env.CLIENT_ENROLL_SECRET)) {
        return Response.json({ error: 'enrollSecret inválido.' }, { status: 401 });
      }
      const valid = await registry.verifyShopSecret(installId, installSecret);
      if (!valid) {
        return Response.json({ error: 'Instalación no autorizada.' }, { status: 403 });
      }
      const gzBytes = new Uint8Array(await request.arrayBuffer());
      if (gzBytes.length < 32 || gzBytes.length > 30 * 1024 * 1024) {
        return Response.json({ error: 'Tamaño de backup inválido.' }, { status: 400 });
      }
      const encBytes = await encryptBytes(gzBytes, env.BACKUP_ENC_KEY);
      const reason = String(request.headers.get('x-backup-reason') || 'auto').replace(/[^a-zA-Z0-9_-]/g, '');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const key = `${installId}/${stamp}-${reason}.db.gz.enc`;
      await env.BACKUPS.put(key, encBytes, {
        customMetadata: {
          installId,
          reason,
          appVersion: request.headers.get('x-app-version') || ''
        }
      });

      // Rotate keeping last MAX_BACKUPS_PER_SHOP per shop
      const listed = await env.BACKUPS.list({ prefix: `${installId}/` });
      const sorted = (listed.objects || []).sort((a, b) => new Date(b.uploaded) - new Date(a.uploaded));
      for (const old of sorted.slice(MAX_BACKUPS_PER_SHOP)) {
        await env.BACKUPS.delete(old.key);
      }

      const shopName = decodeURIComponent(request.headers.get('x-shop-name') || '');
      await registry.recordBackup(installId, key, shopName);
      return Response.json({ ok: true, key, bytes: encBytes.length });
    }

    // Remote session navigation helpers
    if (p === '/__remote/exit-shop') {
      return redirectResp('/admin', [clearCookie(ADMIN_TARGET_COOKIE)]);
    }
    if (p === '/__remote/logout') {
      const adminSess = await getAdminSession(request, env);
      if (adminSess?.targetInstallId) {
        return redirectResp('/admin', [clearCookie(ADMIN_TARGET_COOKIE)]);
      }
      return redirectResp('/', [clearCookie(OWNER_COOKIE)]);
    }

    // Admin login / logout / dashboard
    if (p === '/admin/logout') {
      return redirectResp('/admin', [clearCookie(ADMIN_COOKIE), clearCookie(ADMIN_TARGET_COOKIE)]);
    }
    if (p === '/admin/login' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const rl = await registry.checkRateLimit(`admin:${ip}`, 5, 15 * 60 * 1000);
      if (!rl.allowed) {
        return htmlResp(renderAdminLoginPage({ error: 'Demasiados intentos fallidos. Esperá 15 minutos.' }), 429);
      }
      const body = await readFormOrJson(request);
      const ok = await verifyPassword(body.password || '', env.ADMIN_PASSWORD_HASH);
      if (!ok) {
        return htmlResp(renderAdminLoginPage({ error: 'Contraseña incorrecta.' }), 401);
      }
      await registry.clearRateLimit(`admin:${ip}`);
      const tok = await signToken({ role: 'admin', exp: Date.now() + 1000 * 60 * 60 * 24 * 7 }, env.SESSION_SECRET);
      return redirectResp('/admin', [makeCookie(ADMIN_COOKIE, tok)]);
    }
    if (p === '/admin' || p === '/admin/') {
      const admin = await getAdminSession(request, env);
      if (!admin) return htmlResp(renderAdminLoginPage());
      return htmlResp(renderAdminDashboardPage());
    }

    // Admin API
    if (p.startsWith('/admin/api/')) {
      const admin = await getAdminSession(request, env);
      if (!admin) return Response.json({ error: 'No autorizado.' }, { status: 401 });

      if (p === '/admin/api/shops' && request.method === 'GET') {
        const shops = await registry.listShops();
        return Response.json({ shops, latestVersion: LATEST_RELEASE_VERSION });
      }

      const enterMatch = p.match(/^\/admin\/api\/enter\/([^/]+)$/);
      if (enterMatch && request.method === 'POST') {
        const id = decodeURIComponent(enterMatch[1]);
        const shop = await registry.getShop(id);
        if (!shop) return Response.json({ error: 'Local no encontrado.' }, { status: 404 });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': makeCookie(ADMIN_TARGET_COOKIE, id, { maxAge: 60 * 60 * 12 })
          }
        });
      }

      const shopMatch = p.match(/^\/admin\/api\/shops\/([^/]+)$/);
      if (shopMatch) {
        const id = decodeURIComponent(shopMatch[1]);
        if (request.method === 'PATCH') {
          const patch = await request.json();
          const updated = await registry.updateShopMeta(id, patch);
          if (!updated) return Response.json({ error: 'Local no encontrado.' }, { status: 404 });
          return Response.json({ ok: true, shop: updated });
        }
        if (request.method === 'DELETE') {
          await registry.deleteShop(id);
          return Response.json({ ok: true });
        }
      }

      const webMatch = p.match(/^\/admin\/api\/shops\/([^/]+)\/web-access$/);
      if (webMatch && request.method === 'PUT') {
        const id = decodeURIComponent(webMatch[1]);
        const body = await request.json();
        const res = await registry.setShopWebAccess(id, body);
        return Response.json(res, { status: res.ok ? 200 : 400 });
      }

      const backupsListMatch = p.match(/^\/admin\/api\/shops\/([^/]+)\/backups$/);
      if (backupsListMatch && request.method === 'GET') {
        const id = decodeURIComponent(backupsListMatch[1]);
        const listed = await env.BACKUPS.list({ prefix: `${id}/` });
        const backups = (listed.objects || [])
          .sort((a, b) => new Date(b.uploaded) - new Date(a.uploaded))
          .map((o) => ({
            key: o.key,
            fileName: o.key.split('/').pop(),
            size: o.size,
            uploaded: o.uploaded
          }));
        return Response.json({ backups });
      }

      const backupTriggerMatch = p.match(/^\/admin\/api\/shops\/([^/]+)\/backups\/trigger$/);
      if (backupTriggerMatch && request.method === 'POST') {
        const id = decodeURIComponent(backupTriggerMatch[1]);
        return env.TUNNEL.getByName(id).fetch('https://internal/__trigger_backup', { method: 'POST' });
      }

      const backupDlMatch = p.match(/^\/admin\/api\/shops\/([^/]+)\/backups\/download$/);
      if (backupDlMatch && request.method === 'GET') {
        const id = decodeURIComponent(backupDlMatch[1]);
        const key = url.searchParams.get('key') || '';
        if (!key.startsWith(`${id}/`)) {
          return Response.json({ error: 'Key inválida.' }, { status: 400 });
        }
        const obj = await env.BACKUPS.get(key);
        if (!obj) return Response.json({ error: 'Backup no encontrado.' }, { status: 404 });
        const encBuf = new Uint8Array(await obj.arrayBuffer());
        const gzBuf = await decryptBytes(encBuf, env.BACKUP_ENC_KEY);
        const dbBuf = await gunzipToUint8(gzBuf);
        const dlName = key.split('/').pop().replace(/\.gz\.enc$/, '');
        return new Response(dbBuf, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-disposition': `attachment; filename="${dlName}"`
          }
        });
      }

      const chatMatch = p.match(/^\/admin\/api\/shops\/([^/]+)\/chat(?:\/(open|close|send))?$/);
      if (chatMatch) {
        const id = decodeURIComponent(chatMatch[1]);
        const action = chatMatch[2] || '';
        const tunnel = env.TUNNEL.getByName(id);
        if (!action && request.method === 'GET') {
          return tunnel.fetch('https://internal/__chat');
        }
        if (action && request.method === 'POST') {
          const bodyText = action === 'send' ? await request.text() : '{}';
          return tunnel.fetch(`https://internal/__chat/${action}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: bodyText
          });
        }
      }

      return Response.json({ error: 'Endpoint no encontrado.' }, { status: 404 });
    }

    // Owner web login
    if (p === '/web-auth/login' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const rl = await registry.checkRateLimit(`owner:${ip}`, 8, 15 * 60 * 1000);
      if (!rl.allowed) {
        return htmlResp(renderOwnerLoginPage({ error: 'Demasiados intentos fallidos. Esperá 15 minutos.' }), 429);
      }
      const body = await readFormOrJson(request);
      const shop = await registry.verifyOwnerWebLogin(body.username, body.password);
      if (!shop) {
        return htmlResp(renderOwnerLoginPage({ error: 'Usuario o contraseña incorrectos.' }), 401);
      }
      await registry.clearRateLimit(`owner:${ip}`);
      const tok = await signToken({
        role: 'owner',
        installId: shop.installId,
        username: shop.webUsername,
        readOnly: Boolean(shop.webReadOnly),
        exp: Date.now() + 1000 * 60 * 60 * 24 * 7
      }, env.SESSION_SECRET);
      return redirectResp('/', [makeCookie(OWNER_COOKIE, tok)]);
    }

    // Authenticated reverse proxy (Admin support mode takes priority when active)
    const admin = await getAdminSession(request, env);
    if (admin && admin.targetInstallId) {
      return proxyToShop(
        request,
        env,
        admin.targetInstallId,
        { mode: 'support', readOnly: false, actorName: 'Soporte Técnico' },
        true
      );
    }

    const owner = await getOwnerSession(request, env);
    if (owner && owner.installId) {
      const liveShop = await registry.getShop(owner.installId);
      if (!liveShop || !liveShop.webEnabled) {
        return htmlResp(renderOwnerLoginPage({ error: 'El acceso web para este local está deshabilitado.' }), 403, {
          'set-cookie': clearCookie(OWNER_COOKIE)
        });
      }
      return proxyToShop(
        request,
        env,
        owner.installId,
        { mode: 'owner', readOnly: Boolean(liveShop.webReadOnly), actorName: `${liveShop.webUsername} (Web)` },
        false
      );
    }

    // Unauthenticated root -> Owner web login
    if (p === '/' || p === '/web-login') {
      return htmlResp(renderOwnerLoginPage());
    }
    if (p.startsWith('/api/')) {
      return Response.json({ error: 'Sesión web requerida.' }, { status: 401 });
    }
    return redirectResp('/');
  }
};
