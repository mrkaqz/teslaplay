import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { createProfiles } from '../server/profiles.js';
import { MAX_QUEUE, createQueue, parseVideoId } from '../server/queue.js';
import { clock, makeCfg, store } from './helpers.js';

const ID = 'dQw4w9WgXcQ';
const ids = ['aaaaaaaaaa1', 'bbbbbbbbbb2', 'ccccccccc_3'];

describe('parseVideoId', () => {
  it('finds the video in every kind of YouTube link', () => {
    for (const link of [
      ID, ` ${ID} `,
      `https://www.youtube.com/watch?v=${ID}`, `https://m.youtube.com/watch?v=${ID}&t=42s`,
      `youtube.com/watch?feature=share&v=${ID}`, `https://music.youtube.com/watch?v=${ID}&list=RD1`,
      `https://youtu.be/${ID}?si=abc`, `https://www.youtube.com/shorts/${ID}`,
      `https://www.youtube.com/live/${ID}?feature=share`, `https://www.youtube.com/embed/${ID}`,
    ]) expect(parseVideoId(link), link).toBe(ID);
  });

  it('finds a link inside longer text, as the YouTube Share button sends it', () => {
    for (const text of [
      `Cool song https://youtu.be/${ID}?si=abc`,
      `https://youtu.be/${ID}\nCool song`,
      `Watch "Cool song" (https://www.youtube.com/watch?v=${ID}).`,
      `${'x'.repeat(40)} m.youtube.com/watch?v=${ID} tail`,
    ]) expect(parseVideoId(text), text).toBe(ID);
    // The first link that is a video wins, however many other links come before it.
    expect(parseVideoId(`https://example.com/a https://www.youtube.com/@chan https://youtu.be/${ID}`)).toBe(ID);
  });

  it('still refuses text whose links are not YouTube videos', () => {
    for (const bad of [
      `Look https://evil.com/watch?v=${ID}`, `see notyoutube.com/watch?v=${ID}`,
      `a https://youtube.com.evil.com/watch?v=${ID} b`, 'hello https://www.youtube.com/@channel there',
      'two words only',
    ]) expect(parseVideoId(bad), bad).toBeNull();
  });

  it('refuses anything else', () => {
    for (const bad of ['', 'hello', `https://evil.com/watch?v=${ID}`, `https://youtube.com.evil.com/watch?v=${ID}`,
      'https://www.youtube.com/@channel', 'https://www.youtube.com/watch?v=short', 'https://youtu.be/', undefined]) {
      expect(parseVideoId(bad), String(bad)).toBeNull();
    }
  });
});

describe('queue', () => {
  it('adds once, removes, reorders the same videos only, clears, and has a limit', () => {
    const q = createQueue({ store: store(clock().now) });
    for (const id of ids) q.add('p1', { id, title: id });
    expect(q.add('p1', { id: ids[0] }).map((v) => v.id)).toEqual(ids);
    expect(q.reorder('p1', [ids[2], ids[0], ids[1]]).map((v) => v.id)).toEqual([ids[2], ids[0], ids[1]]);
    expect(q.reorder('p1', [ids[0], ids[1]])).toBeNull();
    expect(q.reorder('p1', [ids[0], ids[0], ids[1]])).toBeNull();
    expect(q.reorder('p1', [ids[0], ids[1], 'zzzzzzzzzzz'])).toBeNull();
    expect(q.remove('p1', ids[0]).map((v) => v.id)).toEqual([ids[2], ids[1]]);
    expect(q.list('p2')).toEqual([]);
    expect(q.clear('p1')).toEqual([]);
    for (let i = 0; i < MAX_QUEUE; i++) q.add('p1', { id: `v${String(i).padStart(10, '0')}` });
    expect(q.add('p1', { id: ID })).toBe(false);
  });

  it('is shared by the devices of one driver, kept apart between drivers, and needs a login', async () => {
    const c = clock();
    const s = store(c.now);
    for (const id of [ID, ...ids]) s.cacheSet(`v:${id}`, { id, title: `title ${id}`, channelTitle: 'ch', thumb: 't.jpg', duration: 60 }, 3600_000);
    const drivers = createProfiles({ store: s });
    drivers.add({ id: 'aaaaaaaaaaaa', name: 'A' });
    drivers.add({ id: 'bbbbbbbbbbbb', name: 'B' });
    const app = await buildApp({ cfg: makeCfg(), store: s, now: c.now, logger: false, fetch: async () => new Response('{}') });
    const login = async () => `tp_session=${(await app.inject({ method: 'POST', url: '/api/login', payload: { password: '123456' } })).cookies[0].value}`;
    const car = await login();
    const phone = await login();
    const call = (cookie, method, url, payload) => app.inject({ method, url, payload, headers: { cookie } });

    expect((await app.inject('/api/queue')).statusCode).toBe(401);
    expect((await call(phone, 'POST', '/api/queue', { url: 'https://example.com/x' })).statusCode).toBe(400);
    const added = await call(phone, 'POST', '/api/queue', { url: `https://youtu.be/${ID}?si=x` });
    expect(added.json().videos[0]).toMatchObject({ id: ID, title: `title ${ID}`, thumb: 't.jpg' });
    await call(phone, 'POST', '/api/queue', { id: ids[0] });
    expect((await call(car, 'GET', '/api/queue')).json().videos.map((v) => v.id)).toEqual([ID, ids[0]]);
    expect((await call(car, 'PUT', '/api/queue', { ids: [ids[0], ID] })).json().videos.map((v) => v.id)).toEqual([ids[0], ID]);
    expect((await call(car, 'PUT', '/api/queue', { ids: [ID] })).statusCode).toBe(400);
    expect((await call(car, 'DELETE', `/api/queue/${ids[0]}`)).json().videos.map((v) => v.id)).toEqual([ID]);

    // Another driver has their own queue.
    const session = await login();
    const picked = await call(session, 'POST', '/api/profiles/bbbbbbbbbbbb/select');
    const other = `${session}; tp_profile=${picked.cookies.find((k) => k.name === 'tp_profile').value}`;
    expect((await call(other, 'GET', '/api/queue')).json().videos).toEqual([]);
    expect((await call(car, 'DELETE', '/api/queue')).json().videos).toEqual([]);
  });
});
