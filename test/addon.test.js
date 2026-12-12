import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../server/config.js';
import { applyPasswordReset, createSettings } from '../server/settings.js';
import { clock, makeCfg, store } from './helpers.js';

let dir;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });
const withOptions = (options) => {
  dir = mkdtempSync(join(tmpdir(), 'tp-addon-'));
  writeFileSync(join(dir, 'options.json'), JSON.stringify(options));
  return { DATA_DIR: dir };
};

describe('Home Assistant add-on', () => {
  it('reads its options, with environment variables winning', () => {
    const env = withOptions({ video_cache_mb: 750, reset_password: true });
    expect(loadConfig(env).cfg).toMatchObject({ videoCacheMb: 750, resetPassword: true });
    expect(loadConfig({ ...env, VIDEO_CACHE_MB: '900' }).cfg.videoCacheMb).toBe(900);
    expect(loadConfig({ DATA_DIR: join(dir, 'none') }).cfg).toMatchObject({ videoCacheMb: 5000, resetPassword: false });
  });

  it('resets the password once per switching the option on', () => {
    const s = store(clock().now);
    const settings = createSettings({ cfg: { ...makeCfg(), appPassword: '' }, store: s });
    settings.save({ password: 'first-password', googleClientId: 'kept' });
    expect(applyPasswordReset(s, false)).toBe(false);
    expect(applyPasswordReset(s, true)).toBe(true);
    expect(settings.setupRequired()).toBe(true);
    expect(s.getSecret('settings')).toBeTruthy();

    settings.save({ password: 'second-password' });
    expect(applyPasswordReset(s, true)).toBe(false); // left on across a restart
    expect(settings.checkPassword('second-password')).toBe(true);
    applyPasswordReset(s, false);
    expect(applyPasswordReset(s, true)).toBe(true);
  });

  it('declares a version and both architectures', () => {
    const yaml = readFileSync(new URL('../teslaplay/config.yaml', import.meta.url), 'utf8');
    expect(yaml).toMatch(/^version: "\d+\.\d+\.\d+"$/m);
    expect(yaml).toMatch(/- aarch64\r?\n\s+- amd64/);
    expect(readFileSync(new URL('../teslaplay/CHANGELOG.md', import.meta.url), 'utf8')).toContain(`## ${yaml.match(/^version: "(.*)"$/m)[1]}`);
  });
});
