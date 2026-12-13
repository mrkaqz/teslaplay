import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { hashPassword } from '../server/crypto.js';
import { clientIp, createLockout, waitFor } from '../server/lockout.js';
import { applyPasswordReset, clearOldPassword, createSettings } from '../server/settings.js';
import { clock, makeCfg, store } from './helpers.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const fresh = (over) => makeCfg({ appPassword: '', cookieSecure: undefined, ...over });
const post = (app, url, payload, ip = '1.2.3.4', extra = {}) => app.inject({
  method: 'POST', url, payload, headers: { 'cf-connecting-ip': ip, ...extra },
});

async function setUp(pin = '246810') {
  const c = clock();
  const s = store(c.now);
  const app = await buildApp({ cfg: fresh(), store: s, now: c.now, logger: false, fetch: async () => new Response('{}') });
  expect((await post(app, '/api/setup', { password: pin })).statusCode).toBe(200);
  return { app, c, s };
}

describe('PIN', () => {
  it('must be 4 to 10 digits, and the login page learns its length', async () => {
    const c = clock();
    const app = await buildApp({ cfg: fresh(), store: store(c.now), now: c.now, logger: false });
    for (const bad of ['123', 'abc12345', '12345678901', '12 34', '']) {
      expect((await post(app, '/api/setup', { password: bad })).statusCode).toBe(400);
    }
    expect((await app.inject('/api/setup')).json().pinLength).toBe(0);
    expect((await post(app, '/api/setup', { password: '1234567890' })).statusCode).toBe(200);
    expect((await app.inject('/api/setup')).json().pinLength).toBe(10);
  });

  it('an APP_PASSWORD that is not a PIN stops the server starting', () => {
    expect(loadConfig({ DATA_DIR: './none', APP_PASSWORD: 'secret-word' }).errors.join()).toMatch(/4 to 10 digits/);
    expect(loadConfig({ DATA_DIR: './none', APP_PASSWORD: '4321' }).errors).toEqual([]);
  });

  it('clears an old text password once, so setup asks for a PIN', () => {
    const s = store(clock().now);
    s.setSecret('settings', { passwordHash: hashPassword('old long password'), googleClientId: 'kept' });
    s.sessionAdd('abc', Date.now() + DAY);
    const settings = createSettings({ cfg: fresh(), store: s });
    expect(clearOldPassword(s)).toBe(true);
    expect(settings.setupRequired()).toBe(true);
    expect(s.getSecret('settings').googleClientId).toBe('kept');
    expect(s.sessionValid('abc')).toBe(false);
    settings.save({ password: '8642' });
    expect(clearOldPassword(s)).toBe(false);
    expect(settings.pinLength()).toBe(4);
  });

  it('changing it needs the current PIN, and the new one must be a PIN', async () => {
    const { app } = await setUp();
    const cookie = `tp_session=${(await post(app, '/api/login', { password: '246810' })).cookies[0].value}`;
    const change = (body) => post(app, '/api/settings', body, '1.2.3.4', { cookie });
    expect((await change({ currentPassword: '246810', newPassword: 'abcd' })).statusCode).toBe(400);
    expect((await change({ currentPassword: '000000', newPassword: '13579' })).json().error).toMatch(/Current PIN/);
    expect((await change({ currentPassword: '246810', newPassword: '13579' })).statusCode).toBe(200);
    expect((await app.inject('/api/setup')).json().pinLength).toBe(5);
  });
});

