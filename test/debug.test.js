import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { createDebugLog, redact } from '../server/debuglog.js';
import { createYtDlpResolver } from '../server/ytdlp.js';
import { clock, makeCfg, store } from './helpers.js';

const URL_V = 'https://rr1.googlevideo.com/videoplayback?expire=9999999999&ip=203.0.113.7&c=TVHTML5&sig=SECRET';
const NOW = 1_800_000_000_000;

function resolver(info, { stderr = '' } = {}) {
  const slept = [];
  const logs = [];
  const resolve = createYtDlpResolver({
    ytDlpPath: 'yt-dlp', format: 'f', now: () => NOW,
    sleep: async (ms) => { slept.push(ms); },
    exec: (bin, args, opts, cb) => cb(null, JSON.stringify(info), stderr),
    log: (m) => logs.push(m),
  });
  return { resolve, slept, logs };
}

describe('yt-dlp resolver', () => {
  it('waits until YouTube makes the URLs available', async () => {
    const now = NOW / 1000;
    const r = resolver({ requested_formats: [{ url: URL_V, available_at: now + 5 }, { url: URL_V, available_at: now + 3 }] });
    expect(await r.resolve('AAAAAAAAAAA')).toHaveLength(2);
    expect(r.slept).toEqual([6000]);
  });

  it('does not wait when the URL is already available, and caps a bad value', async () => {
    const ready = resolver({ url: URL_V, available_at: NOW / 1000 - 60 });
    await ready.resolve('AAAAAAAAAAA');
    expect(ready.slept).toEqual([]);
    const far = resolver({ url: URL_V, available_at: NOW / 1000 + 9999 });
    await far.resolve('AAAAAAAAAAA');
    expect(far.slept).toEqual([30000]);
  });

  it('logs yt-dlp warnings and rejects missing URLs', async () => {
    const r = resolver({ url: URL_V }, { stderr: 'WARNING: something odd\n' });
    await r.resolve('AAAAAAAAAAA');
    expect(r.logs[0]).toContain('something odd');
    await expect(resolver({}).resolve('AAAAAAAAAAA')).rejects.toThrow('invalid URLs');
  });
});

describe('debug log', () => {
  it('strips URLs and IP addresses but keeps times and reasons', () => {
    const out = redact(`${URL_V}: 403 from 203.0.113.7 and 2001:db8:85a3::8a2e:370:7334 at 23:15:00`);
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain('203.0.113.7');
    expect(out).not.toContain('2001:db8');
    expect(out).toContain('rr1.googlevideo.com');
    expect(out).toContain('403');
    expect(out).toContain('23:15:00');
  });

  it('prints what is playing, by title and driver, to the container log', async () => {
    const printed = [];
    const s = store();
    s.cacheSet(`v:BBBBBBBBBBB`, { title: 'Cats' }, 60_000);
    const app = await buildApp({ cfg: makeCfg(), store: s, logger: false, debug: createDebugLog({ echo: (l) => printed.push(l) }) });
    const post = (url, payload, headers) => app.inject({ method: 'POST', url, payload, headers });
    const report = { id: 'BBBBBBBBBBB', event: 'start', mode: 'youtube', position: 0, duration: 253, reason: 'not opened over https' };
    expect((await post('/api/playback', report)).statusCode).toBe(401);
    const login = await post('/api/login', { password: '123456' });
    const headers = { cookie: `tp_session=${login.cookies[0].value}` };
    await post('/api/playback', report, headers);
    await post('/api/playback', { ...report, event: 'playing', position: 61 }, headers);
    await post('/api/client-log', { message: 'canvas player: playback started\nsecond line' }, headers);
    expect((await post('/api/playback', { ...report, event: 'toString' }, headers)).statusCode).toBe(400);
    await post('/api/playback', { ...report, event: 'end', position: 252 }, headers);
    expect(printed[0]).toContain('someone: opened "Cats" (BBBBBBBBBBB) in the YouTube player (not opened over https), at 0:00 of 4:13');
    expect(printed[1]).toContain('playing "Cats" (BBBBBBBBBBB): 1:01 of 4:13');
    expect(printed[2]).toContain('browser: canvas player: playback started second line');
    expect(printed[3]).toContain('finished "Cats" (BBBBBBBBBBB) at 4:12 of 4:13');
    expect(printed).toHaveLength(4);
  });

  it('is only readable when logged in, and records a failed stream', async () => {
    const c = clock();
    const app = await buildApp({
      cfg: makeCfg(), store: store(c.now), now: c.now, logger: false, debug: createDebugLog({ now: c.now }),
      videoResolve: async () => { throw new Error(`403 Forbidden ${URL_V}`); },
    });
    expect((await app.inject('/api/debug')).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: '123456' } });
    const cookie = `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}`;
    await app.inject({ url: '/api/stream/BBBBBBBBBBB', headers: { cookie } });
    const { text } = (await app.inject({ url: '/api/debug', headers: { cookie } })).json();
    expect(text).toContain('video stream BBBBBBBBBBB failed: 403 Forbidden');
    expect(text).not.toContain('SECRET');
  });
});

describe('log times', () => {
  it('are Bangkok time, over midnight too, on the server and in the browser', async () => {
    const log = createDebugLog({ now: () => Date.UTC(2026, 11, 15, 17, 5, 9, 42) });
    log.add('hello');
    expect(log.text()).toBe('2026-12-16 00:05:09.042 +07 hello');
    const { bangkokTime } = await import('../web/src/format.js');
    expect(bangkokTime(Date.UTC(2026, 11, 15, 13, 26, 0))).toBe('2026-12-15 20:26:00.000 +07');
  });
});
