// Downloads a whole video into the data folder before it is played, so playback
// never depends on YouTube while watching. Old files are removed to stay under a size limit.
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

const PROGRESS = 'download:TP|%(info.vcodec)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s';
const MAX_RUNNING = 2;

export function createDownloads({
  dir, format, ytDlpPath = 'yt-dlp', maxBytes = 5 * 1024 ** 3, spawn = nodeSpawn, log = () => {}, now = () => Date.now(),
}) {
  const jobs = new Map(); // id -> { state, stage, percent, bytes, error, proc }
  let prepared = false;

  const fileFor = (id) => join(dir, `${id}.media`);
  const partFor = (id) => join(dir, `.part-${id}`);

  // Returns the finished file for a video, or null.
  function file(id) {
    const path = fileFor(id);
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
    const files = readdirSync(dir).filter((n) => n.endsWith('.media'))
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

  function status(id) {
    if (file(id)) return { state: 'ready', percent: 100 };
    const job = jobs.get(id);
    return job ? view(job) : { state: 'none' };
  }

  function start(id) {
    if (file(id)) return { state: 'ready', percent: 100 };
    const old = jobs.get(id);
    if (old && old.state !== 'error') return view(old);

    prepare();
    // Someone who keeps picking other videos shouldn't pile up downloads.
    const running = [...jobs].filter(([, j]) => j.state !== 'error');
    for (const [otherId, j] of running.slice(0, Math.max(0, running.length - MAX_RUNNING + 1))) cancel(otherId, j);

    const part = partFor(id);
    rmSync(part, { recursive: true, force: true });
    mkdirSync(part, { recursive: true });
    const job = { state: 'downloading', stage: 'video', percent: 0, bytes: 0, error: null, proc: null };
    jobs.set(id, job);
    const startedAt = now();
    log(`download ${id} started`);

    const proc = spawn(ytDlpPath, [
      '-f', format, '--merge-output-format', 'mkv', '--no-playlist', '--no-mtime', '--js-runtimes', 'node',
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
      if (jobs.get(id) !== job) return;
      job.state = 'error';
      job.error = message;
      rmSync(part, { recursive: true, force: true });
      log(`download ${id} failed: ${message}`);
    };
    proc.on('error', (err) => fail(err.message));
    proc.on('close', (code) => {
      if (jobs.get(id) !== job || job.state === 'error') return; // cancelled or already failed
      if (code !== 0) return fail(lastError || `yt-dlp exited with code ${code}`);
      try {
        const files = readdirSync(part).map((n) => ({ name: n, path: join(part, n), size: statSync(join(part, n)).size }));
        log(`download ${id} files: ${files.map((f) => `${f.name} ${(f.size / 1e6).toFixed(1)}MB`).join(', ')}`);
        // Separate video and audio files left behind mean they were never merged:
        // keeping only the biggest would play without sound.
        if (files.length > 1) return fail('video and audio were not merged');
        const [biggest] = files;
        if (!biggest?.size) return fail('yt-dlp produced no file');
        renameSync(biggest.path, fileFor(id));
        file(id);
        rmSync(part, { recursive: true, force: true });
        jobs.delete(id);
        log(`download ${id} finished: ${(biggest.size / 1e6).toFixed(1)} MB in ${((now() - startedAt) / 1000).toFixed(0)}s`);
        prune();
      } catch (e) {
        fail(e.message);
      }
    });
    return view(job);
  }

  function cancel(id, job) {
    jobs.delete(id);
    try { job.proc?.kill('SIGKILL'); } catch { /* already gone */ }
    rmSync(partFor(id), { recursive: true, force: true });
    log(`download ${id} cancelled`);
  }

  const stop = () => { for (const [id, job] of jobs) if (job.state !== 'error') cancel(id, job); };

  return { file, status, start, stop };
}
