import { addBreadcrumb, reportClientError, sanitizeClientText } from './logger.js';

const TOKEN_KEY = 'stocksys_token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

function cleanPathForLog(rawPath) {
  return sanitizeClientText(String(rawPath || '').split('?')[0]);
}

export async function apiFetch(path, options = {}) {
  const token = getToken();
  const method = String(options.method || 'GET').toUpperCase();
  const logPath = cleanPathForLog(path);
  const isClientLogCall = logPath.includes('/system/client-log');
  const start = performance.now();

  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {})
  };

  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers,
      body: options.body !== undefined && typeof options.body !== 'string'
        ? JSON.stringify(options.body)
        : options.body
    });
  } catch (netErr) {
    const ms = Math.round(performance.now() - start);
    if (!isClientLogCall) {
      addBreadcrumb('api', `${method} ${logPath} → ERR_NET (${ms}ms)`);
    }
    const friendly = new Error('No se pudo conectar con el servidor local de StockSys. Verificá que la app siga abierta o probá recargar.');
    friendly.isNetworkError = true;
    friendly.originalMessage = netErr?.message || '';
    throw friendly;
  }

  const ms = Math.round(performance.now() - start);
  if (!isClientLogCall) {
    addBreadcrumb('api', `${method} ${logPath} → ${res.status} (${ms}ms)`);
  }

  if (res.status === 401 && !path.includes('/auth/login') && !path.includes('/auth/users')) {
    window.dispatchEvent(new CustomEvent('stocksys:unauthorized'));
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const errMsg = (data && data.error) || `Error ${res.status}`;
    const err = new Error(errMsg);
    err.status = res.status;
    err.data = data;
    err.ref = data?.ref || null;

    if (res.status >= 500 && !isClientLogCall) {
      reportClientError({
        level: 'ERROR',
        source: 'client',
        message: `${method} ${logPath} → ${res.status}: ${errMsg}`,
        meta: { method, path: logPath, status: res.status, durationMs: ms, serverRef: data?.ref || '' }
      });
    }
    throw err;
  }
  return data;
}

export function downloadWithAuth(path) {
  const token = getToken();
  const sep = path.includes('?') ? '&' : '?';
  const url = token ? `${path}${sep}token=${encodeURIComponent(token)}` : path;
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
