import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localDateString, localTimestamp } from '../db/database.js';

const SENSITIVE_KEY_RE = /pin|pin_hash|authorization|bearer|token|password|secret|pass|apikey|api_key|x-api-key|x-goog-api-key/i;
const SEPARATOR = '--------------------------------------------------------------------';
const LOG_FILE_RE = /^stocksys-(\d{4}-\d{2}-\d{2})(?:\.\d+)?\.log$/;

export function sanitizeString(input) {
  if (input === null || input === undefined) return '';
  let str = String(input);
  // Redact Authorization / Bearer tokens
  str = str.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  // Redact OpenAI / Google Gemini API keys directly
  str = str.replace(/\bsk-[A-Za-z0-9_-]{10,}/g, 'sk-[REDACTED]');
  str = str.replace(/\bAIza[A-Za-z0-9_-]{12,}/g, 'AIza[REDACTED]');
  // Redact query-string sensitive params (?token=..., &pin=..., &key=..., etc.)
  str = str.replace(/([?&](?:token|pin|pin_hash|password|auth|secret|pass|key|api_key|apiKey)=)[^&\s"'<>]+/gi, '$1[REDACTED]');
  // Redact JSON-like string pairs: "pin":"1234", "token":"abc", "apiKey":"..."
  str = str.replace(
    /("(?:pin|pin_hash|authorization|token|password|secret|pass|[A-Za-z0-9_-]*api[_-]?key)"\s*:\s*")([^"]*)(")/gi,
    '$1[REDACTED]$3'
  );
  // Redact JSON-like numeric pairs: "pin": 1234
  str = str.replace(
    /("(?:pin|pin_hash|password|secret)"\s*:\s*)(\d+)/gi,
    '$1"[REDACTED]"'
  );
  // Redact key=value or Header: value pairs in plain text (including OPENAI_API_KEY, GEMINI_API_KEY, x-goog-api-key)
  str = str.replace(/\b(pin|pin_hash|token|password|authorization|secret|[A-Za-z0-9_-]*api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
  // Redact "PIN: 1234" patterns
  str = str.replace(/\b(PIN\s*[:=]\s*)\d{4,6}\b/gi, '$1[REDACTED]');
  return str;
}

export function redactSensitive(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message),
      stack: sanitizeString(value.stack || '')
    };
  }
  if (typeof value !== 'object') return sanitizeString(value);
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitive(v, seen);
    }
  }
  return out;
}

export function generateRef() {
  const ts = localTimestamp(); // YYYY-MM-DD HH:MM:SS
  const hhmm = `${ts.slice(11, 13)}${ts.slice(14, 16)}`;
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `REF:${hhmm}-${rand}`;
}

function formatMeta(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const safe = redactSensitive(meta);
  const parts = [];
  for (const [k, v] of Object.entries(safe)) {
    if (v === undefined || v === null || v === '') continue;
    const strVal = typeof v === 'object' ? JSON.stringify(v) : String(v);
    parts.push(`${k}=${strVal.length > 220 ? `${strVal.slice(0, 220)}…` : strVal}`);
  }
  return parts.join(' | ');
}

