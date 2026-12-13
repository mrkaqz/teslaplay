import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { buildFfmpegArgs } from '../server/stream.js';
import { clock, makeCfg, store } from './helpers.js';

const VID = 'BBBBBBBBBBB';
const URL_V = 'https://rr1.googlevideo.com/videoplayback?expire=9999999999&mime=video/mp4';
const URL_A = 'https://rr1.googlevideo.com/videoplayback?expire=9999999999&mime=audio/webm';

function fakeFfmpegFactory(behavior) {
  const spawns = [];
  const spawn = (bin, args) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killedWith = null;
    proc.kill = (sig) => {
      proc.killedWith = sig;
      proc.stdout.end();
      proc.emit('close', 0);
    };
    spawns.push({ bin, args, proc });
    queueMicrotask(() => behavior(spawns.length, proc));
    return proc;
  };
  return { spawn, spawns };
}

describe('video stream', () => {
  it('builds ffmpeg args for dual and single URLs with seek', () => {
    const dual = buildFfmpegArgs([URL_V, URL_A], 42.5);
    expect(dual).toContain('-ss');
    expect(dual).toContain('42.5');
    expect(dual).toContain('1:a:0');
    expect(dual).toContain('-c:v');
    expect(dual).toContain('copy');
    expect(dual).toContain('libopus');

    const single = buildFfmpegArgs([URL_V], 0);
    expect(single).not.toContain('-ss');
    expect(single).toContain('0:a:0?');
  });

  it('requires auth and validates video id on /api/stream/:id', async () => {
    const c = clock();
    const { spawn } = fakeFfmpegFactory((_, p) => { p.stdout.end('ftyp'); p.emit('close', 0); });
    const app = await buildApp({
      cfg: makeCfg(), store: store(c.now), now: c.now, logger: false,
      videoResolve: async () => [URL_V, URL_A],
      spawnFfmpeg: spawn,
    });
    expect((await app.inject(`/api/stream/${VID}`)).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const cookie = `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}`;
    expect((await app.inject({ url: '/api/stream/bad', headers: { cookie } })).statusCode).toBe(400);
  });

  it('streams fMP4 output and retries once with fresh URL if ffmpeg fails before output', async () => {
    const c = clock();
    let resolves = 0;
    const { spawn, spawns } = fakeFfmpegFactory((n, proc) => {
      if (n === 1) {
        proc.stderr.end('403 Forbidden');
        proc.emit('close', 1);
      } else {
        proc.stdout.write('fmp4-bytes');
        proc.stdout.end();
        proc.emit('close', 0);
      }
    });
    const app = await buildApp({
      cfg: makeCfg(), store: store(c.now), now: c.now, logger: false,
      videoResolve: async () => { resolves++; return [URL_V, URL_A]; },
      spawnFfmpeg: spawn,
    });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const cookie = `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}`;

    const res = await app.inject({ url: `/api/stream/${VID}?start=12.3`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('video/mp4');
    expect(res.body).toBe('fmp4-bytes');
    expect(resolves).toBe(2);
    expect(spawns).toHaveLength(2);
    expect(spawns[1].args).toContain('12.3');
    // How much was sent and why it ended, to tell a dropped connection from the end.
    const debug = (await app.inject({ url: '/api/debug', headers: { cookie } })).json().text;
    expect(debug).toMatch(/video stream .*BBBBBBBBBBB.* ended after 0\.0 MB in \d+s: sent to the end/);
  });

  it('returns 404 when videoStreamEnabled is false', async () => {
    const c = clock();
    const app = await buildApp({
      cfg: makeCfg({ videoStreamEnabled: false }), store: store(c.now), now: c.now, logger: false,
      videoResolve: async () => [URL_V],
    });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const cookie = `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}`;
    expect((await app.inject({ url: `/api/stream/${VID}`, headers: { cookie } })).statusCode).toBe(404);
  });
});
