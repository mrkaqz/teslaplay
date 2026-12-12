// YouTube Data API v3 wrapper with caching and a daily quota counter.
// Quota cost: list calls = 1 unit, search.list = 100 units. Default daily limit 10,000.
import { GoogleError } from './google.js';

const API = 'https://www.googleapis.com/youtube/v3/';
const RSS = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const MIN = 60_000;
export const ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const CHANNEL_RE = /^UC[A-Za-z0-9_-]{22}$/;
export const LIST_RE = /^[A-Za-z0-9_-]{2,64}$/;

export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

const thumbOf = (t = {}) => (t.high || t.medium || t.standard || t.default || {}).url || '';
const decodeXml = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'").replace(/&amp;/g, '&');

export function parseRss(xml) {
  const out = [];
  for (const [, e] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const pick = (re) => (re.exec(e) || [])[1] || '';
    const id = pick(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    if (!ID_RE.test(id)) continue;
    out.push({
      id,
      title: decodeXml(pick(/<title>([^<]*)<\/title>/)),
      channelId: pick(/<yt:channelId>([^<]+)<\/yt:channelId>/),
      channelTitle: decodeXml(pick(/<name>([^<]*)<\/name>/)),
      thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      published: pick(/<published>([^<]+)<\/published>/),
      // The feed links a Short to /shorts/<id> and anything else to /watch?v=<id>.
      short: /^https:\/\/www\.youtube\.com\/shorts\//.test(pick(/<link rel="alternate" href="([^"]+)"/)),
    });
  }
  return out;
}

// Orders the home page: new videos first, lifted for channels this driver watches or likes,
// with each further video from one channel counting for less so no channel fills the page.
// watched/liked: channelId -> score. Exported for tests.
export function rankVideos(videos, { watched = {}, liked = {}, now = Date.now() } = {}) {
  const DAY_HALF_LIFE = 2; // a video loses half its freshness every 2 days
  const score = (v) => {
    const published = Date.parse(v.published);
    const days = Number.isFinite(published) ? Math.max(0, (now - published) / 86400_000) : 30;
    const taste = Math.log1p((watched[v.channelId] || 0) + 2 * (liked[v.channelId] || 0));
    return 0.5 ** (days / DAY_HALF_LIFE) * (1 + taste);
  };
  const perChannel = new Map();
  return videos
    .map((v) => ({ v, s: score(v) }))
    .sort((a, b) => b.s - a.s)
    .map(({ v, s }) => {
      const n = perChannel.get(v.channelId) || 0;
      perChannel.set(v.channelId, n + 1);
      return { v, s: s * 0.6 ** n };
    })
    .sort((a, b) => b.s - a.s)
    .map(({ v }) => v);
}

// The feed says which videos are Shorts; for videos from the API alone, go by length.
const isShort = (v) => v.short ?? (v.duration > 0 && v.duration <= 60);

async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const n = i++; results[n] = await fn(items[n]); }
  });
  await Promise.all(workers);
  return results;
}

