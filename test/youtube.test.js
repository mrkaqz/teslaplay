import { describe, expect, it } from 'vitest';
import { createYouTube, parseDuration, parseRss } from '../server/youtube.js';
import { clock, fakeFetch, makeCfg, store } from './helpers.js';

const CH = 'UC' + 'a'.repeat(22);
const rss = `<?xml version="1.0"?><feed><entry><yt:videoId>AAAAAAAAAAA</yt:videoId><yt:channelId>${CH}</yt:channelId>
<title>Hello &amp; welcome</title><author><name>Chan</name></author><published>2026-12-10T10:00:00+00:00</published></entry>
<entry><yt:videoId>BBBBBBBBBBB</yt:videoId><yt:channelId>${CH}</yt:channelId><title>Live now</title><author><name>Chan</name></author><published>2026-12-11T10:00:00+00:00</published></entry></feed>`;

const vid = (id, live = 'none') => ({ id, snippet: { title: id, channelId: CH, channelTitle: 'Chan', liveBroadcastContent: live, thumbnails: { high: { url: `t/${id}` } } }, contentDetails: { duration: 'PT1M5S' } });

function setup(cfgOver = {}) {
  const c = clock();
  const s = store(c.now);
  const fetch = fakeFetch([
    [(u) => u.includes('/subscriptions?'), () => ({ json: { items: [{ snippet: { title: 'Chan', resourceId: { channelId: CH }, thumbnails: {} } }] } })],
    [(u) => u.includes('feeds/videos.xml'), () => ({ text: rss })],
    [(u) => u.includes('/videos?'), (u) => {
      const ids = new URL(u).searchParams.get('id').split(',');
      return { json: { items: ids.map((id) => vid(id, id.startsWith('B') ? 'live' : 'none')) } };
    }],
    [(u) => u.includes('/search?'), () => ({ json: { items: [{ id: { videoId: 'AAAAAAAAAAA' } }] } })],
  ]);
  const google = { accessToken: async () => 'tok' };
  const yt = createYouTube({ cfg: makeCfg(cfgOver), store: s, google, fetch });
  return { c, s, fetch, yt };
}

describe('youtube helpers', () => {
  it('parses ISO durations', () => {
    expect(parseDuration('PT1H2M3S')).toBe(3723);
    expect(parseDuration('PT45S')).toBe(45);
    expect(parseDuration('P1DT1S')).toBe(86401);
    expect(parseDuration('')).toBe(0);
  });
  it('parses RSS', () => {
    const r = parseRss(rss);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ id: 'AAAAAAAAAAA', title: 'Hello & welcome', channelTitle: 'Chan' });
  });
});

describe('youtube api', () => {
  it('builds home feed with live split, caches it and counts quota', async () => {
    const { yt, fetch, s, c } = setup();
    const home = await yt.home();
    expect(home.live.map((v) => v.id)).toEqual(['BBBBBBBBBBB']);
    expect(home.videos.map((v) => v.id)).toEqual(['AAAAAAAAAAA']);
    expect(home.videos[0].duration).toBe(65);
    expect(s.quotaUsed()).toBe(3); // subscriptions + liked videos + videos
    const n = fetch.calls.length;
    await yt.home();
    expect(fetch.calls.length).toBe(n); // cached
    c.advance(21 * 60_000);
    await yt.home();
    expect(fetch.calls.length).toBeGreaterThan(n);
    const auth = fetch.calls.find((x) => x.url.includes('/videos?')).init.headers.authorization;
    expect(auth).toBe('Bearer tok');
  });

  it('search costs 100 units and refuses past the daily limit', async () => {
    const { yt, s } = setup({ dailyQuota: 150 });
    await yt.search('cats');
    expect(s.quotaUsed()).toBe(101);
    await expect(yt.search('dogs')).rejects.toMatchObject({ status: 429 });
    await yt.search('CATS'); // cache hit, case-insensitive
  });
});
