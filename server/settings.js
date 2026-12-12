// Settings entered in the web pages, stored encrypted. Environment variables win over them.
import { hashPassword, safeEqual, verifyPassword } from './crypto.js';

const KEY = 'settings';
export const MIN_PASSWORD = 8;

export function createSettings({ cfg, store }) {
  // Taken before any stored value is copied into cfg, so this is what the environment set.
  const locked = {
    password: !!cfg.appPassword,
    googleClientId: !!cfg.googleClientId,
    googleClientSecret: !!cfg.googleClientSecret,
    audioEnabled: !!cfg.fromEnv?.audio,
    videoStreamEnabled: !!cfg.fromEnv?.video,
  };
  const FIELDS = ['googleClientId', 'googleClientSecret', 'audioEnabled', 'videoStreamEnabled'];
  const read = () => store.getSecret(KEY) || {};
  const apply = () => {
    const saved = read();
    for (const f of FIELDS) if (!locked[f] && saved[f] !== undefined) cfg[f] = saved[f];
  };
  apply();

  return {
    locked,
    setupRequired: () => !locked.password && !read().passwordHash,
    checkPassword(pw) {
      if (typeof pw !== 'string') return false;
      if (locked.password) return safeEqual(pw, cfg.appPassword);
      return verifyPassword(pw, read().passwordHash);
    },
    // Saves the given fields; ones set by the environment are ignored.
    save({ password, ...patch }) {
      const next = read();
      if (password && !locked.password) next.passwordHash = hashPassword(password);
      for (const f of FIELDS) if (!locked[f] && patch[f] !== undefined) next[f] = patch[f];
      store.setSecret(KEY, next);
      apply();
    },
    // What the browser may see: the Google secret itself never leaves the server.
    view: () => ({
      locked,
      googleClientId: cfg.googleClientId,
      googleClientSecretSet: !!cfg.googleClientSecret,
      audioEnabled: cfg.audioEnabled !== false,
      videoStreamEnabled: cfg.videoStreamEnabled !== false,
    }),
  };
}