describe('wrong PIN lockout', () => {
  it('waits 5, 10, 20 minutes after the 3rd, 4th, 5th wrong PIN, and bans after more than 10', () => {
    expect([1, 2, 3, 4, 5, 6, 10].map((n) => waitFor(n) / MIN)).toEqual([0, 0, 5, 10, 20, 40, 640]);
    expect(waitFor(11)).toBe(7 * DAY);
  });

  it('locks an address, refuses even the right PIN while locked, and clears on a right PIN', async () => {
    const { app, c } = await setUp();
    expect((await post(app, '/api/login', { password: '000000' })).json()).toMatchObject({ error: 'Wrong PIN', triesLeft: 2 });
    expect((await post(app, '/api/login', { password: '000000' })).statusCode).toBe(401);
    const third = await post(app, '/api/login', { password: '000000' });
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ retryAfter: 300, banned: false });
    // Locked: not even checked.
    expect((await post(app, '/api/login', { password: '246810' })).statusCode).toBe(429);
    // Another address is not affected.
    expect((await post(app, '/api/login', { password: '246810' }, '5.6.7.8')).statusCode).toBe(200);

    c.advance(5 * MIN + 1000);
    const fourth = await post(app, '/api/login', { password: '000000' });
    expect(fourth.json().retryAfter).toBe(600);
    c.advance(10 * MIN + 1000);
    expect((await post(app, '/api/login', { password: '246810' })).statusCode).toBe(200);
    // The count starts again.
    expect((await post(app, '/api/login', { password: '000000' })).statusCode).toBe(401);
  });

  it('bans for 7 days after more than 10 wrong PINs, until reset_password', async () => {
    const { app, c, s } = await setUp();
    let r;
    for (let i = 1; i <= 11; i++) {
      r = await post(app, '/api/login', { password: '000000' });
      c.advance(waitFor(i) + 1000);
    }
    c.advance(-(waitFor(11) + 1000));
    expect(r.json()).toMatchObject({ banned: true, retryAfter: 7 * 24 * 3600 });
    c.advance(6 * DAY);
    expect((await post(app, '/api/login', { password: '246810' })).json()).toMatchObject({ banned: true });
    c.advance(DAY + 1000);
    expect((await post(app, '/api/login', { password: '246810' })).statusCode).toBe(200);

    for (let i = 1; i <= 11; i++) { await post(app, '/api/login', { password: '000000' }); c.advance(waitFor(i) + 1000); }
    c.advance(-(waitFor(11) + 1000));
    expect(applyPasswordReset(s, true)).toBe(true);
    expect(createLockout({ store: s, now: c.now }).check('1.2.3.4').ok).toBe(true);
  });

  it('is kept in the store, so a restart does not clear it', async () => {
    const { app, c, s } = await setUp();
    for (let i = 0; i < 3; i++) await post(app, '/api/login', { password: '000000' });
    const again = await buildApp({ cfg: fresh(), store: s, now: c.now, logger: false });
    expect((await post(again, '/api/login', { password: '246810' })).statusCode).toBe(429);
  });

  it('takes the address from Cloudflare, never from X-Forwarded-For', () => {
    const req = (headers) => ({ headers, raw: { socket: { remoteAddress: '172.30.32.1' } } });
    expect(clientIp(req({ 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1' }))).toBe('9.9.9.9');
    expect(clientIp(req({ 'x-forwarded-for': '1.1.1.1' }))).toBe('172.30.32.1');
  });
});

describe('staying logged in', () => {
  it('lasts 90 days after the last use, renewed at most once a day', async () => {
    const { app, c } = await setUp();
    const cookie = `tp_session=${(await post(app, '/api/login', { password: '246810' })).cookies[0].value}`;
    const me = () => app.inject({ url: '/api/settings', headers: { cookie } });
    expect((await me()).headers['set-cookie']).toBeUndefined(); // used the same day: nothing to renew
    c.advance(89 * DAY);
    const renewed = await me();
    expect(renewed.statusCode).toBe(200);
    expect(renewed.cookies[0]).toMatchObject({ name: 'tp_session', maxAge: 90 * 86400 });
    expect((await me()).headers['set-cookie']).toBeUndefined();
    c.advance(89 * DAY);
    expect((await me()).statusCode).toBe(200);
    c.advance(91 * DAY);
    expect((await me()).statusCode).toBe(401);
  });

  it('still ends on logout', async () => {
    const { app, c } = await setUp();
    const cookie = `tp_session=${(await post(app, '/api/login', { password: '246810' })).cookies[0].value}`;
    c.advance(2 * DAY);
    await app.inject({ method: 'POST', url: '/api/logout', headers: { cookie } });
    expect((await app.inject({ url: '/api/settings', headers: { cookie } })).statusCode).toBe(401);
  });
});
