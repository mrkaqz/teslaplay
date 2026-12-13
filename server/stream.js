// Video+audio stream route: yt-dlp resolves <=720p H.264 + audio URLs, ffmpeg remuxes to fragmented MP4.
// Note: fetching streams outside YouTube's player goes against YouTube's terms of service.
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { ID_RE } from './youtube.js';
import { createYtDlpResolver } from './ytdlp.js';

// Picture heights a driver can choose in Settings; lower ones suit a slow connection.
export const VIDEO_QUALITIES = [720, 480, 360];
// How many seconds the canvas player loads ahead of what is playing.
export const BUFFER_CHOICES = [30, 60, 120, 180];
export const DEFAULT_QUALITY = 720;
export const videoFormat = (height = DEFAULT_QUALITY) => (
  `bestvideo[height<=${height}][vcodec^=avc1]+bestaudio[acodec=opus]/` +
  `bestvideo[height<=${height}][vcodec^=avc1]+bestaudio/` +
  `best[height<=${height}][ext=mp4]/best[height<=${height}]`);
export const VIDEO_FORMAT = videoFormat();

// quality() gives the height chosen in Settings at the time of each request.
export function ytDlpVideoResolver({ quality = () => DEFAULT_QUALITY, ...opts }) {
  return (id) => createYtDlpResolver({ ...opts, format: videoFormat(quality()) })(id);
}