// "scope" is the profile id: what belongs to one account is cached apart from the others.
// watched() gives this driver's viewing score per channel, used to order the home page.
export function createYouTube({ cfg, store, google, fetch = globalThis.fetch, now = () => Date.now(), scope = '', onVideo, watched = () => ({}) }) {
  const feedTtl = cfg.feedCacheMinutes * MIN;
  const mine = (key) => `u:${scope}:${key}`;

  async function call(path, params, cost = 1) {
    if (store.quotaUsed() + cost > cfg.dailyQuota) {
      throw new GoogleError('YouTube API daily quota used up; it resets at midnight Pacific time', 429);
    }
    const token = await google.accessToken();
    store.quotaAdd(cost);
    const res = await fetch(`${API}${path}?${new URLSearchParams(params)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = body?.error?.errors?.[0]?.reason || body?.error?.message || res.status;
      throw new GoogleError(`YouTube API error: ${reason}`, res.status === 401 ? 401 : res.status === 403 ? 429 : 502);
    }
    return body;
  }

  async function cached(key, ttl, fn) {
    const hit = store.cacheGet(key);
    if (hit) return hit;
    const value = await fn();
    store.cacheSet(key, value, ttl);
    return value;
  }

  const fromVideo = (v) => (onVideo?.(v.id, v.snippet?.title, v.snippet?.channelId), {
    id: v.id,
    title: v.snippet?.title || '',
    channelId: v.snippet?.channelId || '',
    channelTitle: v.snippet?.channelTitle || '',
    thumb: thumbOf(v.snippet?.thumbnails),
    published: v.snippet?.publishedAt || '',
    duration: parseDuration(v.contentDetails?.duration),
    live: v.snippet?.liveBroadcastContent === 'live',
    upcoming: v.snippet?.liveBroadcastContent === 'upcoming',
  });

  // Adds duration and live flags, 50 videos per unit.
  async function enrich(videos) {
    const byId = new Map();
    for (let i = 0; i < videos.length; i += 50) {
      const ids = videos.slice(i, i + 50).map((v) => v.id);
      const r = await call('videos', { part: 'snippet,contentDetails', id: ids.join(','), maxResults: 50 });
      for (const v of r.items || []) byId.set(v.id, fromVideo(v));
    }
    // Drop videos the API didn't return (private / deleted).
    return videos.filter((v) => byId.has(v.id)).map((v) => ({ ...v, ...byId.get(v.id) }));
  }

  async function uploadsViaApi(channelId, pageToken) {
    const r = await call('playlistItems', {
      part: 'snippet,contentDetails', playlistId: `UU${channelId.slice(2)}`, maxResults: 25,
      ...(pageToken ? { pageToken } : {}),
    });
    return { items: r.items || [], nextPageToken: r.nextPageToken || null };
  }

  const fromPlaylistItem = (it) => ({
    id: it.contentDetails?.videoId || it.snippet?.resourceId?.videoId,
    title: it.snippet?.title || '',
    channelId: it.snippet?.videoOwnerChannelId || it.snippet?.channelId || '',
    channelTitle: it.snippet?.videoOwnerChannelTitle || it.snippet?.channelTitle || '',
    thumb: thumbOf(it.snippet?.thumbnails),
    published: it.contentDetails?.videoPublishedAt || it.snippet?.publishedAt || '',
  });

  async function channelRecent(channelId) {
    // RSS costs no quota. If it fails, use the uploads playlist (1 unit).
    try {
      const res = await fetch(RSS + channelId);
      if (res.ok) {
        // Up to 8 videos and 4 Shorts, so a channel that posts many Shorts still shows its videos.
        const items = parseRss(await res.text());
        return [...items.filter((v) => !v.short).slice(0, 8), ...items.filter((v) => v.short).slice(0, 4)];
      }
    } catch { /* fall through */ }
    const r = await uploadsViaApi(channelId);
    return r.items.slice(0, 8).map(fromPlaylistItem);
  }

  const api = {
    quota: () => ({ used: store.quotaUsed(), limit: cfg.dailyQuota }),

    // The signed-in account's own channel, used to name its profile.
    async account() {
      const r = await call('channels', { part: 'snippet', mine: 'true' });
      const ch = r.items?.[0];
      return ch ? { channelId: ch.id, name: ch.snippet.title, thumb: thumbOf(ch.snippet.thumbnails) } : null;
    },

    subscriptions: () => cached(mine('subs'), 6 * 60 * MIN, async () => {
      const out = [];
      let pageToken;
      for (let page = 0; page < 10; page++) {
        const r = await call('subscriptions', {
          part: 'snippet', mine: 'true', maxResults: 50, order: 'alphabetical', ...(pageToken ? { pageToken } : {}),
        });
        for (const s of r.items || []) {
          out.push({
            channelId: s.snippet.resourceId.channelId,
            title: s.snippet.title,
            thumb: thumbOf(s.snippet.thumbnails),
          });
        }
        pageToken = r.nextPageToken;
        if (!pageToken) break;
      }
      return out;
    }),

    // How many of this driver's last 50 liked videos come from each channel (1 unit, kept 6 hours).
    likedChannels: () => cached(mine('likedChannels'), 6 * 60 * MIN, async () => {
      const r = await call('videos', { part: 'snippet', myRating: 'like', maxResults: 50 });
      const counts = {};
      for (const v of r.items || []) if (v.snippet?.channelId) counts[v.snippet.channelId] = (counts[v.snippet.channelId] || 0) + 1;
      return counts;
    }),

    home: () => cached(mine('home'), feedTtl, async () => {
      const subs = await api.subscriptions();
      const lists = await pool(subs, 8, (s) => channelRecent(s.channelId).catch(() => []));
      const liked = await api.likedChannels().catch(() => ({}));
      const ranked = rankVideos(lists.flat(), { watched: watched(), liked, now: now() });
      // Only these are looked up in the API: 2 units for the videos, 1 for the Shorts.
      const picked = [...ranked.filter((v) => !v.short).slice(0, 100), ...ranked.filter((v) => v.short).slice(0, 50)];
      const videos = await enrich(picked);
      const order = new Map(ranked.map((v, i) => [v.id, i]));
      videos.sort((a, b) => order.get(a.id) - order.get(b.id));
      const shown = videos.filter((v) => !v.upcoming);
      return {
        live: shown.filter((v) => v.live),
        videos: shown.filter((v) => !v.live && !isShort(v)),
        shorts: shown.filter((v) => !v.live && isShort(v)),
      };
    }),

    channel: (channelId, pageToken) => cached(`ch:${channelId}:${pageToken || ''}`, feedTtl, async () => {
      const [info, up] = await Promise.all([
        call('channels', { part: 'snippet', id: channelId }),
        uploadsViaApi(channelId, pageToken),
      ]);
      const ch = info.items?.[0];
      return {
        channel: ch ? { channelId, title: ch.snippet.title, thumb: thumbOf(ch.snippet.thumbnails) } : { channelId, title: '' },
        videos: await enrich(up.items.map(fromPlaylistItem).filter((v) => v.id)),
        nextPageToken: up.nextPageToken,
      };
    }),

    playlists: () => cached(mine('playlists'), 60 * MIN, async () => {
      const r = await call('playlists', { part: 'snippet,contentDetails', mine: 'true', maxResults: 50 });
      return (r.items || []).map((p) => ({
        id: p.id, title: p.snippet.title, thumb: thumbOf(p.snippet.thumbnails), count: p.contentDetails?.itemCount ?? 0,
      }));
    }),

    playlist: (playlistId, pageToken) => cached(mine(`pl:${playlistId}:${pageToken || ''}`), feedTtl, async () => {
      const r = await call('playlistItems', {
        part: 'snippet,contentDetails', playlistId, maxResults: 50, ...(pageToken ? { pageToken } : {}),
      });
      return {
        videos: await enrich((r.items || []).map(fromPlaylistItem).filter((v) => v.id)),
        nextPageToken: r.nextPageToken || null,
      };
    }),

    liked: (pageToken) => cached(mine(`liked:${pageToken || ''}`), feedTtl, async () => {
      const r = await call('videos', {
        part: 'snippet,contentDetails', myRating: 'like', maxResults: 50, ...(pageToken ? { pageToken } : {}),
      });
      return { videos: (r.items || []).map(fromVideo), nextPageToken: r.nextPageToken || null };
    }),

    search: (q) => cached(`search:${q.toLowerCase()}`, 60 * MIN, async () => {
      const r = await call('search', { part: 'snippet', type: 'video', q, maxResults: 25, safeSearch: 'none' }, 100);
      const ids = (r.items || []).map((it) => ({ id: it.id.videoId })).filter((v) => v.id);
      return { videos: await enrich(ids) };
    }),

    video: (id) => cached(`v:${id}`, 10 * MIN, async () => {
      const [v] = await enrich([{ id }]);
      return v || null;
    }),
  };
  return api;
}
