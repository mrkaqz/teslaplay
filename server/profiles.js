// One profile per driver. Each has its own Google sign-in; the list is stored encrypted.
import { randomBytes } from 'node:crypto';

const KEY = 'profiles';
// What each driver chooses in Settings: when something ends, go on to the next one or back
// home; and whether a video opens with its picture or as sound only.
export const PLAYBACK_DEFAULTS = { autoplayVideo: false, autoplayAudio: true, startMode: 'video' };
export const START_MODES = ['video', 'audio'];
const OLD_TOKEN = 'google_token'; // the single sign-in used before there were profiles
export const tokenKey = (id) => `${OLD_TOKEN}:${id}`;
export const newProfileId = () => randomBytes(6).toString('hex');
export const PROFILE_ID_RE = /^[a-f0-9]{12}$/;

export function createProfiles({ store }) {
  const list = () => store.getSecret(KEY) || [];
  const save = (profiles) => store.setSecret(KEY, profiles);

  // The sign-in of an existing install becomes the first driver.
  const old = store.getSecret(OLD_TOKEN);
  if (old?.refresh_token && !list().length) {
    const id = newProfileId();
    store.setSecret(tokenKey(id), old);
    save([{ id, name: 'คนขับ 1', thumb: '', channelId: '', named: false }]);
    store.deleteSecret(OLD_TOKEN);
  }

  return {
    list,
    get: (id) => list().find((p) => p.id === id) || null,
    add(profile) {
      if (!list().some((p) => p.id === profile.id)) save([...list(), profile]);
    },
    update: (id, patch) => save(list().map((p) => (p.id === id ? { ...p, ...patch, id } : p))),
    remove: (id) => save(list().filter((p) => p.id !== id)),
  };
}
