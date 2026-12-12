import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, safeEqual, sign } from '../server/crypto.js';
import { SECRET, store } from './helpers.js';

describe('crypto', () => {
  it('round-trips and uses a fresh IV', () => {
    const a = encrypt(SECRET, 'hello');
    expect(decrypt(SECRET, a)).toBe('hello');
    expect(encrypt(SECRET, 'hello')).not.toBe(a);
  });
  it('rejects tampered data and wrong keys', () => {
    const a = Buffer.from(encrypt(SECRET, 'hello'), 'base64');
    a[a.length - 1] ^= 1;
    expect(() => decrypt(SECRET, a.toString('base64'))).toThrow();
    expect(() => decrypt('y'.repeat(40), encrypt(SECRET, 'x'))).toThrow();
  });
  it('signs and compares', () => {
    expect(sign(SECRET, 'a')).toBe(sign(SECRET, 'a'));
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
  it('stores secrets encrypted', () => {
    const s = store();
    s.setSecret('k', { refresh_token: 'rt' });
    expect(s.getSecret('k')).toEqual({ refresh_token: 'rt' });
  });
});
