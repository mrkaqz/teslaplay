import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ensureSecret, loadConfig } from './config.js';
import { openStore } from './db.js';
import { buildApp } from './app.js';
import { createDebugLog } from './debuglog.js';
import { applyPasswordReset, clearOldPassword } from './settings.js';

const { cfg, errors } = loadConfig();
if (errors.length) {
  console.error(errors.join('; '));
  process.exit(1);
}
const store = openStore({ dataDir: cfg.dataDir, secret: ensureSecret(cfg) });
setInterval(() => store.purge(), 60 * 60_000).unref();
if (applyPasswordReset(store, cfg.resetPassword)) console.log('PIN cleared by the reset_password option: open the app to set a new one.');
if (clearOldPassword(store)) console.log('The old text password was cleared: open the app to set a PIN.');

const here = dirname(fileURLToPath(import.meta.url));
const debug = createDebugLog({ echo: (line) => console.log(line) });
debug.add(`TeslaPlay ${process.env.APP_VERSION || 'dev'} starting, video cache ${cfg.videoCacheMb} MB`);
for (const [name, bin, args] of [['yt-dlp', cfg.ytDlpPath, ['--version']], ['ffmpeg', cfg.ffmpegPath, ['-version']]]) {
  execFile(bin, args, { timeout: 30_000 }, (err, stdout) => {
    debug.add(`${name}: ${err ? `not usable (${err.message})` : stdout.split('\n')[0].trim()}`);
  });
}
const app = await buildApp({ cfg, store, debug, staticDir: join(here, '..', 'web', 'dist') });

const stop = async () => { await app.close(); store.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

await app.listen({ port: cfg.port, host: cfg.host });
debug.add(`listening on port ${cfg.port}`);
