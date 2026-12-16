// Each driver's queue: videos to play next, shared by every device that picked that driver,
// so a link pasted on a phone plays next in the car.
import { ID_RE } from './youtube.js';

export const MAX_QUEUE = 100;
const HOSTS = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com)$/;

// A YouTube address inside longer text, as the Share button of the YouTube app sends it
// ("Title https://youtu.be/…"). It must start a word, so "notyoutube.com" is not found; every
// candidate still goes through the same host check as a bare link.
const LINK_IN_TEXT = /(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\/[^\s<>"']+/gi;

// The video id in a YouTube link, or a bare id; null for anything else.
export function parseVideoId(text) {
  const s = String(text || '').trim();
  const direct = parseOne(s);
  if (direct || !/\s/.test(s)) return direct;
  for (const [found] of s.matchAll(LINK_IN_TEXT)) {
    const id = parseOne(found.replace(/[).,;!?]+$/, ''));
    if (id) return id;
  }
  return null;
}

function parseOne(s) {
  if (ID_RE.test(s)) return s;
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  const host = url.hostname.toLowerCase();
  let id = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1];
  else if (HOSTS.test(host)) {
    const [, first, second] = url.pathname.split('/');
    id = first === 'watch' ? url.searchParams.get('v') : ['shorts', 'live', 'embed', 'v'].includes(first) ? second : null;
  }
  return id && ID_RE.test(id) ? id : null;
}

const item = (v) => ({
  id: v.id, title: v.title || '', channelTitle: v.channelTitle || '', channelId: v.channelId || '',
  thumb: v.thumb || '', duration: v.duration || 0, live: !!v.live,
});

export function createQueue({ store }) {
  const key = (profileId) => `queue:${profileId}`;
  const list = (profileId) => (profileId && store.getSecret(key(profileId))) || [];
  const save = (profileId, videos) => { store.setSecret(key(profileId), videos); return videos; };
  return {
    list,
    // Adds to the end; a video already queued stays where it is. False when the queue is full.
    add(profileId, video) {
      const videos = list(profileId);
      if (videos.some((v) => v.id === video.id)) return videos;
      if (videos.length >= MAX_QUEUE) return false;
      return save(profileId, [...videos, item(video)]);
    },
    remove: (profileId, id) => save(profileId, list(profileId).filter((v) => v.id !== id)),
    // The same videos in a new order; null if ids aren't exactly the ones queued.
    reorder(profileId, ids) {
      const videos = list(profileId);
      if (!Array.isArray(ids) || ids.length !== videos.length || new Set(ids).size !== ids.length) return null;
      const byId = new Map(videos.map((v) => [v.id, v]));
      if (!ids.every((id) => byId.has(id))) return null;
      return save(profileId, ids.map((id) => byId.get(id)));
    },
    clear: (profileId) => save(profileId, []),
    forget(profileId) { store.deleteSecret(key(profileId)); },
  };
}
