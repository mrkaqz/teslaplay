import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './config.js';
import { openStore } from './db.js';
import { buildApp } from './app.js';

const { cfg, missing } = loadConfig();
if (missing.length) {
  console.error(`Missing settings: ${missing.join(', ')}. See .env.example`);
  process.exit(1);
}
const store = openStore({ dataDir: cfg.dataDir, secret: cfg.appSecret });
setInterval(() => store.purge(), 60 * 60_000).unref();

const here = dirname(fileURLToPath(import.meta.url));
const app = await buildApp({ cfg, store, staticDir: join(here, '..', 'web', 'dist') });

const stop = async () => { await app.close(); store.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

await app.listen({ port: cfg.port, host: cfg.host });
