import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { encrypt, decrypt } from './crypto.js';

export function openStore({ dataDir, secret, now = () => Date.now() }) {
  let db;
  if (dataDir === ':memory:') db = new DatabaseSync(':memory:');
  else {
    mkdirSync(dataDir, { recursive: true });
    db = new DatabaseSync(join(dataDir, 'teslaplay.db'));
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS secrets (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS quota (day TEXT PRIMARY KEY, used INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, exp INTEGER NOT NULL);
  `);
  const q = {
    secGet: db.prepare('SELECT v FROM secrets WHERE k = ?'),
    secSet: db.prepare('INSERT INTO secrets (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    secDel: db.prepare('DELETE FROM secrets WHERE k = ?'),
    cGet: db.prepare('SELECT v, exp FROM cache WHERE k = ?'),
    cSet: db.prepare('INSERT INTO cache (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp'),
    cClear: db.prepare('DELETE FROM cache'),
    cDelPrefix: db.prepare('DELETE FROM cache WHERE substr(k, 1, ?) = ?'),
    cPurge: db.prepare('DELETE FROM cache WHERE exp < ?'),
    qGet: db.prepare('SELECT used FROM quota WHERE day = ?'),
    qAdd: db.prepare('INSERT INTO quota (day, used) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET used = used + excluded.used'),
    sAdd: db.prepare('INSERT INTO sessions (id, exp) VALUES (?, ?)'),
    sGet: db.prepare('SELECT exp FROM sessions WHERE id = ?'),
    sDel: db.prepare('DELETE FROM sessions WHERE id = ?'),
    sTouch: db.prepare('UPDATE sessions SET exp = ? WHERE id = ?'),
    sClear: db.prepare('DELETE FROM sessions'),
    sPurge: db.prepare('DELETE FROM sessions WHERE exp < ?'),
  };
  // YouTube quota resets at midnight Pacific time.
  const quotaDay = () => new Date(now()).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

  return {
    getSecret(k) {
      const row = q.secGet.get(k);
      if (!row) return null;
      // A value written with another key (APP_SECRET changed) counts as absent.
      try { return JSON.parse(decrypt(secret, row.v)); } catch { return null; }
    },
    setSecret(k, value) { q.secSet.run(k, encrypt(secret, JSON.stringify(value))); },
    deleteSecret(k) { q.secDel.run(k); },
    cacheGet(k) {
      const row = q.cGet.get(k);
      return row && row.exp > now() ? JSON.parse(row.v) : null;
    },
    cacheSet(k, value, ttlMs) { q.cSet.run(k, JSON.stringify(value), now() + ttlMs); },
    cacheClear() { q.cClear.run(); },
    cacheDeletePrefix(prefix) { q.cDelPrefix.run(prefix.length, prefix); },
    purge() { q.cPurge.run(now()); q.sPurge.run(now()); },
    quotaUsed() { return q.qGet.get(quotaDay())?.used ?? 0; },
    quotaAdd(units) { q.qAdd.run(quotaDay(), units); },
    sessionAdd(id, exp) { q.sAdd.run(id, exp); },
    sessionValid(id) { const r = q.sGet.get(id); return !!r && r.exp > now(); },
    sessionDelete(id) { q.sDel.run(id); },
    sessionExp(id) { return q.sGet.get(id)?.exp || 0; },
    sessionTouch(id, exp) { q.sTouch.run(exp, id); },
    sessionClear() { q.sClear.run(); },
    close() { db.close(); },
  };
}
