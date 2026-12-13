// Slows down PIN guessing, per address: two wrong PINs are free, the 3rd locks for 5 minutes,
// each further one doubles the wait, and more than 10 in a row bans the address for a week.
// A right PIN clears the count. Kept in the store, so a restart doesn't clear it.
const MIN = 60_000;
export const FREE_TRIES = 2;
export const FIRST_WAIT_MIN = 5;
export const BAN_AFTER = 10;
export const BAN_MS = 7 * 24 * 60 * MIN;
const PREFIX = 'lock:';

// The address the request came from. Through the Cloudflare tunnel every request comes from the
// tunnel itself; Cloudflare sets CF-Connecting-IP to the real one, and a client can't change it
// through Cloudflare. X-Forwarded-For is never used: any client can write it.
export function clientIp(req) {
  const cf = req.headers?.['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim() && cf.length < 64) return cf.trim();
  return req.raw?.socket?.remoteAddress || req.socket?.remoteAddress || req.ip || 'unknown';
}

// How long the given number of wrong PINs in a row locks for, in ms (0: not locked).
export function waitFor(fails) {
  if (fails > BAN_AFTER) return BAN_MS;
  if (fails <= FREE_TRIES) return 0;
  return FIRST_WAIT_MIN * 2 ** (fails - FREE_TRIES - 1) * MIN;
}

export function createLockout({ store, now = () => Date.now() }) {
  const get = (ip) => store.cacheGet(PREFIX + ip) || { fails: 0, until: 0 };
  return {
    // { ok: true } or { ok: false, retryAfter (seconds), banned }
    check(ip) {
      const s = get(ip);
      const left = s.until - now();
      if (left <= 0) return { ok: true, fails: s.fails };
      return { ok: false, retryAfter: Math.ceil(left / 1000), banned: s.fails > BAN_AFTER, fails: s.fails };
    },
    // Counts a wrong PIN; tells what it led to.
    fail(ip) {
      const fails = get(ip).fails + 1;
      const wait = waitFor(fails);
      store.cacheSet(PREFIX + ip, { fails, until: now() + wait }, wait + BAN_MS);
      return {
        fails, banned: fails > BAN_AFTER, retryAfter: Math.ceil(wait / 1000), triesLeft: Math.max(0, FREE_TRIES + 1 - fails),
      };
    },
    pass(ip) { store.cacheSet(PREFIX + ip, { fails: 0, until: 0 }, 1); },
    clearAll() { store.cacheDeletePrefix(PREFIX); },
  };
}
