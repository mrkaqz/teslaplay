import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import QRCode from 'qrcode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAuth } from './auth.js';
import { createSettings, PIN_RE } from './settings.js';
import { clientIp, createLockout } from './lockout.js';
import { createGoogle, GoogleError } from './google.js';
import { createProfiles, newProfileId, tokenKey, PLAYBACK_DEFAULTS, START_MODES, PROFILE_ID_RE } from './profiles.js';
import { createYouTube, ID_RE, CHANNEL_RE, LIST_RE } from './youtube.js';
import { createAudio, ytDlpResolver, AUDIO_FORMAT } from './audio.js';
import { sendMedia } from './sendmedia.js';
import { createVideoStream, createLiveAudio, LIVE_AUDIO_FORMAT, ytDlpVideoResolver, videoFormat, VIDEO_QUALITIES, BUFFER_CHOICES } from './stream.js';
import { createYtDlpResolver } from './ytdlp.js';
import { createDownloads } from './downloads.js';
import { createDebugLog } from './debuglog.js';
import { createHistory, WATCH_WEIGHT } from './history.js';
import { createQueue, parseVideoId } from './queue.js';

// deps lets tests swap in fakes: { store, fetch, audioResolve, videoResolve, liveResolve, spawnFfmpeg, now, staticDir }
export async function buildApp({ cfg, store, fetch = globalThis.fetch, audioResolve, videoResolve, liveResolve, spawnFfmpeg, spawnYtDlp, now, staticDir, logger = true, debug = createDebugLog() }) {
  const log = (message) => debug.add(message);
  // No line per request: the app polls every second and it would bury what matters.
  const app = Fastify({ logger: logger && { level: 'warn' }, trustProxy: true });

  // Videos seen in YouTube lists: the title lets the log say what is downloading or playing,
  // the channel lets watch history count toward that channel.
  const titles = new Map(); // id -> { title, channelId }
  const remember = (id, title, channelId) => {
    if (!title) return;
    titles.delete(id);
    titles.set(id, { title, channelId });
    if (titles.size > 2000) titles.delete(titles.keys().next().value);
  };
  const channelOf = (id) => titles.get(id)?.channelId || store.cacheGet(`v:${id}`)?.channelId || '';
  const label = (id) => {
    const title = titles.get(id)?.title || store.cacheGet(`v:${id}`)?.title;
    return title ? `"${title.slice(0, 80)}" (${id})` : id;
  };
  const settings = createSettings({ cfg, store });
  const auth = createAuth({ store, cfg, settings, now });
  const google = createGoogle({ cfg, store, fetch, now });
  const profiles = createProfiles({ store });
  const history = createHistory({ store, now });
  const queue = createQueue({ store });
  const adding = new Set(); // ids of drivers who are signing in and have no profile yet

  // Which driver this device picked; the first one until it picks.
  const PROFILE_COOKIE = 'tp_profile';
  const currentId = (req) => (profiles.get(req.cookies?.[PROFILE_COOKIE]) || profiles.list()[0])?.id || null;
  const selectProfile = (req, reply, id) => reply.setCookie(PROFILE_COOKIE, id, {
    path: '/', httpOnly: true, sameSite: 'lax', maxAge: 365 * 86400, secure: cfg.cookieSecure ?? req.protocol === 'https',
  });
  const ytFor = (id) => createYouTube({
    cfg, store, google: google.for(id), fetch, now, scope: id || '', onVideo: remember, watched: () => history.scores(id),
  });
  const audio = createAudio({
    resolve: audioResolve || ytDlpResolver({ ytDlpPath: cfg.ytDlpPath, log }),
    fetch,
    now,
    log,
    label,
  });
  // The highest picture chosen in Settings, for every driver.
  const quality = () => (VIDEO_QUALITIES.includes(cfg.videoQuality) ? cfg.videoQuality : 720);
  const downloads = createDownloads({
    dir: join(cfg.dataDir || './data', 'videos'),
    format: videoFormat,
    quality,
    audioFormat: AUDIO_FORMAT,
    ytDlpPath: cfg.ytDlpPath,
    maxBytes: (cfg.videoCacheMb || 5000) * 1024 * 1024,
    spawn: spawnYtDlp,
    ffmpegPath: cfg.ffmpegPath,
    ...(spawnFfmpeg && { spawnFfmpeg }),
    log,
    now,
    label,
  });
  const stream = createVideoStream({
    localFile: downloads.file,
    resolve: videoResolve || ytDlpVideoResolver({ ytDlpPath: cfg.ytDlpPath, log, quality }),
    variant: quality,
    spawn: spawnFfmpeg,
    ffmpegPath: cfg.ffmpegPath,
    now,
    log,
    label,
  });

  const liveAudio = createLiveAudio({
    resolve: liveResolve || createYtDlpResolver({ ytDlpPath: cfg.ytDlpPath, log, format: LIVE_AUDIO_FORMAT }),
    spawn: spawnFfmpeg,
    ffmpegPath: cfg.ffmpegPath,
    now,
    log,
    label,
  });

  const lockout = createLockout({ store, now });

  app.addHook('onClose', async () => downloads.stop());
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    log(`${req.method} ${req.url.split('?')[0]} error: ${err.message}`);
    // Not 401: that would mean the app password session ended, not the Google sign-in.
    if (err instanceof GoogleError) return reply.code(err.status === 401 ? 409 : err.status).send({ error: err.message });
    if (err.statusCode === 429) return reply.code(429).send({ error: 'Too many attempts, wait a moment' });
    req.log.error(err);
    return reply.code(err.statusCode || 500).send({ error: err.statusCode ? err.message : 'server error' });
  });

  app.get('/healthz', async () => ({ ok: true }));

  // ---- app login ----
  // Checks a typed PIN, minding the lockout: null when right, else the answer to send.
  // While an address is locked the PIN isn't even checked, so guesses then count for nothing.
  const checkPin = (req, pin, what) => {
    const ip = clientIp(req);
    const lock = lockout.check(ip);
    if (!lock.ok) return { code: 429, body: { error: 'Too many wrong PINs', retryAfter: lock.retryAfter, banned: lock.banned } };
    if (auth.checkPassword(pin)) {
      if (lock.fails) lockout.pass(ip);
      return null;
    }
    const f = lockout.fail(ip);
    log(`${what} refused for ${ip}: wrong PIN (${f.fails} in a row)`
      + (f.banned ? ', banned for 7 days' : f.retryAfter ? `, locked for ${Math.round(f.retryAfter / 60)} min` : ''));
    return f.retryAfter
      ? { code: 429, body: { error: 'Too many wrong PINs', retryAfter: f.retryAfter, banned: f.banned } }
      : { code: 401, body: { error: 'Wrong PIN', triesLeft: f.triesLeft } };
  };
  app.post('/api/login', {
    // The lockout does the real work; this only stops floods.
    config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: clientIp } },
  }, async (req, reply) => {
    const no = checkPin(req, req.body?.password, 'login');
    if (no) return reply.code(no.code).send(no.body);
    auth.login(req, reply);
    return { ok: true };
  });
  app.post('/api/logout', async (req, reply) => { auth.logout(req, reply); return { ok: true }; });

  // ---- first-time setup ----
  const badPassword = (pw) => typeof pw !== 'string' || !PIN_RE.test(pw);
  const PIN_ERROR = 'The PIN must be 4 to 10 digits';
  // Google values from a form: empty means "leave as it is".
  const googleFields = (body) => {
    const out = {};
    for (const f of ['googleClientId', 'googleClientSecret']) {
      const v = typeof body?.[f] === 'string' ? body[f].trim() : '';
      if (v.length > 300 || /\s/.test(v)) throw Object.assign(new Error(`bad ${f}`), { statusCode: 400 });
      if (v) out[f] = v;
    }
    return out;
  };

  app.get('/api/setup', async () => ({ required: settings.setupRequired(), locked: settings.locked, pinLength: settings.pinLength() }));
  app.post('/api/setup', async (req, reply) => {
    if (!settings.setupRequired()) return reply.code(409).send({ error: 'Already set up' });
    const password = req.body?.password;
    if (badPassword(password)) return reply.code(400).send({ error: PIN_ERROR });
    settings.save({ password, ...googleFields(req.body) });
    store.sessionClear();
    auth.login(req, reply);
    return { ok: true };
  });

  // Everything else under /api needs a session.
  app.addHook('preHandler', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (!path.startsWith('/api/') || path === '/api/setup') return;
    if (settings.setupRequired()) return reply.code(403).send({ error: 'Set up the app first' });
    if (path === '/api/login' || path === '/api/logout') return;
    if (!auth.isAuthed(req)) return reply.code(401).send({ error: 'Log in first' });
    auth.renew(req, reply);
  });

  // Fills in a profile's name and picture from its YouTube account, once.
  async function nameProfile(id) {
    try {
      const account = await ytFor(id).account();
      if (account) profiles.update(id, { ...account, named: true });
    } catch (e) { log(`could not read the account name: ${e.message}`); }
  }

  app.get('/api/me', async (req) => {
    for (const p of profiles.list()) if (!p.named && google.for(p.id).connected()) await nameProfile(p.id);
    const id = currentId(req);
    const list = profiles.list().map((p) => ({
      id: p.id,
      name: p.name,
      thumb: p.thumb,
      connected: google.for(p.id).connected(),
      autoplayVideo: p.autoplayVideo ?? PLAYBACK_DEFAULTS.autoplayVideo,
      autoplayAudio: p.autoplayAudio ?? PLAYBACK_DEFAULTS.autoplayAudio,
      startMode: p.startMode ?? PLAYBACK_DEFAULTS.startMode,
    }));
    return {
      google: { configured: google.configured(), connected: !!id && google.for(id).connected() },
      profile: list.find((p) => p.id === id) || null,
      profiles: list,
      quota: ytFor(id).quota(),
      audioEnabled: cfg.audioEnabled,
      bufferSec: BUFFER_CHOICES.includes(cfg.bufferSec) ? cfg.bufferSec : 60,
      videoStreamEnabled: cfg.videoStreamEnabled,
    };
  });

  // ---- drivers ----
  const driver = (action) => async (req, reply) => {
    const profile = profiles.get(req.params.id);
    return profile ? action(profile, req, reply) : reply.code(404).send({ error: 'no such driver' });
  };
  app.post('/api/profiles/:id/select', driver((p, req, reply) => {
    selectProfile(req, reply, p.id);
    log(`driver: ${p.name}`);
    return { ok: true };
  }));
  app.patch('/api/profiles/:id', driver((p, req, reply) => {
    const patch = {};
    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 40) return reply.code(400).send({ error: 'bad name' });
      Object.assign(patch, { name, named: true });
    }
    for (const f of ['autoplayVideo', 'autoplayAudio']) if (typeof req.body?.[f] === 'boolean') patch[f] = req.body[f];
    if (req.body?.startMode !== undefined) {
      if (!START_MODES.includes(req.body.startMode)) return reply.code(400).send({ error: 'bad start mode' });
      patch.startMode = req.body.startMode;
    }
    if (!Object.keys(patch).length) return reply.code(400).send({ error: 'nothing to change' });
    profiles.update(p.id, patch);
    return { ok: true };
  }));
  app.delete('/api/profiles/:id', driver(async (p) => {
    await google.for(p.id).signOut();
    history.forget(p.id);
    queue.forget(p.id);
    profiles.remove(p.id);
    log(`driver removed: ${p.name}`);
    return { ok: true };
  }));

  // ---- what the player is doing, reported by the browser ----
  const PLAYERS = { canvas: 'canvas player', youtube: 'YouTube player', audio: 'audio only' };
  const clock = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const two = (n) => String(n).padStart(2, '0');
    return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
  };
  app.post('/api/playback', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id, event, mode, position, duration, reason } = req.body || {};
    if (!ID_RE.test(id || '') || !Object.hasOwn(PLAYERS, mode)) return reply.code(400).send({ error: 'bad playback report' });
    const profileId = currentId(req);
    const who = profiles.get(profileId)?.name || 'someone';
    const at = `${clock(position)}${Number(duration) > 0 ? ` of ${clock(duration)}` : ''}`;
    const why = typeof reason === 'string' && reason ? ` (${reason.slice(0, 100)})` : '';
    const line = {
      start: `opened ${label(id)} in the ${PLAYERS[mode]}${why}, at ${at}`,
      playing: `playing ${label(id)}: ${at}`,
      waiting: `${label(id)} is not moving at ${at}: downloading, paused, buffering or stuck`,
      end: `finished ${label(id)} at ${at}`,
      stop: `closed ${label(id)} at ${at}`,
    };
    if (!Object.hasOwn(line, event)) return reply.code(400).send({ error: 'bad playback report' });
    log(`${who}: ${line[event]}`);
    if (Object.hasOwn(WATCH_WEIGHT, event)) history.record(profileId, channelOf(id), WATCH_WEIGHT[event]);
    return { ok: true };
  });
  app.post('/api/client-log', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    if (typeof req.body?.message === 'string') log(`browser: ${req.body.message.slice(0, 300)}`);
    return { ok: true };
  });

  app.get('/api/debug', async () => ({
    text: [
      `TeslaPlay ${process.env.APP_VERSION || 'dev'}, node ${process.version}, ${process.platform} ${process.arch}`,
      `canvas video ${cfg.videoStreamEnabled ? `on, up to ${quality()}p` : 'off'}, audio mode ${cfg.audioEnabled ? 'on' : 'off'}, ${profiles.list().length} driver(s), ${profiles.list().filter((p) => google.for(p.id).connected()).length} signed in`,
      debug.text(),
    ].join('\n'),
  }));

  // ---- settings ----
  app.get('/api/settings', async () => settings.view());
  app.post('/api/settings', {
    config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
  }, async (req, reply) => {
    const body = req.body || {};
    const patch = googleFields(body);
    for (const f of ['audioEnabled', 'videoStreamEnabled']) if (typeof body[f] === 'boolean') patch[f] = body[f];
    if (body.videoQuality !== undefined) {
      if (!VIDEO_QUALITIES.includes(body.videoQuality)) return reply.code(400).send({ error: 'bad video quality' });
      patch.videoQuality = body.videoQuality;
      log(`video quality: up to ${body.videoQuality}p`);
    }
    if (body.bufferSec !== undefined) {
      if (!BUFFER_CHOICES.includes(body.bufferSec)) return reply.code(400).send({ error: 'bad buffer length' });
      patch.bufferSec = body.bufferSec;
      log(`canvas player loads ${body.bufferSec}s ahead`);
    }
    if (body.newPassword) {
      if (settings.locked.password) return reply.code(400).send({ error: 'The PIN is set by APP_PASSWORD' });
      if (badPassword(body.newPassword)) return reply.code(400).send({ error: PIN_ERROR });
      const no = checkPin(req, body.currentPassword, 'PIN change');
      // 400, not 401: the session is fine, only the typed PIN is wrong.
      if (no) return reply.code(no.code === 401 ? 400 : no.code).send({ ...no.body, error: no.code === 401 ? 'Current PIN is wrong' : no.body.error });
      patch.password = body.newPassword;
    }
    // A Google token belongs to the client that created it.
    const newClient = patch.googleClientId && !settings.locked.googleClientId && patch.googleClientId !== cfg.googleClientId;
    if (newClient) for (const p of profiles.list()) await google.for(p.id).signOut();
    settings.save(patch);
    if (patch.password) {
      store.sessionClear();
      auth.login(req, reply);
    }
    return settings.view();
  });

  // ---- Google sign-in ----
  // "profile" in the body: an existing driver's id, "new" for another driver, or nothing for the current one.
  app.post('/api/google/device', async (req, reply) => {
    if (!google.configured()) return reply.code(400).send({ error: 'Google client ID / secret not set, add them in Settings' });
    const wanted = req.body?.profile;
    let id = wanted === 'new' ? null : (wanted || currentId(req));
    if (id && !profiles.get(id)) return reply.code(404).send({ error: 'no such driver' });
    if (!id) {
      id = newProfileId();
      adding.add(id);
      if (adding.size > 20) adding.delete(adding.values().next().value);
    }
    const d = await google.for(id).startDevice();
    const qrSvg = await QRCode.toString(d.verificationUrl, { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } });
    return { ...d, qrSvg, profile: id };
  });

  app.post('/api/google/poll', async (req, reply) => {
    const id = req.body?.profile || currentId(req);
    if (!PROFILE_ID_RE.test(id || '') || !(profiles.get(id) || adding.has(id))) return { status: 'idle' };
    const result = await google.for(id).poll();
    if (result.status !== 'connected') return result;
    let selected = id;
    if (adding.delete(id)) {
      let account = null;
      try { account = await ytFor(id).account(); } catch (e) { log(`could not read the account name: ${e.message}`); }
      const same = account && profiles.list().find((p) => p.channelId === account.channelId);
      if (same) {
        // This driver already has a profile: give it the new sign-in.
        store.setSecret(tokenKey(same.id), store.getSecret(tokenKey(id)));
        store.deleteSecret(tokenKey(id));
        store.cacheDeletePrefix(`u:${id}:`);
        selected = same.id;
      } else {
        profiles.add({ id, name: `คนขับ ${profiles.list().length + 1}`, thumb: '', channelId: '', named: false, ...(account && { ...account, named: true }) });
      }
    } else {
      // Reconnected: it may be a different account, so drop what was cached and read the account again.
      store.cacheDeletePrefix(`u:${id}:`);
      try {
        const account = await ytFor(id).account();
        const renamed = account && account.channelId !== profiles.get(id).channelId;
        if (renamed) profiles.update(id, { ...account, named: true });
      } catch (e) { log(`could not read the account name: ${e.message}`); }
    }
    selectProfile(req, reply, selected);
    log(`Google sign-in connected for ${profiles.get(selected).name}`);
    return { status: 'connected' };
  });

  app.post('/api/google/signout', async (req) => {
    const id = req.body?.profile || currentId(req);
    if (profiles.get(id)) await google.for(id).signOut();
    return { ok: true };
  });

  // ---- YouTube ----
  const yt = (req) => ytFor(currentId(req));
  const page = (q) => (typeof q.pageToken === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(q.pageToken) ? q.pageToken : undefined);
  const bad = (reply, what) => reply.code(400).send({ error: `bad ${what}` });

  app.get('/api/home', async (req) => yt(req).home());
  app.get('/api/subscriptions', async (req) => ({ channels: await yt(req).subscriptions() }));
  app.get('/api/channel/:id', async (req, reply) => (
    CHANNEL_RE.test(req.params.id) ? yt(req).channel(req.params.id, page(req.query)) : bad(reply, 'channel id')));
  app.get('/api/playlists', async (req) => ({ playlists: await yt(req).playlists() }));
  app.get('/api/playlist/:id', async (req, reply) => (
    LIST_RE.test(req.params.id) ? yt(req).playlist(req.params.id, page(req.query)) : bad(reply, 'playlist id')));
  app.get('/api/liked', async (req) => yt(req).liked(page(req.query)));
  app.get('/api/search', async (req, reply) => {
    const q = String(req.query.q || '').trim();
    if (!q || q.length > 100) return bad(reply, 'search');
    return yt(req).search(q);
  });
  app.get('/api/video/:id', async (req, reply) => (
    ID_RE.test(req.params.id) ? { video: await yt(req).video(req.params.id) } : bad(reply, 'video id')));

  // ---- the queue: videos to play next, shared by the driver's phone and car ----
  app.get('/api/queue', async (req) => ({ videos: queue.list(currentId(req)) }));
  app.post('/api/queue', async (req, reply) => {
    const id = parseVideoId(req.body?.id ?? req.body?.url);
    if (!id) return reply.code(400).send({ error: 'Not a YouTube video link' });
    const video = await yt(req).video(id);
    if (!video) return reply.code(404).send({ error: 'Video not found' });
    const videos = queue.add(currentId(req), video);
    if (!videos) return reply.code(400).send({ error: 'The queue is full' });
    log(`queued ${label(id)}`);
    return { videos };
  });
  app.put('/api/queue', async (req, reply) => {
    const videos = queue.reorder(currentId(req), req.body?.ids);
    return videos ? { videos } : reply.code(400).send({ error: 'The queue changed; reload it' });
  });
  app.delete('/api/queue', async (req) => ({ videos: queue.clear(currentId(req)) }));
  app.delete('/api/queue/:id', async (req) => ({ videos: queue.remove(currentId(req), req.params.id) }));

  app.get('/api/audio/:id', async (req, reply) => {
    if (!cfg.audioEnabled) return reply.code(404).send({ error: 'audio mode is off' });
    const file = ID_RE.test(req.params.id) && downloads.file(req.params.id, 'audio');
    return file ? sendMedia(req, reply, file) : audio.handle(req, reply);
  });

  // A live stream's sound as it airs.
  app.get('/api/live-audio/:id', async (req, reply) => {
    if (!cfg.audioEnabled) return reply.code(404).send({ error: 'audio mode is off' });
    return liveAudio.handle(req, reply);
  });

  // ---- download before playing ----
  const download = (action) => async (req, reply) => {
    const kind = req.query.kind === 'audio' ? 'audio' : 'video';
    if (kind === 'video' && cfg.videoStreamEnabled === false) return reply.code(404).send({ error: 'video stream is off' });
    if (kind === 'audio' && !cfg.audioEnabled) return reply.code(404).send({ error: 'audio mode is off' });
    return ID_RE.test(req.params.id) ? action(req.params.id, kind) : bad(reply, 'video id');
  };
  app.post('/api/download/:id', download(downloads.start));
  app.get('/api/download/:id', download(downloads.status));

  app.get('/api/stream/:id', async (req, reply) => {
    if (cfg.videoStreamEnabled === false) return reply.code(404).send({ error: 'video stream is off' });
    return stream.handle(req, reply);
  });

  // ---- web app ----
  if (staticDir && existsSync(staticDir)) {
    await app.register(fastifyStatic, { root: staticDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/assets/')) return reply.code(404).send({ error: 'not found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
