// Audio-only mode: yt-dlp finds the audio stream, the server passes it through to <audio>.
// Used only for listening without a picture (for example while the car is moving).
// Note: fetching streams outside YouTube's player goes against YouTube's terms of service.
import { Readable } from 'node:stream';
import { ID_RE } from './youtube.js';
import { createYtDlpResolver } from './ytdlp.js';

export const AUDIO_FORMAT = 'bestaudio[ext=m4a]/bestaudio[acodec=opus]/bestaudio';

export function ytDlpResolver(opts) {
  const resolve = createYtDlpResolver({ ...opts, format: AUDIO_FORMAT });
  return async (id) => (await resolve(id))[0];
}

export function createAudio({ resolve, fetch = globalThis.fetch, now = () => Date.now(), log = () => {} }) {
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
        log(`audio ${id} failed: ${e.message}`);
        return reply.code(502).send({ error: 'could not get audio for this video' });
      }
      if (!res.ok && res.status !== 206) {
        log(`audio ${id} refused by YouTube: ${res.status}`);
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
