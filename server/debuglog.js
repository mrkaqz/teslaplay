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

export function createDebugLog({ max = 600, now = () => Date.now(), echo } = {}) {
  const lines = [];
  return {
    add(message) {
      const line = `${new Date(now()).toISOString()} ${redact(message).replace(/[\r\n]+/g, ' ').slice(0, 600)}`;
      echo?.(line);
      lines.push(line);
      if (lines.length > max) lines.shift();
    },
    text: () => lines.join('\n'),
  };
}
