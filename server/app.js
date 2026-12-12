import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import QRCode from 'qrcode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAuth } from './auth.js';
import { createSettings, MIN_PASSWORD } from './settings.js';
import { createGoogle, GoogleError } from './google.js';
import { createYouTube, ID_RE, CHANNEL_RE, LIST_RE } from './youtube.js';
import { createAudio, ytDlpResolver, AUDIO_FORMAT } from './audio.js';
import { sendMedia } from './sendmedia.js';
import { createVideoStream, ytDlpVideoResolver, VIDEO_FORMAT } from './stream.js';
import { createDownloads } from './downloads.js';
import { createDebugLog } from './debuglog.js';

// deps lets tests swap in fakes: { store, fetch, audioResolve, videoResolve, spawnFfmpeg, now, staticDir }
export async function buildApp({ cfg, store, fetch = globalThis.fetch, audioResolve, videoResolve, spawnFfmpeg, spawnYtDlp, now, staticDir, logger = true, debug = createDebugLog() }) {
  const log = (message) => debug.add(message);
  const app = Fastify({ logger, trustProxy: true });
  const settings = createSettings({ cfg, store });
  const auth = createAuth({ store, cfg, settings, now });
  const google = createGoogle({ cfg, store, fetch, now });
  const yt = createYouTube({ cfg, store, google, fetch });
  const audio = createAudio({
    resolve: audioResolve || ytDlpResolver({ ytDlpPath: cfg.ytDlpPath, log }),
    fetch,
    now,
    log,
  });
  const downloads = createDownloads({
    dir: join(cfg.dataDir || './data', 'videos'),
    format: VIDEO_FORMAT,
    audioFormat: AUDIO_FORMAT,
    ytDlpPath: cfg.ytDlpPath,
    maxBytes: (cfg.videoCacheMb || 5000) * 1024 * 1024,
    spawn: spawnYtDlp,
    log,
    now,
  });
  const stream = createVideoStream({
    localFile: downloads.file,
    resolve: videoResolve || ytDlpVideoResolver({ ytDlpPath: cfg.ytDlpPath, log }),
    spawn: spawnFfmpeg,
    ffmpegPath: cfg.ffmpegPath,
    now,
    log,
  });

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
    if (err instanceof GoogleError) return reply.code(err.status).send({ error: err.message });
    if (err.statusCode === 429) return reply.code(429).send({ error: 'Too many attempts, wait a moment' });
    req.log.error(err);
    return reply.code(err.statusCode || 500).send({ error: err.statusCode ? err.message : 'server error' });
  });

  app.get('/healthz', async () => ({ ok: true }));

  // ---- app login ----
  app.post('/api/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (req, reply) => {
    if (!auth.checkPassword(req.body?.password)) return reply.code(401).send({ error: 'Wrong password' });
    auth.login(req, reply);
    return { ok: true };
  });
  app.post('/api/logout', async (req, reply) => { auth.logout(req, reply); return { ok: true }; });

  // ---- first-time setup ----
  const badPassword = (pw) => typeof pw !== 'string' || pw.length < MIN_PASSWORD || pw.length > 200;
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

  app.get('/api/setup', async () => ({ required: settings.setupRequired(), locked: settings.locked }));
  app.post('/api/setup', async (req, reply) => {
    if (!settings.setupRequired()) return reply.code(409).send({ error: 'Already set up' });
    const password = req.body?.password;
    if (badPassword(password)) return reply.code(400).send({ error: `Password needs at least ${MIN_PASSWORD} characters` });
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
  });

  app.get('/api/me', async () => ({
    google: { configured: google.configured(), connected: google.connected() },
    quota: yt.quota(),
    audioEnabled: cfg.audioEnabled,
    videoStreamEnabled: cfg.videoStreamEnabled,
  }));

  app.get('/api/debug', async () => ({
    text: [
      `TeslaPlay ${process.env.APP_VERSION || 'dev'}, node ${process.version}, ${process.platform} ${process.arch}`,
      `canvas video ${cfg.videoStreamEnabled ? 'on' : 'off'}, audio mode ${cfg.audioEnabled ? 'on' : 'off'}, Google ${google.connected() ? 'connected' : 'not connected'}`,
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
    if (body.newPassword) {
      if (settings.locked.password) return reply.code(400).send({ error: 'Password is set by APP_PASSWORD' });
      // 400, not 401: the session is fine, only the typed password is wrong.
      if (!settings.checkPassword(body.currentPassword)) return reply.code(400).send({ error: 'Current password is wrong' });
      if (badPassword(body.newPassword)) return reply.code(400).send({ error: `Password needs at least ${MIN_PASSWORD} characters` });
      patch.password = body.newPassword;
    }
    // A Google token belongs to the client that created it.
    const newClient = patch.googleClientId && !settings.locked.googleClientId && patch.googleClientId !== cfg.googleClientId;
    if (newClient) await google.signOut();
    settings.save(patch);
    if (patch.password) {
      store.sessionClear();
      auth.login(req, reply);
    }
    return settings.view();
  });

  // ---- Google sign-in ----
  app.post('/api/google/device', async (req, reply) => {
    if (!google.configured()) return reply.code(400).send({ error: 'Google client ID / secret not set, add them in Settings' });
    const d = await google.startDevice();
    const qrSvg = await QRCode.toString(d.verificationUrl, { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } });
    return { ...d, qrSvg };
  });
  app.post('/api/google/poll', async () => google.poll());
  app.post('/api/google/signout', async () => { await google.signOut(); return { ok: true }; });

  // ---- YouTube ----
  const page = (q) => (typeof q.pageToken === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(q.pageToken) ? q.pageToken : undefined);
  const bad = (reply, what) => reply.code(400).send({ error: `bad ${what}` });

  app.get('/api/home', async () => yt.home());
  app.get('/api/subscriptions', async () => ({ channels: await yt.subscriptions() }));
  app.get('/api/channel/:id', async (req, reply) => (
    CHANNEL_RE.test(req.params.id) ? yt.channel(req.params.id, page(req.query)) : bad(reply, 'channel id')));
  app.get('/api/playlists', async () => ({ playlists: await yt.playlists() }));
  app.get('/api/playlist/:id', async (req, reply) => (
    LIST_RE.test(req.params.id) ? yt.playlist(req.params.id, page(req.query)) : bad(reply, 'playlist id')));
  app.get('/api/liked', async (req) => yt.liked(page(req.query)));
  app.get('/api/search', async (req, reply) => {
    const q = String(req.query.q || '').trim();
    if (!q || q.length > 100) return bad(reply, 'search');
    return yt.search(q);
  });
  app.get('/api/video/:id', async (req, reply) => (
    ID_RE.test(req.params.id) ? { video: await yt.video(req.params.id) } : bad(reply, 'video id')));

  app.get('/api/audio/:id', async (req, reply) => {
    if (!cfg.audioEnabled) return reply.code(404).send({ error: 'audio mode is off' });
    const file = ID_RE.test(req.params.id) && downloads.file(req.params.id, 'audio');
    return file ? sendMedia(req, reply, file) : audio.handle(req, reply);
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
