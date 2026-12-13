import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { createDownloads } from '../server/downloads.js';
import { videoFormat, VIDEO_FORMAT } from '../server/stream.js';
import { clock, makeCfg, store } from './helpers.js';

const VID = 'BBBBBBBBBBB';
const dirs = [];
const tmp = () => { dirs.push(mkdtempSync(join(tmpdir(), 'tp-'))); return dirs.at(-1); };
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

function fakeYtDlp() {
  const procs = [];
  const spawn = (bin, args) => {
    const proc = new EventEmitter();
    Object.assign(proc, { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {}, args });
    proc.finish = () => {
      writeFileSync(join(dirname(args[args.indexOf('-o') + 1]), 'video.mkv'), 'media');
      proc.emit('close', 0);
    };
    procs.push(proc);
    return proc;
  };
  return { spawn, procs };
}

describe('video quality', () => {
  it('limits the picture height yt-dlp may pick', () => {
    expect(videoFormat(480)).toContain('bestvideo[height<=480][vcodec^=avc1]');
    expect(videoFormat(480)).not.toContain('720');
    expect(VIDEO_FORMAT).toBe(videoFormat(720));
  });

  it('keeps a file for each quality apart, and 720p under its old name', () => {
    const dir = tmp();
    let height = 720;
    const yt = fakeYtDlp();
    const d = createDownloads({ dir, format: videoFormat, quality: () => height, spawn: yt.spawn });
    d.start(VID);
    yt.procs[0].finish();
    expect(existsSync(join(dir, `${VID}.media`))).toBe(true);

    height = 480;
    expect(d.status(VID)).toEqual({ state: 'none' });
    d.start(VID);
    expect(yt.procs[1].args.join(' ')).toContain('height<=480');
    height = 720; // changed while downloading: the file still goes under 480p
    yt.procs[1].finish();
    expect(existsSync(join(dir, `${VID}.480p.media`))).toBe(true);
    expect(d.status(VID).state).toBe('ready');
  });

  it('is chosen in Settings and refused when not offered', async () => {
    const s = store(clock().now);
    const cfg = makeCfg({ dataDir: tmp() });
    const yt = fakeYtDlp();
    const app = await buildApp({ cfg, store: s, logger: false, spawnYtDlp: yt.spawn });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const headers = { cookie: `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}` };
    const post = (payload) => app.inject({ method: 'POST', url: '/api/settings', payload, headers });
    expect((await app.inject({ url: '/api/settings', headers })).json().videoQuality).toBe(720);
    expect((await post({ videoQuality: 1080 })).statusCode).toBe(400);
    expect((await post({ videoQuality: '360' })).statusCode).toBe(400);
    expect((await post({ videoQuality: 360 })).json().videoQuality).toBe(360);
    await app.inject({ method: 'POST', url: `/api/download/${VID}`, headers });
    expect(yt.procs[0].args.join(' ')).toContain('height<=360');
    await app.close();

    // Kept across a restart.
    const again = await buildApp({ cfg: makeCfg({ dataDir: tmp() }), store: s, logger: false });
    const login2 = await again.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const headers2 = { cookie: `tp_session=${login2.cookies.find((x) => x.name === 'tp_session').value}` };
    expect((await again.inject({ url: '/api/settings', headers: headers2 })).json().videoQuality).toBe(360);
    await again.close();
  });
});

describe('buffer length', () => {
  it('is chosen in Settings, refused when not offered, and given to the player', async () => {
    const app = await buildApp({ cfg: makeCfg({ dataDir: tmp() }), store: store(clock().now), logger: false });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const headers = { cookie: `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}` };
    const post = (payload) => app.inject({ method: 'POST', url: '/api/settings', payload, headers });
    expect((await app.inject({ url: '/api/settings', headers })).json().bufferSec).toBe(60);
    expect((await app.inject({ url: '/api/me', headers })).json().bufferSec).toBe(60);
    expect((await post({ bufferSec: 45 })).statusCode).toBe(400);
    expect((await post({ bufferSec: '120' })).statusCode).toBe(400);
    expect((await post({ bufferSec: 120 })).json().bufferSec).toBe(120);
    expect((await app.inject({ url: '/api/me', headers })).json().bufferSec).toBe(120);
    await app.close();
  });
});
