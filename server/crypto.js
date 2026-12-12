import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const keyFrom = (secret, purpose) => createHash('sha256').update(`${purpose}:${secret}`).digest();

// AES-256-GCM. Output: base64(iv | tag | ciphertext)
export function encrypt(secret, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFrom(secret, 'enc'), iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function decrypt(secret, blob) {
  const buf = Buffer.from(blob, 'base64');
  const d = createDecipheriv('aes-256-gcm', keyFrom(secret, 'enc'), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

export function sign(secret, value) {
  return createHmac('sha256', keyFrom(secret, 'sig')).update(value).digest('base64url');
}

export function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${scryptSync(password, salt, 32).toString('base64')}`;
}

export function verifyPassword(password, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split('.');
  return safeEqual(scryptSync(password, Buffer.from(salt, 'base64'), 32).toString('base64'), hash);
}
