// Errors seen in this browser, added to the debug log copied from the Settings page.
const lines = [];

export function note(message) {
  lines.push(`${new Date().toISOString()} ${String(message).slice(0, 300)}`);
  if (lines.length > 50) lines.shift();
}

window.addEventListener('error', (e) => note(`window error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => note(`unhandled rejection: ${e.reason?.message || e.reason}`));

export const clientLog = () => [
  navigator.userAgent,
  `WebCodecs video ${'VideoDecoder' in window ? 'yes' : 'no'}, audio ${'AudioDecoder' in window ? 'yes' : 'no'}, secure context ${window.isSecureContext ? 'yes' : 'no'}`,
  ...lines,
].join('\n');
