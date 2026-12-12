// Downloads a whole video, or just its audio, into the data folder before it is played, so playback
// never depends on YouTube while watching. Old files are removed to stay under a size limit.
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

const PROGRESS = 'download:TP|%(info.vcodec)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s';
const MAX_RUNNING = 2;

export function createDownloads({
  dir, format, audioFormat = 'bestaudio', ytDlpPath = 'yt-dlp', maxBytes = 5 * 1024 ** 3, spawn = nodeSpawn, log = () => {}, now = () => Date.now(),
}) {
  const jobs = new Map(); // key -> { state, stage, percent, bytes, error, proc }
  let prepared = false;

  const keyFor = (id, kind) => (kind === 'audio' ? `${id}.audio` : id);
  const fileFor = (id, kind) => join(dir, kind === 'audio' ? `${id}.audio` : `${id}.media`);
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
    const files = readdirSync(dir).filter((n) => n.endsWith('.media') || n.endsWith('.audio'))
      .map((n) => ({ path: join(dir, n), ...statSync(join(dir, n)) }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    // The newest file is always kept, even if it is bigger than the limit by itself.
    files.forEach((f, i) => {
      total += f.size;
      if (i > 0 && total > maxBytes) rmSync(f.path, { force: true });
    });
  }

  const view = (job) => ({ state: job.state, stage: job.stage, percent: job.percent, bytes: job.bytes, error: job.error });

  function status(id, kind = 'video') {
    if (file(id, kind)) return { state: 'ready', percent: 100 };
    const job = jobs.get(keyFor(id, kind));
    return job ? view(job) : { state: 'none' };
  }

  function start(id, kind = 'video') {
    if (file(id, kind)) return { state: 'ready', percent: 100 };
    const key = keyFor(id, kind);
    const old = jobs.get(key);
    if (old && old.state !== 'error') return view(old);

    prepare();
    // Someone who keeps picking other videos shouldn't pile up downloads.
    const running = [...jobs].filter(([, j]) => j.state !== 'error');
    for (const [otherKey, j] of running.slice(0, Math.max(0, running.length - MAX_RUNNING + 1))) cancel(otherKey, j);

    const part = partFor(key);
    rmSync(part, { recursive: true, force: true });
    mkdirSync(part, { recursive: true });
    const job = { state: 'downloading', stage: kind, percent: 0, bytes: 0, error: null, proc: null };
    jobs.set(key, job);
    const startedAt = now();
    log(`download ${key} started`);

    const proc = spawn(ytDlpPath, [
      '-f', kind === 'audio' ? audioFormat : format, '--merge-output-format', 'mkv', '--no-playlist', '--no-mtime', '--js-runtimes', 'node',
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
        } else if (line.startsWith('[Merger]')) {
          job.state = 'merging';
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
      log(`download ${key} failed: ${message}`);
    };
    proc.on('error', (err) => fail(err.message));
    proc.on('close', (code) => {
      if (jobs.get(key) !== job || job.state === 'error') return; // cancelled or already failed
      if (code !== 0) return fail(lastError || `yt-dlp exited with code ${code}`);
      try {
        const files = readdirSync(part).map((n) => ({ name: n, path: join(part, n), size: statSync(join(part, n)).size }));
        log(`download ${key} files: ${files.map((f) => `${f.name} ${(f.size / 1e6).toFixed(1)}MB`).join(', ')}`);
        // Separate video and audio files left behind mean they were never merged:
        // keeping only the biggest would play without sound.
        if (files.length > 1) return fail('video and audio were not merged');
        const [biggest] = files;
        if (!biggest?.size) return fail('yt-dlp produced no file');
        renameSync(biggest.path, fileFor(id, kind));
        file(id, kind);
        rmSync(part, { recursive: true, force: true });
        jobs.delete(key);
        log(`download ${key} finished: ${(biggest.size / 1e6).toFixed(1)} MB in ${((now() - startedAt) / 1000).toFixed(0)}s`);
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
    log(`download ${key} cancelled`);
  }

  const stop = () => { for (const [key, job] of jobs) if (job.state !== 'error') cancel(key, job); };

  return { file, status, start, stop };
}
