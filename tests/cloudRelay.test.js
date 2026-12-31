import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  decryptBytes,
  encryptBytes,
  hashPassword,
  sha256Hex,
  signToken,
  timingSafeEqualStr,
  verifyPassword,
  verifyToken
} from '../cloud-relay/src/crypto.js';

test('cloud-relay crypto: PBKDF2 password hash & verify', async () => {
  const hash = await hashPassword('MiClaveSegura123!');
  assert.ok(hash.includes(':'));
  assert.equal(await verifyPassword('MiClaveSegura123!', hash), true);
  assert.equal(await verifyPassword('otra-clave', hash), false);
  assert.equal(await verifyPassword('', hash), false);
  assert.equal(await verifyPassword('abc', 'invalid-format'), false);
});

test('cloud-relay crypto: HMAC token sign, verify, tamper & expiry', async () => {
  const secret = crypto.randomBytes(32).toString('hex');
  const token = await signToken({ role: 'admin', exp: Date.now() + 60_000 }, secret);
  const payload = await verifyToken(token, secret);
  assert.equal(payload?.role, 'admin');

  // Wrong secret
  assert.equal(await verifyToken(token, 'otro-secreto'), null);

  // Tampered payload
  const [p, s] = token.split('.');
  const fakePayload = Buffer.from(JSON.stringify({ role: 'owner', exp: Date.now() + 60_000 })).toString('base64url');
  assert.equal(await verifyToken(`${fakePayload}.${s}`, secret), null);
  assert.equal(await verifyToken(`${p}.tampered`, secret), null);

  // Expired
  const expired = await signToken({ role: 'owner', exp: Date.now() - 1000 }, secret);
  assert.equal(await verifyToken(expired, secret), null);
});

test('cloud-relay crypto: AES-256-GCM encrypt/decrypt round-trip & wrong key rejection', async () => {
  const key = crypto.randomBytes(32).toString('base64');
  const wrongKey = crypto.randomBytes(32).toString('base64');
  const original = new TextEncoder().encode('StockSys SQLite Backup Test Payload — ñáéíóú');

  const enc1 = await encryptBytes(original, key);
  const enc2 = await encryptBytes(original, key);
  // Random IV ensures different ciphertext each time
  assert.notEqual(Buffer.from(enc1).toString('hex'), Buffer.from(enc2).toString('hex'));

  const dec = await decryptBytes(enc1, key);
  assert.equal(new TextDecoder().decode(dec), new TextDecoder().decode(original));

  await assert.rejects(() => decryptBytes(enc1, wrongKey));
  await assert.rejects(() => decryptBytes(new Uint8Array([1, 2, 3]), key));
});

test('cloud-relay crypto: sha256Hex & timingSafeEqualStr', async () => {
  const h = await sha256Hex('abc');
  assert.equal(h, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(timingSafeEqualStr('secret1', 'secret1'), true);
  assert.equal(timingSafeEqualStr('secret1', 'secret2'), false);
  assert.equal(timingSafeEqualStr('short', 'longer'), false);
});
