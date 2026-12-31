const MAX_BREADCRUMBS = 35;
const MAX_REPORTS_PER_MIN = 10;
const DEDUPE_WINDOW_MS = 5000;
const TOKEN_KEY = 'stocksys_token';

const breadcrumbs = [];
const reportTimestamps = [];
const recentReportKeys = new Map();

let currentScreen = 'Inicio';
let currentUser = null;
let initialized = false;

export function sanitizeClientText(input) {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, 'sk-[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{12,}/g, 'AIza[REDACTED]')
    .replace(/([?&](?:token|pin|pin_hash|password|auth|key|apiKey|api_key)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/("(?:pin|pin_hash|authorization|token|password|secret|pass|[A-Za-z0-9_-]*api[_-]?key)"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3')
    .replace(/\b(pin|pin_hash|token|password|authorization|secret|[A-Za-z0-9_-]*api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\b(PIN\s*[:=]\s*)\d{4,6}\b/gi, '$1[REDACTED]');
}

function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function generateLocalRef() {
  const d = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const rand = Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, '0');
  return `REF:${hhmm}-${rand}`;
}

export function setCurrentScreen(screen) {
  const clean = sanitizeClientText(screen || 'Inicio').slice(0, 80);
  if (clean && clean !== currentScreen) {
    const prev = currentScreen;
    currentScreen = clean;
    if (prev && prev !== 'Inicio') {
      addBreadcrumb('nav', `${prev} → ${clean}`);
    } else {
      addBreadcrumb('nav', clean);
    }
  }
}

export function getCurrentScreen() {
  return currentScreen;
}

export function setCurrentUserContext(user) {
  if (!user) {
    currentUser = null;
    return;
  }
  currentUser = {
    name: String(user.name || 'Usuario').slice(0, 40),
    role: String(user.role || 'employee').slice(0, 20)
  };
}

export function addBreadcrumb(type, detail) {
  const safeDetail = sanitizeClientText(detail).replace(/\s+/g, ' ').trim().slice(0, 140);
  if (!safeDetail) return;
  breadcrumbs.push({
    ts: nowTime(),
    type: String(type || 'action').slice(0, 12),
    detail: safeDetail
  });
  if (breadcrumbs.length > MAX_BREADCRUMBS) {
    breadcrumbs.shift();
  }
}

export function getBreadcrumbs() {
  return breadcrumbs.slice(-MAX_BREADCRUMBS);
}

export function formatSupportDetail({ ref, message, stack = '', componentStack = '' }) {
  const lines = [
    `StockSys — Detalle para soporte`,
    `Referencia: ${ref || generateLocalRef()}`,
    `Fecha/hora: ${new Date().toLocaleString('es-AR')}`,
    `Pantalla: ${currentScreen}`,
    `Usuario: ${currentUser ? `${currentUser.name} (${currentUser.role})` : 'Sin sesión'}`,
    `Error: ${sanitizeClientText(message || 'Error inesperado')}`
  ];
  if (stack) {
    lines.push('Stack:', sanitizeClientText(stack).split('\n').slice(0, 10).join('\n'));
  }
  if (componentStack) {
    lines.push('Componente:', sanitizeClientText(componentStack).split('\n').filter(Boolean).slice(0, 6).join('\n'));
  }
  const crumbs = getBreadcrumbs();
  if (crumbs.length > 0) {
    lines.push('Últimos pasos:');
    for (const c of crumbs.slice(-20)) {
      lines.push(`  ${c.ts} [${c.type}] ${c.detail}`);
    }
  }
  return lines.join('\n');
}

export async function reportClientError({
  level = 'ERROR',
  source = 'client',
  message = 'Error inesperado',
  stack = '',
  componentStack = '',
  meta = null
} = {}) {
  const now = Date.now();
  const safeMsg = sanitizeClientText(message).slice(0, 800);
  const dedupeKey = `${safeMsg}|${String(stack || '').slice(0, 120)}`;
  const lastAt = recentReportKeys.get(dedupeKey) || 0;
  if (now - lastAt < DEDUPE_WINDOW_MS) {
    return { skipped: true, ref: generateLocalRef() };
  }

  // Sliding 60s window antiflood
  while (reportTimestamps.length > 0 && now - reportTimestamps[0] > 60000) {
    reportTimestamps.shift();
  }
  if (reportTimestamps.length >= MAX_REPORTS_PER_MIN) {
    return { skipped: true, ref: generateLocalRef() };
  }

  recentReportKeys.set(dedupeKey, now);
  reportTimestamps.push(now);
  if (recentReportKeys.size > 50) {
    const oldestKey = recentReportKeys.keys().next().value;
    recentReportKeys.delete(oldestKey);
  }

  const fallbackRef = generateLocalRef();
  try {
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_KEY) || '' : '';
    const res = await fetch('/api/system/client-log', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        level,
        source,
        message: safeMsg,
        stack: sanitizeClientText(stack).slice(0, 3500),
        componentStack: sanitizeClientText(componentStack).slice(0, 2500),
        screen: currentScreen,
        userName: currentUser?.name,
        userRole: currentUser?.role,
        meta,
        breadcrumbs: getBreadcrumbs()
      })
    });
    if (res.ok) {
      const data = await res.json();
      return { ok: true, ref: data?.ref || fallbackRef };
    }
  } catch {
    // Offline or server unavailable; return local fallback ref without throwing
  }
  return { ok: false, ref: fallbackRef };
}

export function initClientLogger() {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  initialized = true;

  // Global click breadcrumb listener (strictly skips Login / PIN inputs)
  document.addEventListener('click', (e) => {
    try {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (currentScreen === 'Login') return;
      if (target.closest('[data-pin-screen="true"]')) return;
      if (target.closest('input[type="password"]')) return;

      const el = target.closest('button, a, [role="button"], [role="switch"]');
      if (!el) return;
      if (el.closest('[data-pin-screen="true"]')) return;

      const label = el.getAttribute('aria-label')
        || el.getAttribute('title')
        || (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!label) return;
      addBreadcrumb('click', label.slice(0, 48));
    } catch {
      // Never interfere with clicks
    }
  }, true);

  window.addEventListener('error', (e) => {
    const msg = e?.message || 'Error de ejecución en pantalla';
    const stack = e?.error?.stack || `${e?.filename || ''}:${e?.lineno || 0}:${e?.colno || 0}`;
    reportClientError({ level: 'ERROR', source: 'client', message: msg, stack });
  });

  window.addEventListener('unhandledrejection', (e) => {
    const reason = e?.reason;
    const msg = reason?.message || String(reason || 'Promesa rechazada sin capturar');
    const stack = reason?.stack || '';
    reportClientError({ level: 'ERROR', source: 'client', message: msg, stack });
  });
}
