import { randomBytes } from 'node:crypto';
import { safeEqual, sign } from './crypto.js';

export const COOKIE = 'tp_session';
// A login lasts this long after the last time it was used.
const SESSION_DAYS = 90;
const DAY = 86400_000;

export function createAuth({ store, cfg, settings, now = () => Date.now() }) {
  const cookieOpts = {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  };
  const toCookie = (id) => `${id}.${sign(cfg.appSecret, id)}`;
  const fromCookie = (raw) => {
    if (typeof raw !== 'string') return null;
    const [id, mac] = raw.split('.');
    if (!id || !mac || !safeEqual(mac, sign(cfg.appSecret, id))) return null;
    return id;
  };

  return {
    checkPassword: (pw) => settings.checkPassword(pw),
    login(request, reply) {
      const id = randomBytes(24).toString('base64url');
      store.sessionAdd(id, now() + SESSION_DAYS * 86400_000);
      reply.setCookie(COOKIE, toCookie(id), { ...cookieOpts, secure: cfg.cookieSecure ?? request.protocol === 'https' });
    },
    // Moves the end of a login in use to 90 days from now, at most once a day.
    renew(request, reply) {
      const id = fromCookie(request.cookies[COOKIE]);
      if (!id) return;
      const exp = store.sessionExp(id);
      if (exp <= now() || exp > now() + (SESSION_DAYS - 1) * DAY) return;
      store.sessionTouch(id, now() + SESSION_DAYS * DAY);
      reply.setCookie(COOKIE, toCookie(id), { ...cookieOpts, secure: cfg.cookieSecure ?? request.protocol === 'https' });
    },
    logout(request, reply) {
      const id = fromCookie(request.cookies[COOKIE]);
      if (id) store.sessionDelete(id);
      reply.clearCookie(COOKIE, { path: '/' });
    },
    isAuthed(request) {
      const id = fromCookie(request.cookies[COOKIE]);
      return !!id && store.sessionValid(id);
    },
  };
}
