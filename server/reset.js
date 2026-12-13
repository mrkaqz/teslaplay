// Forgot the PIN, or banned for wrong PINs? Run this, then open the app to set a new PIN:
//   docker compose exec teslaplay node server/reset.js
import { ensureSecret, loadConfig } from './config.js';
import { openStore } from './db.js';
import { clearPassword } from './settings.js';

// "docker exec" starts as root: write the files as the app's own user.
if (process.getuid?.() === 0) {
  process.setgid('node');
  process.setuid('node');
}

const { cfg } = loadConfig();
const store = openStore({ dataDir: cfg.dataDir, secret: ensureSecret(cfg) });
clearPassword(store);
store.cacheDeletePrefix('lock:'); // wrong-PIN lockouts and bans
store.close();
console.log(cfg.appPassword
  ? 'APP_PASSWORD is set in the environment: change it there. Wrong-PIN bans are cleared.'
  : 'PIN and wrong-PIN bans cleared. Open the app now and set a new PIN.');
