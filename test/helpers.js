import { openStore } from '../server/db.js';

export const SECRET = 'x'.repeat(40);

export function makeCfg(over = {}) {
  return {
    appPassword: '123456', appSecret: SECRET, googleClientId: 'cid', googleClientSecret: 'csecret',
    cookieSecure: false, audioEnabled: true, videoStreamEnabled: true, feedCacheMinutes: 20, dailyQuota: 10000,
    ytDlpPath: 'yt-dlp', ffmpegPath: 'ffmpeg',
    ...over,
  };
}

export function clock(start = Date.UTC(2026, 11, 12, 12)) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

export const store = (now) => openStore({ dataDir: ':memory:', secret: SECRET, now });

// Fake fetch: routes is a list of [match(url, init) => bool, handler(url, init) => {status, json|text, headers}]
export function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, handler] of routes) {
      if (match(String(url), init)) {
        const r = await handler(String(url), init);
        const body = r.json !== undefined ? JSON.stringify(r.json) : (r.body ?? r.text ?? '');
        return new Response(body, { status: r.status || 200, headers: r.headers || {} });
      }
    }
    return new Response('{}', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

export const formOf = (init) => Object.fromEntries(new URLSearchParams(init.body));
