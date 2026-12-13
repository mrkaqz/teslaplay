import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { buildLiveAudioArgs } from '../server/stream.js';
import { clock, makeCfg, store } from './helpers.js';

const VID = 'LLLLLLLLLLL';
const HLS = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/id/x/index.m3u8';

function fakeFfmpeg(behavior) {
  const spawns = [];
  const spawn = (bin, args) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = (sig) => { proc.killedWith = sig; proc.stdout.end(); proc.emit('close', null, sig); };
    spawns.push({ bin, args, proc });
    queueMicrotask(() => behavior(spawns.length, proc));
    return proc;
  };
  return { spawn, spawns };
}

async function setup(behavior, cfg = {}, url = HLS) {
  const c = clock();
  let resolves = 0;
  const { spawn, spawns } = fakeFfmpeg(behavior);
  const app = await buildApp({
    cfg: makeCfg(cfg), store: store(c.now), now: c.now, logger: false,
    liveResolve: async () => { resolves++; return [url]; },
    spawnFfmpeg: spawn,
  });
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
  const cookie = `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}`;
  return { app, cookie, spawns, resolves: () => resolves };
}

describe('live audio', () => {
  it('copies the live sound out of the HLS feed as AAC', () => {
    const args = buildLiveAudioArgs(HLS);
    expect(args).toContain(HLS);
    expect(args).toContain('-vn');
    expect(args.join(' ')).toContain('-c:a copy');
    expect(args.join(' ')).toContain('-f adts');
    expect(args.join(' ')).toContain('-live_start_index -3');
  });

  it('needs a login, a good id, and audio mode on', async () => {
    const { app, cookie } = await setup((_, p) => { p.stdout.end('x'); p.emit('close', 0); });
    expect((await app.inject(`/api/live-audio/${VID}`)).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/live-audio/bad', headers: { cookie } })).statusCode).toBe(400);
    const off = await setup(() => {}, { audioEnabled: false });
    expect((await off.app.inject({ url: `/api/live-audio/${VID}`, headers: { cookie: off.cookie } })).statusCode).toBe(404);
  });

  it('sends AAC, retrying once with a new address if ffmpeg fails before any sound', async () => {
    const { app, cookie, spawns, resolves } = await setup((n, p) => {
      if (n === 1) { p.stderr.end('Server returned 403 Forbidden'); p.emit('close', 1); return; }
      p.stdout.end('aac-bytes');
      p.emit('close', 0);
    });
    const res = await app.inject({ url: `/api/live-audio/${VID}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('audio/aac');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toBe('aac-bytes');
    expect(resolves()).toBe(2);
    expect(spawns).toHaveLength(2);
    expect(spawns[1].args).toContain(HLS);
    const debug = (await app.inject({ url: '/api/debug', headers: { cookie } })).json().text;
    expect(debug).toMatch(/live audio .*LLLLLLLLLLL.* failed, retrying with a new URL/);
    expect(debug).toMatch(/live audio .*LLLLLLLLLLL.* started/);
    expect(debug).toMatch(/live audio .*LLLLLLLLLLL.* ended after 0\.0 MB in 0 min: sent to the end/);
  });

  it('gives 502 when it can not start, and stops ffmpeg when the car hangs up', async () => {
    const failing = await setup((_, p) => { p.stderr.end('not live'); p.emit('close', 1); });
    expect((await failing.app.inject({ url: `/api/live-audio/${VID}`, headers: { cookie: failing.cookie } })).statusCode).toBe(502);

    const { app, cookie, spawns } = await setup((_, p) => p.stdout.write('aac'));
    await app.listen({ port: 0, host: '127.0.0.1' });
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/live-audio/${VID}`, { headers: { cookie }, signal: ac.signal });
    expect(res.status).toBe(200);
    const reader = res.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('aac');
    ac.abort();
    for (let i = 0; i < 50 && !spawns[0].proc.killedWith; i++) await new Promise((r) => setTimeout(r, 20));
    expect(spawns[0].proc.killedWith).toBe('SIGKILL');
    await app.close();
  });

  it('answers 410 once the live has ended and is an ordinary video', async () => {
    const { app, cookie, spawns } = await setup(() => {}, {}, 'https://rr1.googlevideo.com/videoplayback?expire=9999999999&mime=audio/mp4');
    expect((await app.inject({ url: `/api/live-audio/${VID}`, headers: { cookie } })).statusCode).toBe(410);
    expect(spawns).toHaveLength(0);
  });
});
