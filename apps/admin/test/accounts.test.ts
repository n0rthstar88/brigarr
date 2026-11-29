import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAccounts } from '../src/server/accounts';
import { openDb } from '../src/server/db';
import { openStore, type Store } from '../src/server/store';
import { codeAt } from '../src/server/totp';

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'brigarr-acc-'));
  const key = join(dir, 'k'); writeFileSync(key, randomBytes(32)); chmodSync(key, 0o600);
  const db = openDb(':memory:');
  const store = openStore(db, key) as Store;
  const clock = { t: Date.parse('2026-11-28T12:00:00Z') };
  return { db, store, clock, acc: createAccounts({ db, store, now: () => clock.t }) };
}

describe('admin accounts', () => {
  it('password stored only as an scrypt hash; right password signs in, wrong does not', () => {
    const w = world();
    const u = w.acc.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
    expect(u).toEqual({ id: 1, username: 'owner', role: 'owner', totp: false });
    expect(JSON.stringify(w.db.prepare('SELECT * FROM admin_users').all())).not.toContain('correct horse battery');
    expect(w.acc.verify('owner', 'correct horse battery', '192.0.2.9')).toEqual({ ok: true, user: u });
    expect(w.acc.verify('OWNER', 'correct horse battery', '192.0.2.9')).toMatchObject({ ok: true }); // names ignore case
    expect(w.acc.verify('owner', 'wrong password!!', '192.0.2.9')).toEqual({ ok: false, reason: 'wrong' });
    expect(w.acc.count()).toBe(1);
  });

  it('refuses short passwords and a second account with the same name', () => {
    const w = world();
    expect(() => w.acc.create({ username: 'owner', password: 'short', role: 'owner' })).toThrow('at least 10 characters');
    w.acc.create({ username: 'owner', password: 'long enough pw', role: 'owner' });
    expect(() => w.acc.create({ username: 'Owner', password: 'long enough pw', role: 'admin' })).toThrow('already taken');
  });

  it('6th bad try in 15 minutes locks that name for 15 minutes, even with the right password', () => {
    const w = world();
    w.acc.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
    for (let i = 0; i < 5; i++) w.acc.verify('owner', 'nope nope nope', '192.0.2.9');
    expect(w.acc.verify('owner', 'correct horse battery', '192.0.2.9')).toEqual({ ok: false, reason: 'locked' });
    w.clock.t += 15 * 60_000 + 1;
    expect(w.acc.verify('owner', 'correct horse battery', '192.0.2.9')).toMatchObject({ ok: true });
  });

  it('too many bad tries from one address locks that address across names', () => {
    const w = world();
    w.acc.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
    for (const n of ['a', 'b', 'c', 'd', 'e']) w.acc.verify(n, 'whatever pw', '192.0.2.66');
    expect(w.acc.verify('owner', 'correct horse battery', '192.0.2.66')).toEqual({ ok: false, reason: 'locked' });
    expect(w.acc.verify('owner', 'correct horse battery', '192.0.2.9')).toMatchObject({ ok: true });
  });

  it('authenticator: secret kept encrypted in the store, code checked, recovery code works once', () => {
    const w = world();
    const u = w.acc.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const recovery = w.acc.setTotp(u.id, secret);
    expect(recovery).toHaveLength(8);
    expect(w.acc.list()[0]!.totp).toBe(true);
    expect(JSON.stringify(w.db.prepare('SELECT * FROM admin_users').all())).not.toContain(secret);
    expect(w.store.isSecret(`ACCOUNT_${u.id}_TOTP_SECRET`)).toBe(true);
    expect(w.acc.checkCode(u.id, codeAt(secret, w.clock.t / 1000))).toBe(true);
    expect(w.acc.checkCode(u.id, '000000')).toBe(false);
    expect(w.acc.checkCode(u.id, recovery[0]!)).toBe(true);
    expect(w.acc.checkCode(u.id, recovery[0]!)).toBe(false);
    w.acc.setTotp(u.id, null);
    expect(w.acc.list()[0]!.totp).toBe(false);
  });

  it('review I2: wrong sign-in codes count toward the lockout; a used code is not taken twice', () => {
    const w = world();
    const u = w.acc.create({ username: 'owner', password: 'correct horse battery', role: 'owner' });
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    w.acc.setTotp(u.id, secret);
    const right = codeAt(secret, w.clock.t / 1000);
    expect(w.acc.signInCode(u.id, right, '192.0.2.9')).toEqual({ ok: true });
    expect(w.acc.signInCode(u.id, right, '192.0.2.9')).toEqual({ ok: false, reason: 'wrong' }); // replay
    for (let i = 0; i < 3; i++) expect(w.acc.signInCode(u.id, '000001', '192.0.2.9')).toEqual({ ok: false, reason: 'wrong' });
    expect(w.acc.signInCode(u.id, '000002', '192.0.2.9')).toEqual({ ok: false, reason: 'locked' }); // 5th wrong try
    w.clock.t += 30_000;
    expect(w.acc.signInCode(u.id, codeAt(secret, w.clock.t / 1000), '198.51.100.4')).toEqual({ ok: false, reason: 'locked' }); // by name
    expect(w.acc.verify('owner', 'correct horse battery', '198.51.100.4')).toEqual({ ok: false, reason: 'locked' }); // password too
    w.clock.t += 16 * 60_000;
    expect(w.acc.signInCode(u.id, codeAt(secret, w.clock.t / 1000), '192.0.2.9')).toEqual({ ok: true });
  });
});
