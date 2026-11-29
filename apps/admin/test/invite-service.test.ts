import { INVALID_INVITE, NAME_TAKEN, type NewInviteBody } from '@brigarr/contracts';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { createInviteService, DEFAULT_HOUSE_RULES } from '../src/server/invite-service';

const WHO = { sub: 'admin-sub', name: 'Admin' };
const body = (o: Partial<NewInviteBody> = {}): NewInviteBody => ({ kind: 'regular', note: '', days: 7, uses: 1, ...o });

function world(o: { mode?: 'off' | 'test' | 'on'; existing?: string[]; kids?: string[]; failPolicy?: boolean; failRemove?: boolean; slowCreate?: boolean; lostAnswer?: boolean } = {}) {
  const db = openDb(':memory:');
  const calls: string[] = [];
  let n = 0;
  const names = new Set((o.existing ?? []).map((x) => x.toLowerCase()));
  const policies: Record<string, Record<string, unknown>> = {};
  const accounts = {
    nameTaken: async (name: string) => names.has(name.toLowerCase()),
    kidsLibraryIds: async () => o.kids ?? ['k1', 'k2'],
    create: async (name: string) => {
      calls.push(`create ${name}`);
      if (o.slowCreate) await new Promise((r) => setTimeout(r, 20));
      names.add(name.toLowerCase());
      n++;
      if (o.lostAnswer) throw Object.assign(new Error('unreachable'), { name: 'ClientError' });
      return { id: `a${n}`, policy: { AuthenticationProviderId: 'p', IsAdministrator: false, EnableAllFolders: true } };
    },
    setPolicy: async (id: string, p: Record<string, unknown>) => {
      calls.push(`policy ${id}`);
      if (o.failPolicy) throw new Error('down');
      policies[id] = p;
    },
    claimByName: async (name: string) => { calls.push(`claim ${name}`); return names.has(name.toLowerCase()) ? `a${n}` : null; },
    remove: async (id: string) => {
      calls.push(`remove ${id}`);
      if (o.failRemove) throw new Error('down');
    },
  };
  let clock = new Date('2026-11-26T12:00:00.000Z');
  const svc = createInviteService({
    db, accounts, mode: o.mode ?? 'on', kidsLibraries: ['Kids Movies', 'Kids Shows'], siteUrl: 'https://guest.example/',
    ownerName: async () => 'Pat', now: () => clock,
  });
  const codeOf = (link: string) => link.split('/join/')[1]!;
  return { db, svc, calls, policies, codeOf, tick: (ms: number) => { clock = new Date(clock.getTime() + ms); } };
}

