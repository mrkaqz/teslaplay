import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { createDownloads } from '../server/downloads.js';
import { waitForDownload } from '../web/src/download.js';
import { clock, makeCfg, store } from './helpers.js';

const VID = 'BBBBBBBBBBB';
const dirs = [];
const tmp = () => { dirs.push(mkdtempSync(join(tmpdir(), 'tp-'))); return dirs.at(-1); };
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

function fakeYtDlp() {
  const procs = [];
  const spawn = (bin, args) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => { proc.killed = true; };
    proc.out = dirname(args[args.indexOf('-o') + 1]);
    proc.finish = (code = 0, bytes = 'media') => {
      if (code === 0) writeFileSync(join(proc.out, 'video.mkv'), bytes);
      proc.emit('close', code);
    };
    procs.push(proc);
    return proc;
  };
  return { spawn, procs };
}
const tick = () => new Promise((r) => setImmediate(r));

describe('downloads', () => {
  it('reports progress, then keeps the finished file', async () => {
    const dir = tmp();
    const yt = fakeYtDlp();
    const d = createDownloads({ dir, format: 'f', spawn: yt.spawn });
    expect(d.status(VID)).toEqual({ state: 'none' });
    expect(d.start(VID).state).toBe('downloading');
    d.start(VID); // a second request joins the same download
    expect(yt.procs).toHaveLength(1);

    yt.procs[0].stdout.write('TP|none|500|NA|1000\n');
    await tick();
    expect(d.status(VID)).toMatchObject({ state: 'downloading', stage: 'audio', percent: 50 });
    yt.procs[0].stdout.write('[Merger] Merging formats into "video.mkv"\n');
    await tick();
    expect(d.status(VID).state).toBe('merging');

    yt.procs[0].finish();
    expect(d.status(VID).state).toBe('ready');
    expect(existsSync(d.file(VID))).toBe(true);
    expect(readdirSync(dir)).toEqual([`${VID}.media`]);
  });

  it('logs what it downloads and how far it got', async () => {
    const lines = [];
    const yt = fakeYtDlp();
    const c = clock();
    const d = createDownloads({ dir: tmp(), format: 'f', spawn: yt.spawn, log: (m) => lines.push(m), label: () => '"Cats"', now: c.now });
    d.start(VID);
    for (const done of [50, 120, 150, 990]) {
      c.advance(1000);
      yt.procs[0].stdout.write(`TP|avc1|${done * 1e4}|${1000 * 1e4}|NA\n`);
      await tick();
    }
    yt.procs[0].finish();
    d.start(VID);
    expect(lines).toEqual([
      'download started: video of "Cats"',
      expect.stringContaining('downloading video of "Cats": 12% (1.2 of 10.0 MB'),
      expect.stringContaining('99%'),
      expect.stringContaining('download finished: video of "Cats"'),
      expect.stringContaining('is already downloaded'),
    ]);
  });

  it('reports a failure and allows a retry', async () => {
    const yt = fakeYtDlp();
    const d = createDownloads({ dir: tmp(), format: 'f', spawn: yt.spawn });
    d.start(VID);
    yt.procs[0].stderr.write('ERROR: Video unavailable\n');
    await tick();
    yt.procs[0].finish(1);
    expect(d.status(VID)).toMatchObject({ state: 'error', error: 'ERROR: Video unavailable' });
    expect(d.start(VID).state).toBe('downloading');
  });

  it('removes the oldest files over the limit and cancels the oldest extra download', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'oldoldoldol.media'), 'x'.repeat(80));
    utimesSync(join(dir, 'oldoldoldol.media'), new Date(1000), new Date(1000));
    const yt = fakeYtDlp();
    const d = createDownloads({ dir, format: 'f', spawn: yt.spawn, maxBytes: 100 });
    d.start('aaaaaaaaaaa');
    d.start('bbbbbbbbbbb');
    d.start('ccccccccccc');
    expect(yt.procs[0].killed).toBe(true);
    expect(d.status('aaaaaaaaaaa')).toEqual({ state: 'none' });
    yt.procs[2].finish(0, 'y'.repeat(60));
    expect(d.file('ccccccccccc')).toBeTruthy();
    expect(d.file('oldoldoldol')).toBeNull();
  });

  it('leaves the folders of running downloads alone when the cache is full', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'oldoldoldol.media'), 'x'.repeat(80));
    utimesSync(join(dir, 'oldoldoldol.media'), new Date(1000), new Date(1000));
    const yt = fakeYtDlp();
    const d = createDownloads({ dir, format: 'f', spawn: yt.spawn, maxBytes: 50 });
    d.start('aaaaaaaaaaa');
    utimesSync(yt.procs[0].out, new Date(2000), new Date(2000));
    d.start('bbbbbbbbbbb');
    yt.procs[1].finish(0, 'y'.repeat(60));
    expect(d.file('oldoldoldol')).toBeNull(); // the cleanup went past the folder
    expect(existsSync(yt.procs[0].out)).toBe(true);
    expect(d.status('aaaaaaaaaaa').state).toBe('downloading');
  });

  it('streams from the downloaded file without asking YouTube again', async () => {
    const c = clock();
    const yt = fakeYtDlp();
    const spawns = [];
    const app = await buildApp({
      cfg: makeCfg({ dataDir: tmp() }), store: store(c.now), logger: false,
      videoResolve: async () => { throw new Error('should not be called'); },
      spawnYtDlp: yt.spawn,
      spawnFfmpeg: (bin, args) => {
        spawns.push(args);
        const proc = new EventEmitter();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.kill = () => {};
        queueMicrotask(() => { proc.stdout.write('fmp4'); proc.stdout.end(); proc.emit('close', 0); });
        return proc;
      },
    });
    expect((await app.inject({ method: 'POST', url: `/api/download/${VID}` })).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const cookie = `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}`;
    expect((await app.inject({ method: 'POST', url: `/api/download/${VID}`, headers: { cookie } })).json().state).toBe('downloading');
    yt.procs[0].finish();
    expect((await app.inject({ url: `/api/download/${VID}`, headers: { cookie } })).json().state).toBe('ready');
    // No start time: seeking would run the real ffprobe, which ffmpeg.test.js covers.
    const res = await app.inject({ url: `/api/stream/${VID}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(spawns[0].join(' ')).toContain(`${VID}.media`);
    await app.close();
  });

  it('the browser waits until the file is ready', async () => {
    const replies = [{ state: 'downloading' }, new Error('offline'), { state: 'none' }, { state: 'merging' }, { state: 'ready' }];
    const api = async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; };
    const seen = [];
    expect(await waitForDownload(api, VID, { onProgress: (j) => seen.push(j.state), isCancelled: () => false, sleep: async () => {} })).toBe(true);
    expect(seen.at(-1)).toBe('ready');
    await expect(waitForDownload(async () => ({ state: 'error', error: 'nope' }), VID, { isCancelled: () => false })).rejects.toThrow('nope');
  });
});

describe('unmerged download', () => {
  it('is reported instead of being played without sound', () => {
    const yt = fakeYtDlp();
    const d = createDownloads({ dir: tmp(), format: 'f', spawn: yt.spawn });
    d.start(VID);
    writeFileSync(join(yt.procs[0].out, 'video.f251.webm'), 'audio');
    yt.procs[0].finish(0, 'video only');
    expect(d.status(VID)).toMatchObject({ state: 'error', error: 'video and audio were not merged' });
  });
});

describe('audio download', () => {
  it('is kept apart from the video and served with byte ranges', async () => {
    const c = clock();
    const yt = fakeYtDlp();
    const app = await buildApp({
      cfg: makeCfg({ dataDir: tmp() }), store: store(c.now), logger: false, spawnYtDlp: yt.spawn,
      audioResolve: async () => { throw new Error('should not be called'); },
    });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'pw-123' } });
    const headers = { cookie: `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}` };
    await app.inject({ method: 'POST', url: `/api/download/${VID}?kind=audio`, headers });
    yt.procs[0].finish(0, '0000ftypM4A-0123456789');
    expect((await app.inject({ url: `/api/download/${VID}?kind=audio`, headers })).json().state).toBe('ready');
    expect((await app.inject({ url: `/api/download/${VID}`, headers })).json().state).toBe('none');

    const full = await app.inject({ url: `/api/audio/${VID}`, headers });
    expect([full.statusCode, full.headers['content-type'], full.body.length]).toEqual([200, 'audio/mp4', 22]);
    const part = await app.inject({ url: `/api/audio/${VID}`, headers: { ...headers, range: 'bytes=4-7' } });
    expect([part.statusCode, part.body, part.headers['content-range']]).toEqual([206, 'ftyp', 'bytes 4-7/22']);
    const tail = await app.inject({ url: `/api/audio/${VID}`, headers: { ...headers, range: 'bytes=-3' } });
    expect(tail.body).toBe('789');
    expect((await app.inject({ url: `/api/audio/${VID}`, headers: { ...headers, range: 'bytes=99-' } })).statusCode).toBe(416);
    await app.close();
  });
});
