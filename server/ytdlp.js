// Asks yt-dlp for stream URLs, and waits until YouTube will actually serve them.
import { execFile } from 'node:child_process';

const MAX_WAIT_SEC = 30;

export function createYtDlpResolver({
  ytDlpPath, format, extraArgs = ['--js-runtimes', 'node'], log = () => {},
  exec = execFile, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const run = (id) => new Promise((resolve, reject) => {
    exec(ytDlpPath, [
      '-f', format, '-J', '--no-playlist', ...extraArgs,
      `https://www.youtube.com/watch?v=${id}`,
    ], { timeout: 45_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      for (const line of String(stderr || '').split('\n')) {
        if (/^(WARNING|ERROR)/.test(line)) log(`yt-dlp ${id} ${line.trim()}`);
      }
      if (err) return reject(new Error(`yt-dlp failed: ${(stderr || err.message).trim().split('\n').pop()}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('yt-dlp returned invalid JSON')); }
    });
  });

  return async (id) => {
    const info = await run(id);
    const formats = info.requested_formats || [info];
    const urls = formats.map((f) => f.url);
    if (!urls.length || urls.length > 2 || urls.some((u) => !/^https:\/\//.test(u || ''))) {
      throw new Error('yt-dlp returned invalid URLs');
    }
    // YouTube answers 403 until "available_at" (it counts the time an ad would have played).
    // yt-dlp's own downloader waits for it, so whoever takes over the URL has to as well.
    const availableAt = Math.max(0, ...formats.map((f) => Number(f.available_at) || 0));
    const waitSec = availableAt ? Math.min(MAX_WAIT_SEC, Math.max(0, availableAt + 1 - now() / 1000)) : 0;
    const client = new URL(urls[0]).searchParams.get('c') || '?';
    log(`resolved ${id}: formats ${formats.map((f) => f.format_id).join('+')}, client ${client}, waiting ${waitSec.toFixed(1)}s`);
    if (waitSec > 0) await sleep(waitSec * 1000);
    return urls;
  };
}
