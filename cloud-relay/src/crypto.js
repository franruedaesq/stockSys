const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function base64UrlEncode(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str) {
  let s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return base64ToBytes(s);
}

export function timingSafeEqualStr(a, b) {
  const ba = encoder.encode(String(a ?? ''));
  const bb = encoder.encode(String(b ?? ''));
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(String(str ?? '')));
  return bytesToHex(new Uint8Array(buf));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMat = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(password ?? '')),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return `${bytesToHex(salt)}:${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  try {
    const salt = hexToBytes(parts[0]);
    const keyMat = await crypto.subtle.importKey(
      'raw',
      encoder.encode(String(password ?? '')),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derived = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      keyMat,
      256
    );
    return timingSafeEqualStr(bytesToHex(new Uint8Array(derived)), parts[1]);
  } catch {
    return false;
  }
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(String(secret || '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signToken(payloadObj, secret) {
  const payload = { ...payloadObj };
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyToken(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const key = await importHmacKey(secret);
    const expectedSig = await crypto.subtle.sign('HMAC', key, encoder.encode(parts[0]));
    const expectedB64 = base64UrlEncode(new Uint8Array(expectedSig));
    if (!timingSafeEqualStr(expectedB64, parts[1])) return null;
    const payload = JSON.parse(decoder.decode(base64UrlDecode(parts[0])));
    if (payload && typeof payload.exp === 'number' && Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function importAesKey(keyBase64) {
  const raw = base64ToBytes(keyBase64);
  if (raw.length !== 32) {
    throw new Error('BACKUP_ENC_KEY debe ser una clave AES-256 de 32 bytes en base64.');
  }
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptBytes(plainUint8, keyBase64) {
  const key = await importAesKey(keyBase64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const input = plainUint8 instanceof Uint8Array ? plainUint8 : new Uint8Array(plainUint8);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, input);
  const cipher = new Uint8Array(cipherBuf);
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv, 0);
  out.set(cipher, iv.length);
  return out;
}

export async function decryptBytes(blobUint8, keyBase64) {
  const key = await importAesKey(keyBase64);
  const blob = blobUint8 instanceof Uint8Array ? blobUint8 : new Uint8Array(blobUint8);
  if (blob.length <= 12) {
    throw new Error('Backup encriptado inválido.');
  }
  const iv = blob.subarray(0, 12);
  const cipher = blob.subarray(12);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return new Uint8Array(plainBuf);
}
