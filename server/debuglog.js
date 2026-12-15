// Recent events: printed to the container log, and kept in memory so they can be copied from the
// Settings page.
// Stream URLs and IP addresses are stripped before anything is stored.
export function redact(text) {
  return String(text)
    .replace(/(https?:\/\/[^/\s"'?]+)[^\s"']*/g, '$1/…')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    // IPv6: has "::" or at least five groups (so clock times are left alone).
    .replace(/[0-9a-f]*(?::[0-9a-f]*){2,}/gi, (m) => (m.includes('::') || m.split(':').length >= 5 ? '<ip>' : m));
}

// Bangkok time, whatever timezone this runs in: 2026-12-15 20:26:31.123 +07. Thailand has no
// daylight saving, so it is always 7 hours ahead of UTC.
export const bangkokTime = (ms = Date.now()) => `${new Date(ms + 7 * 3600_000).toISOString().slice(0, -1).replace('T', ' ')} +07`;

export function createDebugLog({ max = 600, now = () => Date.now(), echo } = {}) {
  const lines = [];
  return {
    add(message) {
      const line = `${bangkokTime(now())} ${redact(message).replace(/[\r\n]+/g, ' ').slice(0, 600)}`;
      echo?.(line);
      lines.push(line);
      if (lines.length > max) lines.shift();
    },
    text: () => lines.join('\n'),
  };
}
