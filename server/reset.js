// Forgot the app password? Run this, then open the app to set a new one:
//   docker compose exec teslaplay node server/reset.js
import { ensureSecret, loadConfig } from './config.js';
import { openStore } from './db.js';

const { cfg } = loadConfig();
const store = openStore({ dataDir: cfg.dataDir, secret: ensureSecret(cfg) });
const { passwordHash, ...rest } = store.getSecret('settings') || {};
store.setSecret('settings', rest);
store.sessionClear();
store.close();
console.log(cfg.appPassword
  ? 'APP_PASSWORD is set in the environment: change it there.'
  : 'Password cleared. Open the app now and set a new one.');
