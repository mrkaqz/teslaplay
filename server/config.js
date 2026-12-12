// Reads settings from environment variables.
export function loadConfig(env = process.env) {
  const cfg = {
    port: Number(env.PORT || 8080),
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || './data',
    appPassword: env.APP_PASSWORD || '',
    appSecret: env.APP_SECRET || '',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    // Secure cookies need HTTPS. Cloudflare Tunnel gives HTTPS; set COOKIE_SECURE=false only for local http testing.
    cookieSecure: env.COOKIE_SECURE !== 'false',
    ytDlpPath: env.YTDLP_PATH || 'yt-dlp',
    ffmpegPath: env.FFMPEG_PATH || 'ffmpeg',
    audioEnabled: env.AUDIO_MODE !== 'false',
    videoStreamEnabled: env.VIDEO_STREAM !== 'false',
    feedCacheMinutes: Number(env.FEED_CACHE_MINUTES || 20),
    dailyQuota: Number(env.YT_DAILY_QUOTA || 10000),
  };
  const missing = [];
  if (!cfg.appPassword) missing.push('APP_PASSWORD');
  if (!cfg.appSecret || cfg.appSecret.length < 32) missing.push('APP_SECRET (32+ chars)');
  return { cfg, missing };
}
