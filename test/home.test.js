import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { createHistory } from '../server/history.js';
import { createYouTube, parseRss, rankVideos } from '../server/youtube.js';
import { clock, fakeFetch, makeCfg, store } from './helpers.js';

const A = 'UC' + 'a'.repeat(22);
const B = 'UC' + 'b'.repeat(22);
const DAY = 86400_000;
const entry = (id, channelId, published, short = false) => `<entry><yt:videoId>${id}</yt:videoId><yt:channelId>${channelId}</yt:channelId>
<title>${id}</title><link rel="alternate" href="https://www.youtube.com/${short ? `shorts/${id}` : `watch?v=${id}`}"/>
<author><name>${channelId}</name></author><published>${published}</published></entry>`;

describe('shorts', () => {
  it('are told apart by the link in the channel feed', () => {
    const items = parseRss(`<feed>${entry('AAAAAAAAAAA', A, '2026-12-10T00:00:00Z')}${entry('SSSSSSSSSSS', A, '2026-12-11T00:00:00Z', true)}</feed>`);
    expect(items.map((v) => [v.id, v.short])).toEqual([['AAAAAAAAAAA', false], ['SSSSSSSSSSS', true]]);
  });
});

describe('ranking', () => {
  const now = Date.UTC(2026, 11, 12);
  const v = (id, channelId, daysOld) => ({ id, channelId, published: new Date(now - daysOld * DAY).toISOString() });

  it('puts new videos first when nothing is known about the driver', () => {
    expect(rankVideos([v('old', A, 3), v('new', B, 0)], { now }).map((x) => x.id)).toEqual(['new', 'old']);
  });

  it('lifts channels the driver watches or likes', () => {
    const videos = [v('fresh', A, 0), v('fav', B, 1)];
    expect(rankVideos(videos, { now, watched: { [B]: 10 } }).map((x) => x.id)).toEqual(['fav', 'fresh']);
    expect(rankVideos(videos, { now, liked: { [B]: 5 } }).map((x) => x.id)).toEqual(['fav', 'fresh']);
  });

  it('does not let one channel fill the top', () => {
    const videos = [v('a1', A, 0), v('a2', A, 0.1), v('a3', A, 0.2), v('b1', B, 0.3)];
    expect(rankVideos(videos, { now }).map((x) => x.id).indexOf('b1')).toBeLessThan(3);
  });
});

describe('watch history', () => {
  it('adds up per channel, fades over time and is kept per driver', () => {
    const c = clock();
    const h = createHistory({ store: store(c.now), now: c.now });
    h.record('p1', A, 1);
    h.record('p1', A, 2);
    expect(h.scores('p1')[A]).toBeCloseTo(3);
    expect(h.scores('p2')).toEqual({});
    c.advance(30 * DAY);
    expect(h.scores('p1')[A]).toBeCloseTo(1.5);
    h.forget('p1');
    expect(h.scores('p1')).toEqual({});
  });

  it('is recorded from playback reports of the current driver', async () => {
    const s = store();
    s.setSecret('profiles', [{ id: 'aaaaaaaaaaaa', name: 'Ann', thumb: '', channelId: '', named: true }]);
    s.cacheSet('v:BBBBBBBBBBB', { title: 'Cats', channelId: A }, 60_000);
    const app = await buildApp({ cfg: makeCfg(), store: s, logger: false });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: '123456' } });
    const headers = { cookie: `tp_session=${login.cookies.find((x) => x.name === 'tp_session').value}` };
    const report = { id: 'BBBBBBBBBBB', mode: 'canvas', position: 0, duration: 100 };
    for (const event of ['start', 'playing', 'end']) {
      await app.inject({ method: 'POST', url: '/api/playback', payload: { ...report, event }, headers });
    }
    expect(createHistory({ store: s }).scores('aaaaaaaaaaaa')[A]).toBeCloseTo(3);
    await app.close();
  });
});

describe('home feed', () => {
  it('splits Shorts from videos and ranks by what the driver watches', async () => {
    const c = clock();
    const s = store(c.now);
    const rss = {
      [A]: `<feed>${entry('AAAAAAAAAA1', A, '2026-12-12T10:00:00Z')}${entry('SSSSSSSSSS1', A, '2026-12-12T11:00:00Z', true)}</feed>`,
      [B]: `<feed>${entry('BBBBBBBBBB1', B, '2026-12-11T10:00:00Z')}</feed>`,
    };
    const fetch = fakeFetch([
      [(u) => u.includes('/subscriptions?'), () => ({ json: { items: [A, B].map((id) => ({ snippet: { title: id, resourceId: { channelId: id }, thumbnails: {} } })) } })],
      [(u) => u.includes('feeds/videos.xml'), (u) => ({ text: rss[new URL(u).searchParams.get('channel_id')] })],
      [(u) => u.includes('myRating=like'), () => ({ json: { items: [] } })],
      [(u) => u.includes('/videos?'), (u) => ({
        json: {
          items: new URL(u).searchParams.get('id').split(',').map((id) => ({
            id, snippet: { title: id, channelId: id.startsWith('B') ? B : A, liveBroadcastContent: 'none', thumbnails: {} }, contentDetails: { duration: 'PT5M' },
          })),
        },
      })],
    ]);
    const yt = createYouTube({
      cfg: makeCfg(), store: s, google: { accessToken: async () => 'tok' }, fetch, now: c.now, watched: () => ({ [B]: 20 }),
    });
    const home = await yt.home();
    expect(home.videos.map((v) => v.id)).toEqual(['BBBBBBBBBB1', 'AAAAAAAAAA1']);
    expect(home.shorts.map((v) => v.id)).toEqual(['SSSSSSSSSS1']);
    expect(s.quotaUsed()).toBe(3); // subscriptions + liked videos + video details
  });
});
