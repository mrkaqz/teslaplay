// Serves a downloaded audio file, with byte ranges so the player can seek.
import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs';

// m4a files carry "ftyp" after the first four bytes; anything else from YouTube is WebM.
function typeOf(path) {
  const head = Buffer.alloc(8);
  const fd = openSync(path, 'r');
  try { readSync(fd, head, 0, 8, 0); } finally { closeSync(fd); }
  return head.toString('latin1', 4, 8) === 'ftyp' ? 'audio/mp4' : 'audio/webm';
}

export function sendMedia(request, reply, path) {
  const { size } = statSync(path);
  reply.header('content-type', typeOf(path));
  reply.header('accept-ranges', 'bytes');
  reply.header('cache-control', 'private, no-store');

  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
  if (!m || (!m[1] && !m[2])) {
    reply.header('content-length', size);
    return reply.send(createReadStream(path));
  }
  // "bytes=-500" means the last 500 bytes.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    reply.header('content-range', `bytes */${size}`);
    return reply.code(416).send('');
  }
  reply.code(206);
  reply.header('content-range', `bytes ${start}-${end}/${size}`);
  reply.header('content-length', end - start + 1);
  return reply.send(createReadStream(path, { start, end }));
}
