import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { fakeFetch, formOf, makeCfg, store } from './helpers.js';

// A fake Google: whoever "scans the QR" is named in `who`.
async function setup(s = store()) {
  const state = { who: 'ann' };
  const channel = (name) => 'UC' + name.padEnd(22, 'x');
  const userOf = (init) => init.headers.authorization.slice('Bearer at-'.length);
  const fetch = fakeFetch([
    [(u) => u.endsWith('/device/code'), () => ({ json: { device_code: 'dc', user_code: 'AB-CD', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 } })],
    [(u) => u.endsWith('/token'), (u, init) => {
      const f = formOf(init);
      const name = f.refresh_token ? f.refresh_token.slice(3) : state.who;
      if (!name) return { status: 428, json: { error: 'authorization_pending' } };
      return { json: { access_token: `at-${name}`, refresh_token: `rt-${name}`, expires_in: 3600 } };
    }],
    [(u) => u.endsWith('/revoke'), () => ({ body: '' })],
    [(u) => u.includes('/channels?'), (u, init) => ({ json: { items: [{ id: channel(userOf(init)), snippet: { title: userOf(init), thumbnails: {} } }] } })],
    [(u) => u.includes('/subscriptions?'), (u, init) => ({ json: { items: [{ snippet: { title: `${userOf(init)}-sub`, resourceId: { channelId: channel('z') }, thumbnails: {} } }] } })],
  ]);
  // The client is stored as the settings page does it, so it can be changed there.
  s.setSecret('settings', { googleClientId: 'cid', googleClientSecret: 'csecret' });
  const app = await buildApp({ cfg: makeCfg({ googleClientId: '', googleClientSecret: '' }), store: s, fetch, logger: false });
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: '123456' } });
  const jar = { tp_session: login.cookies[0].value };
  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, cookies: jar });
    for (const c of r.cookies) jar[c.name] = c.value;
    return r;
  };
  const me = async () => (await call('GET', '/api/me')).json();
  const connect = async (who, profile) => {
    state.who = who;
    const d = (await call('POST', '/api/google/device', { profile })).json();
    const r = (await call('POST', '/api/google/poll', { profile: d.profile })).json();
    return { ...r, id: d.profile };
  };
  const subs = async () => (await call('GET', '/api/subscriptions')).json().channels?.map((c) => c.title);
  return { s, fetch, jar, call, me, connect, subs };
}

describe('driver profiles', () => {
  it('turns the single sign-in of an old install into the first profile', async () => {
    const s = store();
    s.setSecret('google_token', { refresh_token: 'rt-ann' });
    const { me, subs } = await setup(s);
    const m = await me();
    expect(m.profiles).toHaveLength(1);
    expect(m.profile).toMatchObject({ name: 'ann', connected: true });
    expect(s.getSecret('google_token')).toBeNull();
    expect(await subs()).toEqual(['ann-sub']);
  });

  it('gives each driver their own account and cache', async () => {
    const { me, connect, subs, call } = await setup();
    const ann = await connect('ann');
    expect(await subs()).toEqual(['ann-sub']);
    const bob = await connect('bob', 'new');
    expect((await me()).profile.name).toBe('bob'); // the new driver is selected
    expect(await subs()).toEqual(['bob-sub']);
    await call('POST', `/api/profiles/${ann.id}/select`);
    expect(await subs()).toEqual(['ann-sub']);

    await call('DELETE', `/api/profiles/${bob.id}`);
    const m = await me();
    expect(m.profiles.map((p) => p.name)).toEqual(['ann']);
    expect(await subs()).toEqual(['ann-sub']);
  });

  it('falls back when the chosen profile is gone', async () => {
    const { me, connect, jar } = await setup();
    await connect('ann');
    jar.tp_profile = 'ffffffffffff';
    expect((await me()).profile.name).toBe('ann');
  });

  it('adds nothing for a cancelled sign-in, and no twin for a known account', async () => {
    const { me, connect, call } = await setup();
    await call('POST', '/api/google/device', { profile: 'new' });
    expect((await me()).profiles).toHaveLength(0);
    const first = await connect('ann', 'new');
    await connect('ann', 'new');
    const m = await me();
    expect(m.profiles).toHaveLength(1);
    expect(m.profile.id).toBe(first.id);
  });

  it('follows the account when a driver reconnects with another one, and renames', async () => {
    const { me, connect, subs, call } = await setup();
    const ann = await connect('ann');
    expect(await subs()).toEqual(['ann-sub']);
    await connect('cat', ann.id);
    expect((await me()).profile.name).toBe('cat');
    expect(await subs()).toEqual(['cat-sub']);
    expect((await call('PATCH', `/api/profiles/${ann.id}`, { name: ' Dad ' })).statusCode).toBe(200);
    expect((await me()).profile.name).toBe('Dad');
    expect((await call('PATCH', `/api/profiles/${ann.id}`, { name: '' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/profiles/nope', { name: 'x' })).statusCode).toBe(404);
  });

  it('keeps the end-of-playback choice per driver', async () => {
    const { me, connect, call } = await setup();
    const ann = await connect('ann');
    const bob = await connect('bob', 'new');
    expect((await me()).profile).toMatchObject({ autoplayVideo: false, autoplayAudio: true });
    expect((await call('PATCH', `/api/profiles/${bob.id}`, { autoplayVideo: true, autoplayAudio: false })).statusCode).toBe(200);
    expect((await call('PATCH', `/api/profiles/${bob.id}`, { autoplayVideo: 'yes' })).statusCode).toBe(400);
    const m = await me();
    expect(m.profile).toMatchObject({ name: 'bob', autoplayVideo: true, autoplayAudio: false });
    expect(m.profiles.find((p) => p.id === ann.id)).toMatchObject({ autoplayVideo: false, autoplayAudio: true });
  });

  it('keeps whether to open as video or audio per driver', async () => {
    const { me, connect, call } = await setup();
    const ann = await connect('ann');
    const bob = await connect('bob', 'new');
    expect((await me()).profile.startMode).toBe('video');
    expect((await call('PATCH', `/api/profiles/${bob.id}`, { startMode: 'audio' })).statusCode).toBe(200);
    expect((await call('PATCH', `/api/profiles/${bob.id}`, { startMode: 'radio' })).statusCode).toBe(400);
    const m = await me();
    expect(m.profile).toMatchObject({ name: 'bob', startMode: 'audio' });
    expect(m.profiles.find((p) => p.id === ann.id).startMode).toBe('video');
  });

  it('signs everyone out when the Google client changes', async () => {
    const { me, connect, call } = await setup();
    await connect('ann');
    await connect('bob', 'new');
    await call('POST', '/api/settings', { googleClientId: 'another-client' });
    expect((await me()).profiles.map((p) => p.connected)).toEqual([false, false]);
  });
});
