import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { ensureSecret, loadConfig } from '../server/config.js';
import { openStore } from '../server/db.js';
import { makeCfg, store } from './helpers.js';

const PW = 'correct horse';
const fresh = (over) => makeCfg({ appPassword: '', googleClientId: '', googleClientSecret: '', cookieSecure: undefined, ...over });
const make = (cfg = fresh(), s = store()) => buildApp({ cfg, store: s, logger: false, fetch: async () => new Response('{}') });
const post = (app, url, payload, headers) => app.inject({ method: 'POST', url, payload, headers });
const cookieOf = (r) => ({ cookie: `tp_session=${r.cookies.find((c) => c.name === 'tp_session').value}` });
const setup = async (app, extra) => {
  const r = await post(app, '/api/setup', { password: PW, ...extra });
  expect(r.statusCode).toBe(200);
  return cookieOf(r);
};

describe('first-time setup', () => {
  it('keeps the API closed until a password is set, then works only once', async () => {
    const app = await make();
    expect((await app.inject('/api/setup')).json().required).toBe(true);
    expect((await app.inject('/api/me')).statusCode).toBe(403);
    expect((await post(app, '/api/login', { password: '' })).statusCode).toBe(403);
    expect((await post(app, '/api/setup', { password: 'short' })).statusCode).toBe(400);

    const headers = await setup(app, { googleClientId: 'cid', googleClientSecret: 'topsecret' });
    expect((await app.inject('/api/setup')).json().required).toBe(false);
    expect((await app.inject({ url: '/api/me', headers })).json().google.configured).toBe(true);
    expect((await post(app, '/api/setup', { password: 'someone else' })).statusCode).toBe(409);
    expect((await post(app, '/api/login', { password: 'someone else' })).statusCode).toBe(401);
    expect((await post(app, '/api/login', { password: PW })).statusCode).toBe(200);
  });

  it('never sends the Google secret or password back', async () => {
    const app = await make();
    const headers = await setup(app, { googleClientId: 'cid', googleClientSecret: 'topsecret' });
    expect((await app.inject('/api/settings')).statusCode).toBe(401);
    const r = await app.inject({ url: '/api/settings', headers });
    expect(r.json()).toMatchObject({ googleClientId: 'cid', googleClientSecretSet: true });
    expect(r.body).not.toContain('topsecret');
    expect(r.body).not.toContain(PW);
  });

  it('marks the cookie Secure only over HTTPS', async () => {
    const app = await make();
    await setup(app);
    const secure = async (headers) => (await post(app, '/api/login', { password: PW }, headers)).cookies[0].secure;
    expect(await secure({})).toBeFalsy();
    expect(await secure({ 'x-forwarded-proto': 'https' })).toBe(true);
  });

  it('changing the password needs the old one and ends other sessions', async () => {
    const app = await make();
    const headers = await setup(app);
    const change = (currentPassword) => post(app, '/api/settings', { currentPassword, newPassword: 'another pass' }, headers);
    expect((await change('wrong')).statusCode).toBe(400);
    const ok = await change(PW);
    expect(ok.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/me', headers })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/me', headers: cookieOf(ok) })).statusCode).toBe(200);
    expect((await post(app, '/api/login', { password: PW })).statusCode).toBe(401);
    expect((await post(app, '/api/login', { password: 'another pass' })).statusCode).toBe(200);
  });

  it('turns audio mode off without a restart', async () => {
    const app = await make();
    const headers = await setup(app);
    await post(app, '/api/settings', { audioEnabled: false }, headers);
    expect((await app.inject({ url: '/api/audio/AAAAAAAAAAA', headers })).statusCode).toBe(404);
  });

  it('environment values win and cannot be changed', async () => {
    const app = await make(fresh({ appPassword: 'from-env', googleClientId: 'env-id' }));
    expect((await app.inject('/api/setup')).json().required).toBe(false);
    const headers = cookieOf(await post(app, '/api/login', { password: 'from-env' }));
    const r = await post(app, '/api/settings', { googleClientId: 'other' }, headers);
    expect(r.json().googleClientId).toBe('env-id');
    expect((await post(app, '/api/settings', { currentPassword: 'from-env', newPassword: 'another pass' }, headers)).statusCode).toBe(400);
  });

  it('survives a restart: the key and settings are kept on disk', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'teslaplay-'));
    const boot = async () => {
      const { cfg } = loadConfig({ DATA_DIR: dataDir });
      const s = openStore({ dataDir, secret: ensureSecret(cfg) });
      return { cfg, s, app: await make(cfg, s) };
    };
    try {
      const first = await boot();
      await setup(first.app, { googleClientId: 'cid', googleClientSecret: 'cs' });
      await first.app.close(); first.s.close();
      const second = await boot();
      expect(second.cfg.appSecret).toBe(first.cfg.appSecret);
      expect(second.cfg.googleClientId).toBe('cid');
      expect((await post(second.app, '/api/login', { password: PW })).statusCode).toBe(200);
      await second.app.close(); second.s.close();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
