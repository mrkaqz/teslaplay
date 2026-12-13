import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { clock, fakeFetch, makeCfg, store } from './helpers.js';

const VID = 'AAAAAAAAAAA';
const AUDIO_URL = 'https://rr1.googlevideo.com/videoplayback?expire=9999999999&id=1';

async function setup() {
  const c = clock();
  const s = store(c.now);
  let resolves = 0;
  const fetch = fakeFetch([
    [(u) => u.startsWith('https://rr1.googlevideo.com/'), (u, init) => {
      const range = init.headers?.range;
      if (range === 'bytes=0-3') return { status: 206, body: 'abcd', headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-3/10', 'content-length': '4' } };
      return { status: 200, body: 'abcdefghij', headers: { 'content-type': 'audio/mp4', 'content-length': '10' } };
    }],
  ]);
  const app = await buildApp({
    cfg: makeCfg(), store: s, fetch, now: c.now, logger: false,
    audioResolve: async () => { resolves++; return AUDIO_URL; },
  });
  const login = async () => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { password: '123456' } });
    expect(r.statusCode).toBe(200);
    const ck = r.cookies.find((x) => x.name === 'tp_session');
    expect(ck.httpOnly).toBe(true);
    return { cookie: `tp_session=${ck.value}` };
  };
  return { app, login, resolves: () => resolves };
}

describe('http app', () => {
  it('health check is open, API needs login', async () => {
    const { app } = await setup();
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/api/me')).statusCode).toBe(401);
    expect((await app.inject(`/api/audio/${VID}`)).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/me', headers: { cookie: 'tp_session=forged.sig' } })).statusCode).toBe(401);
  });

  it('rejects a wrong password and accepts the right one', async () => {
    const { app, login } = await setup();
    const bad = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'nope' } });
    expect(bad.statusCode).toBe(401);
    const headers = await login();
    const me = await app.inject({ url: '/api/me', headers });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ google: { configured: true, connected: false } });
    await app.inject({ method: 'POST', url: '/api/logout', headers });
    expect((await app.inject({ url: '/api/me', headers })).statusCode).toBe(401);
  });

  it('rate-limits login attempts', async () => {
    const { app } = await setup();
    let last;
    for (let i = 0; i < 11; i++) last = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'x' } });
    expect(last.statusCode).toBe(429);
  });

  it('passes Range through the audio proxy and caches the resolved URL', async () => {
    const { app, login, resolves } = await setup();
    const headers = await login();
    const part = await app.inject({ url: `/api/audio/${VID}`, headers: { ...headers, range: 'bytes=0-3' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 0-3/10');
    expect(part.body).toBe('abcd');
    const full = await app.inject({ url: `/api/audio/${VID}`, headers });
    expect(full.statusCode).toBe(200);
    expect(full.body).toBe('abcdefghij');
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(resolves()).toBe(1);
    expect((await app.inject({ url: '/api/audio/bad', headers })).statusCode).toBe(400);
  });

  it('YouTube routes say "not connected" until Google sign-in', async () => {
    const { app, login } = await setup();
    const headers = await login();
    const r = await app.inject({ url: '/api/home', headers });
    expect(r.statusCode).toBe(409); // not 401, which would send the app back to its login screen
    expect(r.json().error).toMatch(/not connected/);
  });
});
