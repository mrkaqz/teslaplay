// Settings entered in the web pages, stored encrypted. Environment variables win over them.
import { hashPassword, safeEqual, verifyPassword } from './crypto.js';

const KEY = 'settings';
// The app is unlocked with a PIN of 4 to 10 digits.
export const PIN_RE = /^\d{4,10}$/;

// Forgets the saved password (and ends all sessions), so the setup page returns.
export function clearPassword(store) {
  const { passwordHash, ...rest } = store.getSecret(KEY) || {};
  store.setSecret(KEY, rest);
  store.sessionClear();
}

// For the add-on's "reset_password" option: acts once when it is switched on, so leaving
// it on doesn't reopen the setup page at every restart.
export function applyPasswordReset(store, requested) {
  if (!requested) {
    store.deleteSecret('password-reset');
    return false;
  }
  if (store.getSecret('password-reset')) return false;
  clearPassword(store);
  // The owner may have banned their own car with wrong PINs.
  store.cacheDeletePrefix('lock:');
  store.setSecret('password-reset', { done: true });
  return true;
}

// Before 1.4.0 the app had a text password. It is cleared once, so the setup page asks for a PIN.
export function clearOldPassword(store) {
  const saved = store.getSecret(KEY) || {};
  if (!saved.passwordHash || saved.pinLength) return false;
  clearPassword(store);
  return true;
}

export function createSettings({ cfg, store }) {
  // Taken before any stored value is copied into cfg, so this is what the environment set.
  const locked = {
    password: !!cfg.appPassword,
    googleClientId: !!cfg.googleClientId,
    googleClientSecret: !!cfg.googleClientSecret,
    audioEnabled: !!cfg.fromEnv?.audio,
    videoStreamEnabled: !!cfg.fromEnv?.video,
  };
  const FIELDS = ['googleClientId', 'googleClientSecret', 'audioEnabled', 'videoStreamEnabled', 'videoQuality', 'bufferSec'];
  const read = () => store.getSecret(KEY) || {};
  const apply = () => {
    const saved = read();
    for (const f of FIELDS) if (!locked[f] && saved[f] !== undefined) cfg[f] = saved[f];
  };
  apply();

  return {
    locked,
    setupRequired: () => !locked.password && !read().passwordHash,
    // The login page sends the PIN by itself once this many digits are typed.
    pinLength: () => (locked.password ? cfg.appPassword.length : read().pinLength || 0),
    checkPassword(pw) {
      if (typeof pw !== 'string') return false;
      if (locked.password) return safeEqual(pw, cfg.appPassword);
      return verifyPassword(pw, read().passwordHash);
    },
    // Saves the given fields; ones set by the environment are ignored.
    save({ password, ...patch }) {
      const next = read();
      if (password && !locked.password) {
        next.passwordHash = hashPassword(password);
        next.pinLength = password.length;
      }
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
      videoQuality: cfg.videoQuality || 720,
      bufferSec: cfg.bufferSec || 60,
    }),
  };
}
