// Downloads a whole video, or just its audio, into the data folder before it is played, so playback
// never depends on YouTube while watching. Old files are removed to stay under a size limit.
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

const PROGRESS = 'download:TP|%(info.vcodec)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s';
const MAX_RUNNING = 2;
const mb = (bytes) => (bytes / 1e6).toFixed(1);
// A failed download is tried 3 times in all, waiting this long before the 2nd and 3rd.
const RETRY_DELAYS = [2000, 5000];
// YouTube refuses a link now and then (403) or a connection drops: a new try usually works.
// These, on the other hand, will fail every time.
const PERMANENT = /Video unavailable|Private video|Sign in to confirm|members[- ]only|This live event|not merged|produced no file|ENOENT/i;
export const isTemporary = (message) => !PERMANENT.test(message || '');

// format(height) gives yt-dlp's format for a picture height; quality() is the height chosen now.
// A 720p file keeps the name it had before there was a choice; others carry their height.
export function createDownloads({
  dir, format, quality = () => 720, audioFormat = 'bestaudio', ytDlpPath = 'yt-dlp', maxBytes = 5 * 1024 ** 3, spawn = nodeSpawn, log = () => {}, now = () => Date.now(),
  label = (id) => id, ffmpegPath = 'ffmpeg', spawnFfmpeg = nodeSpawn, wait = (ms, fn) => setTimeout(fn, ms).unref(),
}) {
  const jobs = new Map(); // key -> { state, stage, percent, bytes, error, proc }
  let prepared = false;

  const suffix = (kind) => {
    if (kind === 'audio') return 'audio';
    const height = quality();
    return height === 720 ? 'media' : `${height}p.media`;
  };
  const keyFor = (id, kind) => `${id}.${suffix(kind)}`;
  const fileFor = (id, kind) => join(dir, `${id}.${suffix(kind)}`);
  const formatFor = (kind) => (kind === 'audio' ? audioFormat : typeof format === 'function' ? format(quality()) : format);
  const partFor = (key) => join(dir, `.part-${key}`);
  // A downloaded video of this id at any quality, the one chosen now first.
  const videoFileOf = (id) => {
    const chosen = fileFor(id, 'video');
    if (existsSync(chosen)) return chosen;
    if (!existsSync(dir)) return null;
    const name = readdirSync(dir).find((n) => n.startsWith(`${id}.`) && /^[\w-]{11}\.(\d+p\.)?media$/.test(n));
    return name ? join(dir, name) : null;
  };

  // Returns the finished file for a video (kind 'video' or 'audio'), or null.
  function file(id, kind = 'video') {
    const path = fileFor(id, kind);
    if (!existsSync(path)) return null;
    const t = new Date(now());
    try { utimesSync(path, t, t); } catch { /* only affects which file is removed first */ }
    return path;
  }

  function prepare() {
    mkdirSync(dir, { recursive: true });
    if (prepared) return;
    prepared = true;
    // Leftovers of downloads cut short by a restart.
    for (const name of readdirSync(dir)) if (name.startsWith('.part-')) rmSync(join(dir, name), { recursive: true, force: true });
  }

  function prune() {
    // Not the .part- folders of downloads still running: their names end the same way.
    const files = readdirSync(dir).filter((n) => !n.startsWith('.part-') && (n.endsWith('.media') || n.endsWith('.audio')))
      .map((n) => ({ path: join(dir, n), ...statSync(join(dir, n)) }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    // The newest file is always kept, even if it is bigger than the limit by itself.
    files.forEach((f, i) => {
      total += f.size;
      if (i > 0 && total > maxBytes) {
        rmSync(f.path, { force: true });
        const [, id, ext] = /([^\\/.]+)(?:\.\d+p)?\.(media|audio)$/.exec(f.path);
        log(`cache full: removed ${ext === 'audio' ? 'audio' : 'video'} of ${label(id)} (${mb(f.size)} MB)`);
      }
    });
  }

  // A line every 10%, or every 10 seconds when YouTube doesn't say how big the file is; but not
  // more than one every 3 seconds, as a fast connection gets through 10% in a blink. 100% always.
  function progress(job, total) {
    if (job.stage !== job.logStage) Object.assign(job, { logStage: job.stage, logPercent: 0, logAt: now(), stageAt: now() });
    const finished = total && job.percent >= 100 && job.logPercent < 100;
    const due = total ? job.percent >= job.logPercent + 10 && now() - job.logAt >= 3000 : now() - job.logAt >= 10_000;
    if (!due && !finished) return;
    job.logPercent = job.percent - (job.percent % 10);
    job.logAt = now();
    const seconds = (now() - job.stageAt) / 1000;
    const speed = seconds >= 1 ? `, ${mb(job.bytes / seconds)} MB/s` : '';
    const what = job.stage === 'audio' && job.kind !== 'audio' ? `${job.kind} (sound)` : job.kind;
    log(`downloading ${what} of ${label(job.id)}: ${total ? `${job.percent}% (${mb(job.bytes)} of ${mb(total)} MB` : `${mb(job.bytes)} MB (size unknown`}${speed})`);
  }

  const view = (job) => ({ state: job.state, stage: job.stage, percent: job.percent, bytes: job.bytes, error: job.error, attempt: job.attempt });

  function status(id, kind = 'video') {
    if (file(id, kind)) return { state: 'ready', percent: 100 };
    const job = jobs.get(keyFor(id, kind));
    return job ? view(job) : { state: 'none' };
  }

  function start(id, kind = 'video') {
    const saved = file(id, kind);
    if (saved) {
      log(`${kind} of ${label(id)} is already downloaded (${mb(statSync(saved).size)} MB)`);
      return { state: 'ready', percent: 100 };
    }
    const key = keyFor(id, kind);
    const old = jobs.get(key);
    if (old && old.state !== 'error') return view(old);

    prepare();
    // Someone who keeps picking other videos shouldn't pile up downloads.
    const running = [...jobs].filter(([, j]) => j.state !== 'error');
    for (const [otherKey, j] of running.slice(0, Math.max(0, running.length - MAX_RUNNING + 1))) cancel(otherKey, j);

    const part = partFor(key);
    const finalPath = fileFor(id, kind); // the quality may change in Settings while this runs
    const fileKind = kind === 'video' && quality() !== 720 ? `${quality()}p video` : kind;
    const job = { id, kind: fileKind, state: 'downloading', stage: kind, percent: 0, bytes: 0, error: null, proc: null, attempt: 1 };
    jobs.set(key, job);
    const startedAt = now();
    const current = () => jobs.get(key) === job;
    const clearPart = () => { rmSync(part, { recursive: true, force: true }); mkdirSync(part, { recursive: true }); };

    const fail = (message) => {
      if (!current()) return;
      job.state = 'error';
      job.error = message;
      rmSync(part, { recursive: true, force: true });
      log(`download failed: ${fileKind} of ${label(id)}: ${message}`);
    };

    const finish = (path, how = 'download finished') => {
      renameSync(path, finalPath);
      utimesSync(finalPath, new Date(now()), new Date(now()));
      rmSync(part, { recursive: true, force: true });
      jobs.delete(key);
      log(`${how}: ${fileKind} of ${label(id)}, ${mb(statSync(finalPath).size)} MB in ${((now() - startedAt) / 1000).toFixed(0)}s`);
      prune();
    };

    // Copies the sound into a plain MP4 with its index at the front, so a browser can jump
    // straight to any time in it. YouTube's own audio files are built for streaming in pieces,
    // which some browsers can't seek in. done(err) is called when it ends.
    const remuxAudio = (input, output, callback) => {
      job.state = 'preparing';
      let called = false;
      const done = (err) => { if (!called) { called = true; callback(err); } };
      const proc = spawnFfmpeg(ffmpegPath, [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
        '-map', '0:a:0', '-vn', '-c:a', 'copy', '-f', 'mp4', '-movflags', '+faststart', output,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      job.proc = proc;
      let errText = '';
      proc.stderr?.on('data', (d) => { if (errText.length < 500) errText += String(d); });
      proc.on('error', (err) => done(err));
      proc.on('close', (code) => {
        if (!current()) return;
        if (code === 0 && existsSync(output) && statSync(output).size > 0) return done(null);
        done(new Error(errText.trim().split('\n').pop() || `ffmpeg exited with code ${code}`));
      });
    };

    // Downloads from YouTube with yt-dlp; tries again after a temporary failure.
    const runYtDlp = () => {
      clearPart();
      const proc = spawn(ytDlpPath, [
        '-f', formatFor(kind), '--merge-output-format', 'mkv', '--no-playlist', '--no-mtime', '--js-runtimes', 'node',
        '--newline', '--progress-template', PROGRESS, '-o', join(part, 'video.%(ext)s'),
        `https://www.youtube.com/watch?v=${id}`,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      job.proc = proc;

      let rest = '';
      let lastError = '';
      const read = (chunk) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          if (line.startsWith('TP|')) {
            const [, vcodec, done, total, estimate] = line.trim().split('|');
            const size = Number(total) || Number(estimate) || 0;
            job.state = 'downloading';
            job.stage = vcodec === 'none' ? 'audio' : 'video';
            job.bytes = Number(done) || 0;
            job.percent = size ? Math.min(100, Math.floor((job.bytes / size) * 100)) : 0;
            progress(job, size);
          } else if (line.startsWith('[Merger]')) {
            job.state = 'merging';
            log(`merging picture and sound of ${label(id)}`);
          }
        }
      };
      proc.stdout.on('data', (d) => read(String(d)));
      proc.stderr.on('data', (d) => {
        for (const line of String(d).split('\n')) {
          if (/^(WARNING|ERROR)/.test(line)) {
            lastError = line.trim();
            log(`yt-dlp ${id} ${lastError}`);
          }
        }
      });

      const failOrRetry = (message) => {
        if (!current()) return;
        if (job.attempt >= RETRY_DELAYS.length + 1 || !isTemporary(message)) return fail(message);
        const delay = RETRY_DELAYS[job.attempt - 1];
        job.attempt += 1;
        Object.assign(job, { state: 'downloading', stage: kind, percent: 0, bytes: 0, logStage: null });
        log(`download of ${fileKind} of ${label(id)} failed (${message}), trying again (${job.attempt} of ${RETRY_DELAYS.length + 1}) in ${delay / 1000}s`);
        wait(delay, () => { if (current()) runYtDlp(); });
      };
      proc.on('error', (err) => fail(err.message));
      proc.on('close', (code) => {
        if (!current() || job.state === 'error') return; // cancelled or already failed
        if (code !== 0) return failOrRetry(lastError || `yt-dlp exited with code ${code}`);
        try {
          const files = readdirSync(part).map((n) => ({ name: n, path: join(part, n), size: statSync(join(part, n)).size }));
          if (files.length > 1) log(`download of ${label(id)} left: ${files.map((f) => `${f.name} ${mb(f.size)}MB`).join(', ')}`);
          // Separate video and audio files left behind mean they were never merged:
          // keeping only the biggest would play without sound.
          if (files.length > 1) return fail('video and audio were not merged');
          const [biggest] = files;
          if (!biggest?.size) return fail('yt-dlp produced no file');
          if (kind !== 'audio') return finish(biggest.path);
          const plain = join(part, 'plain.m4a');
          remuxAudio(biggest.path, plain, (err) => {
            if (!current()) return;
            try {
              if (!err) return finish(plain);
              // The file as YouTube sent it still plays in most browsers.
              log(`could not rewrite the audio of ${label(id)} (${err.message}), keeping it as downloaded`);
              finish(biggest.path);
            } catch (e) { fail(e.message); }
          });
        } catch (e) {
          fail(e.message);
        }
      });
    };

    // The sound of a video that is already downloaded: no need to ask YouTube again.
    const fromVideo = kind === 'audio' && videoFileOf(id);
    if (fromVideo) {
      log(`audio of ${label(id)}: taken from the downloaded video`);
      clearPart();
      const out = join(part, 'plain.m4a');
      remuxAudio(fromVideo, out, (err) => {
        if (!current()) return;
        if (!err) {
          try { return finish(out, 'audio ready'); } catch (e) { return fail(e.message); }
        }
        log(`could not take the audio from the downloaded video (${err.message}), downloading it instead`);
        job.state = 'downloading';
        runYtDlp();
      });
    } else {
      log(`download started: ${fileKind} of ${label(id)}`);
      runYtDlp();
    }
    return view(job);
  }

  function cancel(key, job) {
    jobs.delete(key);
    try { job.proc?.kill('SIGKILL'); } catch { /* already gone */ }
    rmSync(partFor(key), { recursive: true, force: true });
    log(`download cancelled: ${job.kind} of ${label(job.id)}`);
  }

  const stop = () => { for (const [key, job] of jobs) if (job.state !== 'error') cancel(key, job); };

  return { file, status, start, stop };
}
