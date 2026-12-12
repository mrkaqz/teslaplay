import { describe, expect, it } from 'vitest';
import { createGoogle } from '../server/google.js';
import { clock, fakeFetch, formOf, makeCfg, store } from './helpers.js';

function setup(tokenReplies) {
  const c = clock();
  const s = store(c.now);
  const replies = [...tokenReplies];
  const fetch = fakeFetch([
    [(u) => u.endsWith('/device/code'), () => ({ json: { device_code: 'dc', user_code: 'ABC-DEF', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 } })],
    [(u) => u.endsWith('/token'), (u, init) => replies.shift()(formOf(init))],
    [(u) => u.endsWith('/revoke'), () => ({ status: 200, body: '' })],
  ]);
  const g = createGoogle({ cfg: makeCfg(), store: s, fetch, now: c.now }).for('p1');
  return { c, s, fetch, g };
}

describe('google device flow', () => {
  it('pending, slow_down, then connected', async () => {
    const { c, g, s, fetch } = setup([
      () => ({ status: 428, json: { error: 'authorization_pending' } }),
      () => ({ status: 403, json: { error: 'slow_down' } }),
      (f) => { expect(f.grant_type).toBe('urn:ietf:params:oauth:grant-type:device_code'); return { json: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } }; },
    ]);
    const d = await g.startDevice();
    expect(d.userCode).toBe('ABC-DEF');
    expect(await g.poll()).toEqual({ status: 'pending', interval: 5 });
    // Too early: no request sent
    const before = fetch.calls.length;
    expect((await g.poll()).status).toBe('pending');
    expect(fetch.calls.length).toBe(before);
    c.advance(5000);
    expect(await g.poll()).toEqual({ status: 'pending', interval: 10 });
    c.advance(10000);
    expect(await g.poll()).toEqual({ status: 'connected' });
    expect(s.getSecret('google_token:p1').refresh_token).toBe('rt');
    expect(g.connected()).toBe(true);
    expect(await g.accessToken()).toBe('at');
  });

  it('reports expiry and denial', async () => {
    const a = setup([]);
    await a.g.startDevice();
    a.c.advance(1801 * 1000);
    expect((await a.g.poll()).status).toBe('expired');

    const b = setup([() => ({ status: 403, json: { error: 'access_denied' } })]);
    await b.g.startDevice();
    expect((await b.g.poll()).status).toBe('denied');
    expect(b.g.connected()).toBe(false);
  });

  it('refreshes the access token and handles revoked grants', async () => {
    const { c, g, s } = setup([
      (f) => { expect(f.grant_type).toBe('refresh_token'); expect(f.refresh_token).toBe('rt'); return { json: { access_token: 'at2', expires_in: 3600 } }; },
      () => ({ status: 400, json: { error: 'invalid_grant' } }),
    ]);
    s.setSecret('google_token:p1', { refresh_token: 'rt' });
    expect(await g.accessToken()).toBe('at2');
    expect(await g.accessToken()).toBe('at2'); // cached
    c.advance(3600 * 1000);
    await expect(g.accessToken()).rejects.toMatchObject({ status: 401 });
    expect(g.connected()).toBe(false);
  });

  it('sign out revokes and deletes the token', async () => {
    const { g, s, fetch } = setup([]);
    s.setSecret('google_token:p1', { refresh_token: 'rt' });
    await g.signOut();
    expect(g.connected()).toBe(false);
    const revoke = fetch.calls.find((x) => x.url.endsWith('/revoke'));
    expect(formOf(revoke.init).token).toBe('rt');
  });
});
