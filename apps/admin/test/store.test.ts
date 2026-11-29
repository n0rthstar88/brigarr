import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { openStore, SECRET_SETTINGS, type Store } from '../src/server/store';
import { james } from './helpers';

function keyFile(bytes = 32, mode = 0o600): string {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-key-'));
  const f = join(dir, 'store.key');
  writeFileSync(f, randomBytes(bytes));
  chmodSync(f, mode);
  return f;
}

function open(): { db: ReturnType<typeof openDb>; store: Store; key: string } {
  const db = openDb(':memory:');
  const key = keyFile();
  const s = openStore(db, key);
  if (s.locked) throw new Error(s.reason);
  return { db, store: s, key };
}

describe('settings store', () => {
  it('round-trips plain and secret values', () => {
    const { store } = open();
    store.set('SONARR_URL', 'http://192.0.2.10:8989', james);
    store.set('SONARR_API_KEY', 'sonarr-key-1234567890', james);
    expect(store.get('SONARR_URL')).toBe('http://192.0.2.10:8989');
    expect(store.get('SONARR_API_KEY')).toBe('sonarr-key-1234567890');
    expect(store.isSecret('SONARR_API_KEY')).toBe(true);
    expect(store.isSecret('SONARR_URL')).toBe(false);
    expect(store.names().sort()).toEqual(['SONARR_API_KEY', 'SONARR_URL']);
    expect(store.snapshot()).toEqual({ SONARR_URL: 'http://192.0.2.10:8989', SONARR_API_KEY: 'sonarr-key-1234567890' });
  });

  it('secret values are not readable in the db file', () => {
    const { db, store } = open();
    store.set('JELLYFIN_API_KEY', 'jf-secret-abcdef', james);
    const raw = (db.prepare("SELECT value, secret FROM store WHERE name = 'JELLYFIN_API_KEY'").get() as { value: string; secret: number });
    expect(raw.secret).toBe(1);
    expect(raw.value).not.toContain('jf-secret-abcdef');
  });

  it('a value moved to another name fails to decrypt', () => {
    const { db, store, key } = open();
    store.set('SONARR_API_KEY', 'sonarr-key-1234567890', james);
    store.set('TMDB_TOKEN', 'tmdb-token-1234567890', james);
    db.prepare("UPDATE store SET name = 'RADARR_API_KEY' WHERE name = 'SONARR_API_KEY'").run();
    const again = openStore(db, key);
    if (again.locked) throw new Error('locked');
    expect(() => again.get('RADARR_API_KEY')).toThrow(/cannot be read/);
  });

  it('review minor: a key that doesn\u2019t open the stored secrets → locked with a reason (no crash-loop at start)', () => {
    const { db, store } = open();
    store.set('SONARR_API_KEY', 'sonarr-key-1234567890', james);
    const other = openStore(db, keyFile());
    expect(other).toEqual({ locked: true, reason: 'The store key file doesn’t open the stored settings (a different key?). Put the original key back.' });
  });

  it('missing key file → locked with reason naming the path, store untouched', () => {
    const { db, store } = open();
    store.set('SONARR_URL', 'http://x', james);
    const s = openStore(db, '/nowhere/store.key');
    expect(s).toEqual({ locked: true, reason: 'The store key file /nowhere/store.key is missing.' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM store').get() as { n: number }).n).toBe(1);
  });

  it('key file shorter than 32 bytes, or readable by others → locked', () => {
    const db = openDb(':memory:');
    const short = keyFile(16);
    expect(openStore(db, short)).toEqual({ locked: true, reason: `The store key file ${short} is too short (needs 32 bytes).` });
    const open644 = keyFile(32, 0o644);
    expect(openStore(db, open644)).toEqual({ locked: true, reason: `The store key file ${open644} is readable by others (chmod 600 it).` });
  });

  it('set(null) deletes', () => {
    const { store } = open();
    store.set('TZ', 'Europe/Oslo', james);
    store.set('TZ', null, james);
    expect(store.get('TZ')).toBeUndefined();
    expect(store.names()).toEqual([]);
  });

  it('every set writes a change_log row with the name and "secret" instead of the value', () => {
    const { db, store } = open();
    store.set('TMDB_TOKEN', 'tmdb-very-secret-token', james);
    store.set('TZ', 'Europe/Oslo', james);
    const rows = db.prepare("SELECT action, target, after_json FROM change_log WHERE action = 'store:set' ORDER BY id").all() as { target: string; after_json: string }[];
    expect(rows.map((r) => r.target)).toEqual(['store:TMDB_TOKEN', 'store:TZ']);
    expect(rows[0]!.after_json).toBe('"secret"');
    expect(rows[1]!.after_json).toBe('"Europe/Oslo"');
    expect(JSON.stringify(rows)).not.toContain('tmdb-very-secret-token');
  });

  it('knows the secret names', () => {
    for (const n of ['SONARR_API_KEY', 'HOOK_TOKEN', 'SMTP_PASSWORD', 'OIDC_CLIENT_SECRET', 'SESSION_KEY', 'GUEST_SESSION_KEY', 'DISCORD_WEBHOOK_URL', 'DISCORD_BOT_TOKEN']) {
      expect(SECRET_SETTINGS.has(n), n).toBe(true);
    }
    expect(SECRET_SETTINGS.has('SONARR_URL')).toBe(false);
  });
});
