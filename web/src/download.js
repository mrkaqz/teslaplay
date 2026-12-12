// Asks the server to download a video and waits until the file is there.
export async function waitForDownload(api, id, { onProgress, isCancelled, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let job = await api(`download/${id}`, { method: 'POST' });
  let misses = 0;
  while (!isCancelled()) {
    onProgress?.(job);
    if (job.state === 'ready') return true;
    if (job.state === 'error') throw new Error(`ดาวน์โหลดไม่สำเร็จ: ${job.error}`);
    await sleep(1000);
    if (isCancelled()) break;
    try {
      job = await api(`download/${id}`);
      // The server restarted, or dropped this download for newer ones.
      if (job.state === 'none') job = await api(`download/${id}`, { method: 'POST' });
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
  if (job?.state !== 'downloading' || !job.bytes) return 'กำลังเตรียมดาวน์โหลด…';
  const what = job.stage === 'audio' ? 'เสียง' : 'วิดีโอ';
  return `กำลังดาวน์โหลด${what} ${job.percent}% (${(job.bytes / 1e6).toFixed(1)} MB)`;
}