export function buildFfmpegArgs(urls, startSec) {
  // The picture is copied, so it can only start at a keyframe. Without -noaccurate_seek the sound
  // would start exactly at startSec instead, seconds apart from the picture.
  const seek = startSec > 0 ? ['-noaccurate_seek', '-ss', String(startSec)] : [];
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

// What to ask ffmpeg for to start at this keyframe. It backs off by some 0.15s from what it is
// given (B-frames, Opus pre-skip), which would land on the keyframe before.
export const seekPoint = (keyframe) => (keyframe > 0 ? keyframe + 0.5 : 0);

// The keyframe a seek to "sec" in this file really starts from.
export function findKeyframe(file, sec, ffmpegPath = 'ffmpeg') {
  const ffprobe = ffmpegPath.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1');
  return new Promise((resolve) => {
    execFile(ffprobe, [
      '-v', 'error', '-select_streams', 'v:0', '-read_intervals', `${sec}%+#1`,
      '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file,
    ], { timeout: 5000 }, (err, stdout) => {
      const at = parseFloat(stdout);
      resolve(!err && at >= 0 && at <= sec ? at : sec);
    });
  });
}

// Stream URLs from yt-dlp, kept until shortly before YouTube expires them. variant() tells
// cached URLs of one quality from another.
export function createUrlCache({ resolve, variant = () => '', now = () => Date.now() }) {
  const cache = new Map(); // id -> { urls, exp }
  const inflight = new Map();

  return async function urlsFor(id, fresh = false) {
    const key = `${id}|${variant()}`;
    const hit = cache.get(key);
    if (!fresh && hit && hit.exp > now()) return hit.urls;
    if (inflight.has(key)) return inflight.get(key);
    const p = resolve(id).then((urls) => {
      const exps = urls.map((u) => Number(new URL(u).searchParams.get('expire'))).filter((n) => n > 0);
      const exp = exps.length ? Math.min(...exps) * 1000 - 5 * 60_000 : now() + 60 * 60_000;
      cache.set(key, { urls, exp });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return urls;
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
}

export function runFfmpeg({ spawn = nodeSpawn, ffmpegPath = 'ffmpeg', now = () => Date.now(), args, request }) {
  return new Promise((resolveStart, rejectStart) => {
    const proc = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let started = false;
    let closed = false;
    let errText = '';
    const out = new PassThrough();
    let sent = 0;
    const t0 = now();
    let reportEnd;
    const ended = new Promise((r) => { reportEnd = r; });

    let exited = null; // { code, signal } once ffmpeg has stopped
    proc.on?.('exit', (code, signal) => { exited = { code, signal }; });
    const kill = () => {
      if (!closed && !exited) {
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
        resolveStart({ out, kill, ended });
      }
      sent += chunk.length;
      if (!out.write(chunk)) {
        proc.stdout.pause();
        out.once('drain', () => proc.stdout.resume());
      }
    });

    // Whether the stream ended well is known only once ffmpeg has stopped: a stream cut short
    // must break the connection, so the player doesn't take it for the end of the video.
    proc.on('close', (code, signal) => {
      request.raw.off?.('close', kill);
      exited ||= { code, signal };
      const failed = !closed && (exited.code || exited.signal);
      const why = closed ? 'closed by the browser'
        : failed ? `ffmpeg stopped (${errText.trim().split('\n').pop() || exited.signal || `code ${exited.code}`})` : 'sent to the end';
      if (!started) {
        rejectStart(new Error(errText.trim() || `ffmpeg exited with code ${code}`));
        return;
      }
      reportEnd({ mb: sent / 1e6, why, secs: Math.round((now() - t0) / 1000) });
      if (failed) out.destroy(new Error(why));
      else out.end();
    });
  });
}

export function createVideoStream({ resolve, variant = () => '', spawn = nodeSpawn, ffmpegPath = 'ffmpeg', now = () => Date.now(), log = () => {}, localFile = () => null, label = (id) => id, keyframe = findKeyframe }) {
  const urlsFor = createUrlCache({ resolve, variant, now });
  const startFfmpeg = (urls, startSec, request) => runFfmpeg({ spawn, ffmpegPath, now, args: buildFfmpegArgs(urls, startSec), request });

  return {
    async handle(request, reply) {
      const { id } = request.params;
      if (!ID_RE.test(id)) return reply.code(400).send({ error: 'bad video id' });
      const rawStart = Number(request.query?.start ?? 0);
      const startSec = Number.isFinite(rawStart) && rawStart > 0 ? Math.floor(rawStart * 1000) / 1000 : 0;

      let stream;
      let from = startSec;
      const file = localFile(id);
      try {
        if (file) {
          if (startSec > 0) from = await keyframe(file, startSec, ffmpegPath);
          stream = await startFfmpeg([file], seekPoint(from), request);
        } else {
          const urls = await urlsFor(id, false);
          try {
            stream = await startFfmpeg(urls, startSec, request);
          } catch (first) {
            log(`ffmpeg ${label(id)} failed, retrying with a new URL: ${first.message}`);
            const freshUrls = await urlsFor(id, true);
            stream = await startFfmpeg(freshUrls, startSec, request);
          }
        }
      } catch (e) {
        log(`video stream ${label(id)} failed: ${e.message}`);
        return reply.code(502).send({ error: 'could not stream this video' });
      }

      stream.ended.then(({ mb, why, secs }) => log(`video stream ${label(id)} ended after ${mb.toFixed(1)} MB in ${secs}s: ${why}`));
      log(`video stream ${label(id)} started at ${startSec}s${from < startSec ? ` (keyframe at ${from.toFixed(1)}s)` : ''} from ${file ? 'the downloaded file' : 'YouTube'}`);
      reply.code(200);
      reply.header('content-type', 'video/mp4');
      reply.header('cache-control', 'private, no-store');
      // Where the stream really begins, so the player's clock and progress bar are right.
      if (file) reply.header('x-start-sec', String(from));
      return reply.send(stream.out);
    },
  };
}

// A live stream's sound, relayed as it airs: yt-dlp gives the live HLS address and ffmpeg passes
// the AAC on unchanged, as one endless stream a plain <audio> element plays like a radio station.
// The sound-only format, or else the muxed one with the least picture that still has good sound.
export const LIVE_AUDIO_FORMAT = 'bestaudio/best[height<=360]/best';

export function buildLiveAudioArgs(url) {
  return [
    '-hide_banner', '-loglevel', 'error',
    // A few segments back from the live edge, so there is sound at once.
    '-live_start_index', '-3',
    '-i', url,
    '-vn', '-map', '0:a:0',
    '-c:a', 'copy',
    '-f', 'adts',
    'pipe:1',
  ];
}

export function createLiveAudio({ resolve, spawn = nodeSpawn, ffmpegPath = 'ffmpeg', now = () => Date.now(), log = () => {}, label = (id) => id }) {
  const urlsFor = createUrlCache({ resolve, now });
  const start = (urls, request) => runFfmpeg({ spawn, ffmpegPath, now, args: buildLiveAudioArgs(urls[0]), request });

  return {
    async handle(request, reply) {
      const { id } = request.params;
      if (!ID_RE.test(id)) return reply.code(400).send({ error: 'bad video id' });
      let stream;
      try {
        // A live that has ended is an ordinary video now, with no live feed to relay.
        const urls = await urlsFor(id, false);
        if (!/\.m3u8|hls_playlist/.test(urls[0])) {
          log(`live audio ${label(id)}: not live any more`);
          return reply.code(410).send({ error: 'this live stream has ended' });
        }
        try {
          stream = await start(urls, request);
        } catch (first) {
          log(`live audio ${label(id)} failed, retrying with a new URL: ${first.message}`);
          stream = await start(await urlsFor(id, true), request);
        }
      } catch (e) {
        log(`live audio ${label(id)} failed: ${e.message}`);
        return reply.code(502).send({ error: 'could not play this live stream' });
      }
      log(`live audio ${label(id)} started`);
      stream.ended.then(({ mb, why, secs }) => log(`live audio ${label(id)} ended after ${mb.toFixed(1)} MB in ${Math.round(secs / 60)} min: ${why}`));
      reply.code(200);
      reply.header('content-type', 'audio/aac');
      reply.header('cache-control', 'private, no-store');
      return reply.send(stream.out);
    },
  };
}
