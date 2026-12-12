// Asks the server to download a video (or its audio) and waits until the file is there.
export async function waitForDownload(api, id, { kind = 'video', onProgress, isCancelled, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const path = kind === 'audio' ? `download/${id}?kind=audio` : `download/${id}`;
  let job = await api(path, { method: 'POST' });
  let misses = 0;
  while (!isCancelled()) {
    onProgress?.(job);
    if (job.state === 'ready') return true;
    if (job.state === 'error') throw new Error(`ดาวน์โหลดไม่สำเร็จ: ${job.error}`);
    await sleep(1000);
    if (isCancelled()) break;
    try {
      job = await api(path);
      // The server restarted, or dropped this download for newer ones.
      if (job.state === 'none') job = await api(path, { method: 'POST' });
      misses = 0;
    } catch (e) {
      // A patchy mobile connection shouldn't end the wait.
      if (++misses >= 30 || e.status === 401) throw e;
    }
  }
  return false;
}

export function downloadLabel(job) {
  if (job?.state === 'merging') return 'กำลังรวมภาพกับเสียง…';
  if (job?.state === 'preparing') return 'กำลังเตรียมเสียง…';
  // After a failed try the server tries again by itself.
  const retry = job?.attempt > 1 ? ` (ลองใหม่ครั้งที่ ${job.attempt})` : '';
  if (job?.state !== 'downloading' || !job.bytes) return `กำลังเตรียมดาวน์โหลด…${retry}`;
  const what = job.stage === 'audio' ? 'เสียง' : 'วิดีโอ';
  return `กำลังดาวน์โหลด${what} ${job.percent}% (${(job.bytes / 1e6).toFixed(1)} MB)${retry}`;
}

// Loads a whole file into the browser, so a weak signal can't interrupt it later.
// Returns null for a file too big to keep in memory.
export async function fetchWhole(url, { onProgress, signal, maxBytes = 200e6 }) {
  const res = await fetch(url, { credentials: 'same-origin', signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (total > maxBytes) { res.body?.cancel(); return null; }
  const chunks = [];
  let done = 0;
  const reader = res.body.getReader();
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    chunks.push(part.value);
    done += part.value.byteLength;
    if (total) onProgress?.(Math.floor((done / total) * 100));
  }
  // A dropped connection must not pass for a shorter track.
  if (total && done < total) throw new Error('incomplete download');
  return new Blob(chunks, { type: res.headers.get('content-type') || 'audio/mp4' });
}
