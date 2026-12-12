// Video+audio stream route: yt-dlp resolves <=720p H.264 + audio URLs, ffmpeg remuxes to fragmented MP4.
// Note: fetching streams outside YouTube's player goes against YouTube's terms of service.
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { ID_RE } from './youtube.js';

const VIDEO_FORMAT =
  'bestvideo[height<=720][vcodec^=avc1]+bestaudio[acodec=opus]/' +
  'bestvideo[height<=720][vcodec^=avc1]+bestaudio/' +
  'best[height<=720][ext=mp4]/best[height<=720]';

export function ytDlpVideoResolver({ ytDlpPath, extraArgs = ['--js-runtimes', 'node'] }) {
  return (id) => new Promise((resolve, reject) => {
    execFile(ytDlpPath, [
      '-f', VIDEO_FORMAT,
      '-g', '--no-playlist', '--no-warnings', ...extraArgs,
      `https://www.youtube.com/watch?v=${id}`,
    ], { timeout: 45_000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`yt-dlp failed: ${(stderr || err.message).trim().split('\n').pop()}`));
      const urls = stdout.trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!urls.length || urls.length > 2 || urls.some((u) => !/^https:\/\//.test(u))) {
        return reject(new Error('yt-dlp returned invalid video URLs'));
      }
      resolve(urls);
    });
  });
}

export function buildFfmpegArgs(urls, startSec) {
  const seek = startSec > 0 ? ['-ss', String(startSec)] : [];
  return [
    '-hide_banner', '-loglevel', 'error',
    ...seek, '-i', urls[0],
    ...(urls[1] ? [...seek, '-i', urls[1]] : []),
    '-map', '0:v:0',
    '-map', urls[1] ? '1:a:0' : '0:a:0?',
    '-c:v', 'copy',
    '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', '-ar', '48000',
    '-avoid_negative_ts', 'make_zero',
    '-f', 'mp4',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
    'pipe:1',
  ];
}

export function createVideoStream({ resolve, spawn = nodeSpawn, ffmpegPath = 'ffmpeg', now = () => Date.now() }) {
  const cache = new Map(); // id -> { urls, exp }
  const inflight = new Map();

  async function urlsFor(id, fresh = false) {
    const hit = cache.get(id);
    if (!fresh && hit && hit.exp > now()) return hit.urls;
    if (inflight.has(id)) return inflight.get(id);
    const p = resolve(id).then((urls) => {
      const exps = urls.map((u) => Number(new URL(u).searchParams.get('expire'))).filter((n) => n > 0);
      const exp = exps.length ? Math.min(...exps) * 1000 - 5 * 60_000 : now() + 60 * 60_000;
      cache.set(id, { urls, exp });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return urls;
    }).finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }

  function startFfmpeg(urls, startSec, request) {
    return new Promise((resolveStart, rejectStart) => {
      const proc = spawn(ffmpegPath, buildFfmpegArgs(urls, startSec), {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let started = false;
      let closed = false;
      let errText = '';
      const out = new PassThrough();

      const kill = () => {
        if (!closed) {
          closed = true;
          try { proc.kill?.('SIGKILL'); } catch { /* ignore */ }
        }
      };
      request.raw.on('close', kill);

      proc.stderr?.on('data', (d) => {
        if (errText.length < 1024) errText += String(d);
      });

      proc.on('error', (err) => {
        if (!started) rejectStart(err);
        else out.destroy(err);
      });

      proc.stdout.on('data', (chunk) => {
        if (!started) {
          started = true;
          resolveStart({ out, kill });
        }
        if (!out.write(chunk)) {
          proc.stdout.pause();
          out.once('drain', () => proc.stdout.resume());
        }
      });

      proc.stdout.on('end', () => {
        if (started) out.end();
      });

      proc.on('close', (code) => {
        request.raw.off?.('close', kill);
        if (!started) {
          rejectStart(new Error(errText.trim() || `ffmpeg exited with code ${code}`));
        } else if (code && !closed) {
          out.destroy(new Error(errText.trim() || `ffmpeg exited with code ${code}`));
        } else {
          out.end();
        }
      });
    });
  }

  return {
    async handle(request, reply) {
      const { id } = request.params;
      if (!ID_RE.test(id)) return reply.code(400).send({ error: 'bad video id' });
      const rawStart = Number(request.query?.start ?? 0);
      const startSec = Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart * 1000) / 1000 : 0;

      let stream;
      try {
        const urls = await urlsFor(id, false);
        try {
          stream = await startFfmpeg(urls, startSec, request);
        } catch {
          const freshUrls = await urlsFor(id, true);
          stream = await startFfmpeg(freshUrls, startSec, request);
        }
      } catch (e) {
        request.log.warn({ err: e.message, id }, 'video stream failed');
        return reply.code(502).send({ error: 'could not stream this video' });
      }

      reply.code(200);
      reply.header('content-type', 'video/mp4');
      reply.header('cache-control', 'private, no-store');
      return reply.send(stream.out);
    },
  };
}
