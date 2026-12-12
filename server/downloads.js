// Downloads a whole video, or just its audio, into the data folder before it is played, so playback
// never depends on YouTube while watching. Old files are removed to stay under a size limit.
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

const PROGRESS = 'download:TP|%(info.vcodec)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s';
const MAX_RUNNING = 2;
const mb = (bytes) => (bytes / 1e6).toFixed(1);

// format(height) gives yt-dlp's format for a picture height; quality() is the height chosen now.
// A 720p file keeps the name it had before there was a choice; others carry their height.
export function createDownloads({
  dir, format, quality = () => 720, audioFormat = 'bestaudio', ytDlpPath = 'yt-dlp', maxBytes = 5 * 1024 ** 3, spawn = nodeSpawn, log = () => {}, now = () => Date.now(),
  label = (id) => id,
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

  // A line every 10%, or every 10 seconds when YouTube doesn't say how big the file is.
  function progress(job, total) {
    if (job.stage !== job.logStage) Object.assign(job, { logStage: job.stage, logPercent: 0, logAt: now(), stageAt: now() });
    const due = total ? job.percent >= job.logPercent + 10 : now() - job.logAt >= 10_000;
    if (!due) return;
    job.logPercent = job.percent - (job.percent % 10);
    job.logAt = now();
    const seconds = (now() - job.stageAt) / 1000;
    const speed = seconds >= 1 ? `, ${mb(job.bytes / seconds)} MB/s` : '';
    log(`downloading ${job.stage} of ${label(job.id)}: ${total ? `${job.percent}% (${mb(job.bytes)} of ${mb(total)} MB` : `${mb(job.bytes)} MB (size unknown`}${speed})`);
  }

  const view = (job) => ({ state: job.state, stage: job.stage, percent: job.percent, bytes: job.bytes, error: job.error });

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
    rmSync(part, { recursive: true, force: true });
    mkdirSync(part, { recursive: true });
    const fileKind = kind === 'video' && quality() !== 720 ? `${quality()}p video` : kind;
    const job = { id, kind: fileKind, state: 'downloading', stage: kind, percent: 0, bytes: 0, error: null, proc: null };
    jobs.set(key, job);
    const startedAt = now();
    log(`download started: ${fileKind} of ${label(id)}`);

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

    const fail = (message) => {
      if (jobs.get(key) !== job) return;
      job.state = 'error';
      job.error = message;
      rmSync(part, { recursive: true, force: true });
      log(`download failed: ${fileKind} of ${label(id)}: ${message}`);
    };
    proc.on('error', (err) => fail(err.message));
    proc.on('close', (code) => {
      if (jobs.get(key) !== job || job.state === 'error') return; // cancelled or already failed
      if (code !== 0) return fail(lastError || `yt-dlp exited with code ${code}`);
      try {
        const files = readdirSync(part).map((n) => ({ name: n, path: join(part, n), size: statSync(join(part, n)).size }));
        if (files.length > 1) log(`download of ${label(id)} left: ${files.map((f) => `${f.name} ${mb(f.size)}MB`).join(', ')}`);
        // Separate video and audio files left behind mean they were never merged:
        // keeping only the biggest would play without sound.
        if (files.length > 1) return fail('video and audio were not merged');
        const [biggest] = files;
        if (!biggest?.size) return fail('yt-dlp produced no file');
        renameSync(biggest.path, finalPath);
        utimesSync(finalPath, new Date(now()), new Date(now()));
        rmSync(part, { recursive: true, force: true });
        jobs.delete(key);
        log(`download finished: ${fileKind} of ${label(id)}, ${mb(biggest.size)} MB in ${((now() - startedAt) / 1000).toFixed(0)}s`);
        prune();
      } catch (e) {
        fail(e.message);
      }
    });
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
