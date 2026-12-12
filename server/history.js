// What each driver watches, kept as a score per channel, so the home page can put the
// channels they really watch first. Old viewing counts for less as time passes.
const HALF_LIFE = 30 * 86400_000;
const MAX_CHANNELS = 300;
// Opening a video says some interest; watching it to the end says more.
export const WATCH_WEIGHT = { start: 1, end: 2 };

export function createHistory({ store, now = () => Date.now() }) {
  const key = (profileId) => `history:${profileId}`;
  const decayed = ({ score, at }) => score * 0.5 ** (Math.max(0, now() - at) / HALF_LIFE);

  return {
    record(profileId, channelId, weight) {
      if (!profileId || !channelId || !weight) return;
      const channels = store.getSecret(key(profileId)) || {};
      const old = channels[channelId];
      channels[channelId] = { score: (old ? decayed(old) : 0) + weight, at: now() };
      const kept = Object.entries(channels).sort((a, b) => decayed(b[1]) - decayed(a[1])).slice(0, MAX_CHANNELS);
      store.setSecret(key(profileId), Object.fromEntries(kept));
    },
    // channelId -> how much this driver watches it now
    scores(profileId) {
      const channels = (profileId && store.getSecret(key(profileId))) || {};
      return Object.fromEntries(Object.entries(channels).map(([id, entry]) => [id, decayed(entry)]));
    },
    forget(profileId) { store.deleteSecret(key(profileId)); },
  };
}
