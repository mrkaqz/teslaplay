// What happens in this browser. Kept for the debug log on the Settings page, and sent to the
// server so it also shows in the container log.
import { bangkokTime } from './format.js';

const lines = [];

// Plain fetch: a failed report must never disturb the app.
const send = (path, body) => {
  fetch(`/api/${path}`, {
    method: 'POST', credentials: 'same-origin', keepalive: true,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => {});
};
export const reportPlayback = (report) => send('playback', report);

export function note(message) {
  lines.push(`${bangkokTime()} ${String(message).slice(0, 300)}`);
  if (lines.length > 50) lines.shift();
  send('client-log', { message: String(message).slice(0, 300) });
}

window.addEventListener('error', (e) => note(`window error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => note(`unhandled rejection: ${e.reason?.message || e.reason}`));

export const clientLog = () => [
  navigator.userAgent,
  `WebCodecs video ${'VideoDecoder' in window ? 'yes' : 'no'}, audio ${'AudioDecoder' in window ? 'yes' : 'no'}, secure context ${window.isSecureContext ? 'yes' : 'no'}`,
  ...lines,
].join('\n');