describe('invite service', () => {
  it('create stores only a hash and returns the link once', async () => {
    const w = world();
    const a = await w.svc.create(body({ note: "Mom's TV" }), WHO);
    expect(a.link.startsWith('https://guest.example/join/')).toBe(true);
    const code = w.codeOf(a.link);
    expect(code.length).toBeGreaterThanOrEqual(40);
    expect(JSON.stringify(w.svc.list())).not.toContain(code);
    expect(JSON.stringify(w.db.prepare('SELECT * FROM invites').all())).not.toContain(code);
    expect(w.svc.list()[0]).toMatchObject({ note: "Mom's TV", status: 'open', usesLeft: 1, kind: 'regular' });
  });

  it('check: open → ok; expired, used up, revoked, unknown → not ok', async () => {
    const w = world();
    const open = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(w.svc.check(open)).toEqual({ ok: true, kind: 'regular' });
    expect(w.svc.check('x'.repeat(43))).toEqual({ ok: false });
    const rev = await w.svc.create(body(), WHO);
    w.svc.revoke(rev.invite.id, WHO);
    expect(w.svc.check(w.codeOf(rev.link))).toEqual({ ok: false });
    expect(w.svc.list().find((i) => i.id === rev.invite.id)!.status).toBe('revoked');
    const used = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(await w.svc.accept({ code: used, username: 'sam', password: 'long enough pw' })).toMatchObject({ ok: true });
    expect(w.svc.check(used)).toEqual({ ok: false });
    w.tick(8 * 86_400_000);
    expect(w.svc.check(open)).toEqual({ ok: false });
    expect(w.svc.list().find((i) => i.status === 'expired')).toBeTruthy();
  });

  it('accept makes the account with the regular policy', async () => {
    const w = world();
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(await w.svc.accept({ code, username: 'sam', password: 'long enough pw' })).toEqual({ ok: true, username: 'sam' });
    expect(w.policies.a1).toMatchObject({ IsAdministrator: false, EnableAllFolders: true, EnableLiveTvAccess: false, EnableLiveTvManagement: false, EnableContentDeletion: false, EnableRemoteAccess: true, AuthenticationProviderId: 'p' });
    expect(w.policies.a1).not.toHaveProperty('MaxParentalRating');
    expect(w.svc.list()[0]).toMatchObject({ usedBy: ['sam'], status: 'used-up', usesLeft: 0 });
  });

  it('kid invite gets only the kids libraries', async () => {
    const w = world();
    const code = w.codeOf((await w.svc.create(body({ kind: 'kid' }), WHO)).link);
    await w.svc.accept({ code, username: 'kiddo', password: 'long enough pw' });
    expect(w.policies.a1).toMatchObject({ EnableAllFolders: false, EnabledFolders: ['k1', 'k2'], EnableLiveTvAccess: false, EnableAllChannels: false, EnabledChannels: [] });
  });

  it('kid invite needs a kids library', async () => {
    const w = world({ kids: [] });
    await expect(w.svc.create(body({ kind: 'kid' }), WHO)).rejects.toThrow('No Kids library found');
  });

  it('name check ignores case', async () => {
    const w = world({ existing: ['Sam'] });
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(await w.svc.accept({ code, username: 'sam', password: 'long enough pw' })).toEqual({ ok: false, status: 409, error: NAME_TAKEN });
    expect(w.calls.filter((c) => c.startsWith('create'))).toHaveLength(0);
  });

  it('bad username or password is refused before anything is made', async () => {
    const w = world();
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(await w.svc.accept({ code, username: 'a b', password: 'long enough pw' })).toMatchObject({ ok: false, status: 400 });
    expect(await w.svc.accept({ code, username: 'sam', password: 'short' })).toMatchObject({ ok: false, status: 400 });
    expect(w.calls).toHaveLength(0);
  });

  it('test mode refuses names without brigarr-test-; off mode makes nothing', async () => {
    const t = world({ mode: 'test' });
    const code = t.codeOf((await t.svc.create(body(), WHO)).link);
    expect(await t.svc.accept({ code, username: 'sam', password: 'long enough pw' })).toMatchObject({ ok: false, status: 400 });
    expect(await t.svc.accept({ code, username: 'Brigarr-Test-Sam', password: 'long enough pw' })).toMatchObject({ ok: true });
    const off = world({ mode: 'off' });
    await expect(off.svc.create(body(), WHO)).rejects.toThrow('Invites are switched off');
    expect(await off.svc.accept({ code: 'x'.repeat(43), username: 'sam', password: 'long enough pw' })).toMatchObject({ ok: false, status: 503 });
  });

  it('an unusable code gets the plain message', async () => {
    const w = world();
    expect(await w.svc.accept({ code: 'y'.repeat(43), username: 'sam', password: 'long enough pw' })).toEqual({ ok: false, status: 410, error: INVALID_INVITE });
  });

  it('roll back: policy fails → user deleted, use not taken', async () => {
    const w = world({ failPolicy: true });
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(await w.svc.accept({ code, username: 'sam', password: 'long enough pw' })).toMatchObject({ ok: false, status: 503 });
    expect(w.calls).toEqual(['create sam', 'policy a1', 'remove a1']);
    expect(w.svc.check(code)).toEqual({ ok: true, kind: 'regular' });
    expect(w.svc.pendingAlerts()).toHaveLength(0);
  });

  it('orphan: policy and delete fail → orphan row, use not taken, alert pending', async () => {
    const w = world({ failPolicy: true, failRemove: true });
    const code = w.codeOf((await w.svc.create(body({ note: 'Tv' }), WHO)).link);
    expect(await w.svc.accept({ code, username: 'sam', password: 'long enough pw' })).toMatchObject({ ok: false, status: 503 });
    expect(w.db.prepare("SELECT status FROM invite_accounts WHERE username = 'sam'").get()).toEqual({ status: 'orphan' });
    expect(w.svc.check(code)).toEqual({ ok: true, kind: 'regular' });
    const alerts = w.svc.pendingAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.content).toContain("couldn't finish or undo it");
  });

  it('create answer lost but the user exists → removed, use not taken', async () => {
    const w = world({ lostAnswer: true });
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    expect(await w.svc.accept({ code, username: 'sam', password: 'long enough pw' })).toMatchObject({ ok: false, status: 503 });
    expect(w.calls).toEqual(['create sam', 'claim sam', 'remove a1']);
    expect(w.svc.check(code)).toEqual({ ok: true, kind: 'regular' });
  });

  it('create answer lost and remove fails → orphan + alert', async () => {
    const w = world({ lostAnswer: true, failRemove: true });
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    await w.svc.accept({ code, username: 'sam', password: 'long enough pw' });
    expect(w.db.prepare("SELECT status FROM invite_accounts WHERE username = 'sam'").get()).toEqual({ status: 'orphan' });
    expect(w.svc.pendingAlerts()).toHaveLength(1);
  });

  it('accept is one at a time; the last use is taken once', async () => {
    const w = world({ slowCreate: true });
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    const [a, b] = await Promise.all([
      w.svc.accept({ code, username: 'sam', password: 'long enough pw' }),
      w.svc.accept({ code, username: 'kim', password: 'long enough pw' }),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((x) => !x.ok)).toEqual({ ok: false, status: 410, error: INVALID_INVITE });
    expect(w.calls.filter((c) => c.startsWith('create'))).toHaveLength(1);
  });

  it('no person_settings row is written', async () => {
    const w = world();
    w.db.exec('CREATE TABLE IF NOT EXISTS person_settings (jellyfin_id TEXT PRIMARY KEY, json TEXT NOT NULL)');
    const code = w.codeOf((await w.svc.create(body(), WHO)).link);
    await w.svc.accept({ code, username: 'sam', password: 'long enough pw' });
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM person_settings').get()).toEqual({ n: 0 });
  });

  it('change log gets invites.create / invites.use / invites.revoke without the code or password', async () => {
    const w = world();
    const a = await w.svc.create(body(), WHO);
    const code = w.codeOf(a.link);
    await w.svc.accept({ code, username: 'sam', password: 'long enough pw' });
    const b = await w.svc.create(body(), WHO);
    w.svc.revoke(b.invite.id, WHO);
    const log = w.db.prepare('SELECT action, who_name FROM change_log ORDER BY id').all();
    expect(log).toEqual([
      { action: 'invites.create', who_name: 'Admin' }, { action: 'invites.use', who_name: 'sam' },
      { action: 'invites.create', who_name: 'Admin' }, { action: 'invites.revoke', who_name: 'Admin' },
    ]);
    const all = JSON.stringify(w.db.prepare('SELECT * FROM change_log').all());
    expect(all).not.toContain(code);
    expect(all).not.toContain('long enough pw');
  });

  it('revoke of an unknown invite is not found', () => {
    const w = world();
    expect(() => w.svc.revoke(99, WHO)).toThrow('not found');
  });

  it('removeTestAccounts deletes only brigarr-test- rows from invite_accounts and marks them removed', async () => {
    const w = world({ mode: 'test' });
    const c1 = w.codeOf((await w.svc.create(body(), WHO)).link);
    await w.svc.accept({ code: c1, username: 'brigarr-test-regular', password: 'long enough pw' });
    w.db.prepare("INSERT INTO invite_accounts (jellyfin_id, username, invite_id, made_at, status) VALUES ('ff', 'realperson', 1, '', 'ok')").run();
    expect(await w.svc.removeTestAccounts(WHO)).toEqual({ removed: 1, failed: 0 });
    expect(w.calls).toContain('remove a1');
    expect(w.calls).not.toContain('remove ff');
    expect(w.db.prepare("SELECT status FROM invite_accounts WHERE username = 'brigarr-test-regular'").get()).toEqual({ status: 'removed' });
    const on = world({ mode: 'on' });
    await expect(on.svc.removeTestAccounts(WHO)).rejects.toThrow();
  });

  it("house rules default has the owner's name; setHouseRules caps at 2000", async () => {
    const w = world();
    expect(DEFAULT_HOUSE_RULES).toContain('{owner}');
    const g = await w.svc.guideInfo('regular');
    expect(g).toMatchObject({ ownerName: 'Pat', kind: 'regular' });
    expect(g.houseRules).toContain('Pat');
    expect(g.houseRules).not.toContain('{owner}');
    w.svc.setHouseRules('Be nice to {owner}.', WHO);
    expect((await w.svc.guideInfo('kid')).houseRules).toBe('Be nice to Pat.');
    expect(() => w.svc.setHouseRules('x'.repeat(2001), WHO)).toThrow();
  });

  it('pendingAlerts posts each new account once', async () => {
    const w = world();
    const code = w.codeOf((await w.svc.create(body({ kind: 'kid', note: 'Grandma' }), WHO)).link);
    await w.svc.accept({ code, username: 'kiddo', password: 'long enough pw' });
    const a = w.svc.pendingAlerts();
    expect(a).toHaveLength(1);
    expect(a[0]!.content).toContain('New account: **kiddo** (Kid) from invite *Grandma*');
    w.svc.markAlerted(a[0]!.key);
    expect(w.svc.pendingAlerts()).toHaveLength(0);
  });
});
