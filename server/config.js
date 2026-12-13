import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Home Assistant writes the add-on's options here. There is no such file under plain Docker.
function addonOptions(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'options.json'), 'utf8')) || {};
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`could not read add-on options: ${e.message}`);
    return {};
  }
}

// Reads settings from environment variables. All of them are optional: the setup page
// stores the password and Google client on disk, and a value set here overrides it.
export function loadConfig(env = process.env) {
  const options = addonOptions(env.DATA_DIR || './data');
  const cfg = {
    port: Number(env.PORT || 7540),
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || './data',
    appPassword: env.APP_PASSWORD || '',
    appSecret: env.APP_SECRET || '',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    // undefined = follow the request: Secure over HTTPS (the tunnel), not over plain HTTP on the LAN.
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE !== 'false' : undefined,
    ytDlpPath: env.YTDLP_PATH || 'yt-dlp',
    ffmpegPath: env.FFMPEG_PATH || 'ffmpeg',
    audioEnabled: env.AUDIO_MODE !== 'false',
    videoStreamEnabled: env.VIDEO_STREAM !== 'false',
    fromEnv: { audio: !!env.AUDIO_MODE, video: !!env.VIDEO_STREAM },
    videoQuality: 720, // changed on the Settings page
    bufferSec: 60, // likewise
    videoCacheMb: Number(env.VIDEO_CACHE_MB || options.video_cache_mb || 5000),
    resetPassword: options.reset_password === true,
    feedCacheMinutes: Number(env.FEED_CACHE_MINUTES || 20),
    dailyQuota: Number(env.YT_DAILY_QUOTA || 10000),
  };
  const errors = [];
  if (cfg.appPassword && !/^\d{4,10}$/.test(cfg.appPassword)) errors.push('APP_PASSWORD must be a PIN of 4 to 10 digits (or leave it unset)');
  if (cfg.appSecret && cfg.appSecret.length < 32) errors.push('APP_SECRET must be 32+ characters (or leave it unset)');
  return { cfg, errors };
}

// The key that encrypts stored data and signs cookies: APP_SECRET, else generated once and kept in the data folder.
export function ensureSecret(cfg) {
  if (cfg.appSecret) return cfg.appSecret;
  mkdirSync(cfg.dataDir, { recursive: true });
  const file = join(cfg.dataDir, 'secret.key');
  try {
    writeFileSync(file, randomBytes(48).toString('base64'), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  cfg.appSecret = readFileSync(file, 'utf8').trim();
  if (cfg.appSecret.length < 32) throw new Error(`${file} is damaged; delete it to make a new one`);
  return cfg.appSecret;
}