function formatEntry({ timestamp, level, ref, source, user, screen, message, stack, componentStack, meta, breadcrumbs }) {
  const userLabel = user
    ? (typeof user === 'string' ? sanitizeString(user) : `${sanitizeString(user.name || 'Usuario')} (${sanitizeString(user.role || 'unknown')})`)
    : 'anonimo';
  const lines = [
    SEPARATOR,
    `[${timestamp}] ${level} | ${ref} | src=${sanitizeString(source || 'server')} | user=${userLabel} | screen=${sanitizeString(screen || '-')}`,
    `Mensaje: ${sanitizeString(message || 'Sin mensaje')}`
  ];

  const metaStr = formatMeta(meta);
  if (metaStr) lines.push(`Meta: ${metaStr}`);

  if (stack) {
    lines.push('Stack:');
    for (const l of sanitizeString(stack).split(/\r?\n/).slice(0, 25)) {
      lines.push(`  ${l}`);
    }
  }

  if (componentStack) {
    lines.push('ComponentStack:');
    for (const l of sanitizeString(componentStack).split(/\r?\n/).filter(Boolean).slice(0, 15)) {
      lines.push(`  ${l.trim()}`);
    }
  }

  if (Array.isArray(breadcrumbs) && breadcrumbs.length > 0) {
    const safeCrumbs = breadcrumbs.slice(-35);
    lines.push(`Breadcrumbs (últimos ${safeCrumbs.length}):`);
    for (const bc of safeCrumbs) {
      if (!bc || typeof bc !== 'object') continue;
      const t = sanitizeString(bc.ts || '--:--:--');
      const tp = sanitizeString(bc.type || 'act');
      const d = sanitizeString(bc.detail || '').slice(0, 180);
      lines.push(`  ${t} [${tp}] ${d}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function parseLogBlock(block) {
  const trimmed = block.trim();
  if (!trimmed) return null;
  const lines = trimmed.split(/\r?\n/);
  const headerMatch = lines[0].match(/^\[([^\]]+)\]\s+(INFO|WARN|ERROR|FATAL)\s*\|\s*(REF:[^\s|]+)\s*\|\s*src=([^|]*?)\s*\|\s*user=([^|]*?)\s*\|\s*screen=(.*)$/);
  if (!headerMatch) return null;
  const msgLine = lines.find((l) => l.startsWith('Mensaje: ')) || '';
  return {
    timestamp: headerMatch[1].trim(),
    level: headerMatch[2].trim(),
    ref: headerMatch[3].trim(),
    source: headerMatch[4].trim(),
    user: headerMatch[5].trim(),
    screen: headerMatch[6].trim(),
    message: msgLine.replace(/^Mensaje:\s*/, '').trim(),
    raw: trimmed
  };
}

export function createLogger({ logsDir = null, maxDays = 14, maxBytes = 5 * 1024 * 1024 } = {}) {
  const resolvedLogsDir = logsDir ? path.resolve(logsDir) : null;
  const ramEvents = []; // latest 50 structured events
  let lastPrunedDate = '';

  function pruneOldLogs(todayStr) {
    if (!resolvedLogsDir || !fs.existsSync(resolvedLogsDir)) return;
    try {
      const todayMs = new Date(`${todayStr}T00:00:00`).getTime();
      const files = fs.readdirSync(resolvedLogsDir);
      for (const file of files) {
        const m = file.match(LOG_FILE_RE);
        if (!m) continue;
        const fileMs = new Date(`${m[1]}T00:00:00`).getTime();
        const ageDays = (todayMs - fileMs) / 86400000;
        if (ageDays > maxDays) {
          try {
            fs.unlinkSync(path.join(resolvedLogsDir, file));
          } catch {
            // Ignore unlink error
          }
        }
      }
    } catch {
      // Ignore prune error
    }
  }

  if (resolvedLogsDir) {
    try {
      fs.mkdirSync(resolvedLogsDir, { recursive: true });
      const today = localDateString();
      pruneOldLogs(today);
      lastPrunedDate = today;
    } catch (err) {
      console.error('[StockSys Logger Init Error]', err.message);
    }
  }

  function appendToDisk(todayStr, entry) {
    if (!resolvedLogsDir) return;
    try {
      fs.mkdirSync(resolvedLogsDir, { recursive: true });
      if (todayStr !== lastPrunedDate) {
        pruneOldLogs(todayStr);
        lastPrunedDate = todayStr;
      }
      const logFile = path.join(resolvedLogsDir, `stocksys-${todayStr}.log`);
      const rotatedFile = path.join(resolvedLogsDir, `stocksys-${todayStr}.1.log`);
      const entryBytes = Buffer.byteLength(entry, 'utf8');

      if (fs.existsSync(logFile)) {
        const size = fs.statSync(logFile).size;
        if (size + entryBytes > maxBytes) {
          try {
            if (fs.existsSync(rotatedFile)) fs.unlinkSync(rotatedFile);
            fs.renameSync(logFile, rotatedFile);
          } catch {
            // Fallback: truncate if rename fails
            try { fs.writeFileSync(logFile, '', 'utf8'); } catch { /* ignore */ }
          }
        }
      }
      fs.appendFileSync(logFile, entry, 'utf8');
    } catch (err) {
      console.error('[StockSys Logger Write Error]', err.message);
    }
  }

  function log({
    level = 'INFO',
    source = 'server',
    message = '',
    user = null,
    screen = '-',
    stack = '',
    componentStack = '',
    meta = null,
    breadcrumbs = null,
    ref = null
  } = {}) {
    const cleanLevel = ['INFO', 'WARN', 'ERROR', 'FATAL'].includes(String(level).toUpperCase())
      ? String(level).toUpperCase()
      : 'INFO';
    const timestamp = localTimestamp();
    const todayStr = timestamp.slice(0, 10);
    const finalRef = ref || generateRef();
    const entry = formatEntry({
      timestamp,
      level: cleanLevel,
      ref: finalRef,
      source,
      user,
      screen,
      message,
      stack,
      componentStack,
      meta,
      breadcrumbs
    });

    ramEvents.push({
      timestamp,
      level: cleanLevel,
      ref: finalRef,
      source: sanitizeString(source),
      user: user ? (typeof user === 'string' ? sanitizeString(user) : `${sanitizeString(user.name)} (${sanitizeString(user.role)})`) : 'anonimo',
      screen: sanitizeString(screen || '-'),
      message: sanitizeString(message),
      raw: entry.replace(SEPARATOR, '').trim()
    });
    if (ramEvents.length > 50) ramEvents.shift();

    appendToDisk(todayStr, entry);
    return { ref: finalRef, entry };
  }

  function listSortedLogFiles() {
    if (!resolvedLogsDir || !fs.existsSync(resolvedLogsDir)) return [];
    try {
      return fs.readdirSync(resolvedLogsDir)
        .filter((f) => LOG_FILE_RE.test(f))
        .sort()
        .map((f) => path.join(resolvedLogsDir, f));
    } catch {
      return [];
    }
  }

  function readRecentLines(maxLines = 250) {
    if (!resolvedLogsDir) {
      const combined = ramEvents.map((e) => `${SEPARATOR}\n${e.raw}`).join('\n');
      return combined ? combined.split(/\r?\n/).slice(-maxLines) : [];
    }
    const files = listSortedLogFiles().slice(-3);
    const allLines = [];
    for (const f of files) {
      try {
        const text = fs.readFileSync(f, 'utf8');
        allLines.push(...text.split(/\r?\n/));
      } catch {
        // Ignore read error
      }
    }
    return allLines.slice(-maxLines);
  }

  function readRecentEvents(limit = 30, levels = ['WARN', 'ERROR', 'FATAL']) {
    const allowed = new Set(levels.map((l) => String(l).toUpperCase()));
    if (!resolvedLogsDir) {
      return ramEvents.filter((e) => allowed.has(e.level)).slice(-limit).reverse();
    }
    const files = listSortedLogFiles().slice(-4);
    const events = [];
    for (const f of files) {
      try {
        const text = fs.readFileSync(f, 'utf8');
        const blocks = text.split(SEPARATOR);
        for (const blk of blocks) {
          const parsed = parseLogBlock(blk);
          if (parsed && allowed.has(parsed.level)) {
            events.push(parsed);
          }
        }
      } catch {
        // Ignore read error
      }
    }
    return events.slice(-limit).reverse();
  }

  return {
    logsDir: resolvedLogsDir,
    log,
    info: (source, message, opts = {}) => log({ ...opts, level: 'INFO', source, message }),
    warn: (source, message, opts = {}) => log({ ...opts, level: 'WARN', source, message }),
    error: (source, message, opts = {}) => log({ ...opts, level: 'ERROR', source, message }),
    fatal: (source, message, opts = {}) => log({ ...opts, level: 'FATAL', source, message }),
    pruneOldLogs: () => pruneOldLogs(localDateString()),
    readRecentLines,
    readRecentEvents
  };
}
