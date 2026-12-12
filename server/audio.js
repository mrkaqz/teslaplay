// Audio-only mode: yt-dlp finds the audio stream, the server passes it through to <audio>.
// Used only for listening without a picture (for example while the car is moving).
// Note: fetching streams outside YouTube's player goes against YouTube's terms of service.
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { ID_RE } from './youtube.js';

export function ytDlpResolver({ ytDlpPath, extraArgs = ['--js-runtimes', 'node'] }) {
  return (id) => new Promise((resolve, reject) => {
    execFile(ytDlpPath, [
      '-f', 'bestaudio[ext=m4a]/bestaudio[acodec=opus]/bestaudio',
      '-g', '--no-playlist', '--no-warnings', ...extraArgs,
      `https://www.youtube.com/watch?v=${id}`,
    ], { timeout: 45_000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`yt-dlp failed: ${(stderr || err.message).trim().split('\n').pop()}`));
      const url = stdout.trim().split('\n')[0];
      if (!/^https:\/\//.test(url)) return reject(new Error('yt-dlp returned no URL'));
      resolve(url);
    });
  });
}

export function createAudio({ resolve, fetch = globalThis.fetch, now = () => Date.now() }) {
  const cache = new Map(); // id -> { url, exp }
  const inflight = new Map();

  async function urlFor(id, fresh = false) {
    const hit = cache.get(id);
    if (!fresh && hit && hit.exp > now()) return hit.url;
    if (inflight.has(id)) return inflight.get(id);
    const p = resolve(id).then((url) => {
      const expParam = Number(new URL(url).searchParams.get('expire'));
      const exp = expParam ? expParam * 1000 - 5 * 60_000 : now() + 60 * 60_000;
      cache.set(id, { url, exp });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return url;
    }).finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }

  async function upstream(id, range, fresh) {
    const url = await urlFor(id, fresh);
    return fetch(url, { headers: range ? { range } : {} });
  }

  return {
    async handle(request, reply) {
      const { id } = request.params;
      if (!ID_RE.test(id)) return reply.code(400).send({ error: 'bad video id' });
      const range = typeof request.headers.range === 'string' ? request.headers.range : undefined;
      let res;
      try {
        res = await upstream(id, range, false);
        if (res.status === 403 || res.status === 410) res = await upstream(id, range, true);
      } catch (e) {
        request.log.warn({ err: e.message, id }, 'audio resolve failed');
        return reply.code(502).send({ error: 'could not get audio for this video' });
      }
      if (!res.ok && res.status !== 206) {
        return reply.code(502).send({ error: `audio upstream ${res.status}` });
      }
      reply.code(res.status);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = res.headers.get(h);
        if (v) reply.header(h, v);
      }
      if (!res.headers.get('accept-ranges')) reply.header('accept-ranges', 'bytes');
      reply.header('cache-control', 'private, no-store');
      const body = res.body ? Readable.fromWeb(res.body) : null;
      request.raw.on('close', () => body?.destroy());
      return reply.send(body ?? '');
    },
  };
}
