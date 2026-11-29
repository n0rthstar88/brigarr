import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOWED_720, BRIGARR_FORMATS, BRIGARR_PROFILE_NAME, CUTOFF_GROUP } from '@brigarr/contracts';
import type { QualityProfile } from '@brigarr/clients';
import { describe, expect, it } from 'vitest';
import { BadRequestError } from '../src/server/classification-service';
import { buildProfile, planQuality, toFormat, type QualityState } from '../src/server/quality-plan';

import { applied, fmtSchema, formatIds as ids, json, schemaOf, stock, type App } from './plan-states';

const sonarrTitles = new Map([[4, 139], [6, 20], [1, 1]]);

describe('buildProfile', () => {
  for (const app of ['sonarr', 'radarr'] as const) {
    it(`builds the ${app} profile`, () => {
      const p = buildProfile(app, schemaOf(app), ids({ 'My 4K': 9 }));
      const items = p.items as Array<Record<string, any>>;
      const allowed = items.filter((i) => i.allowed);
      expect(allowed.flatMap((i) => (i.quality ? [i.quality.name] : i.items.map((x: any) => x.quality.name)))).toEqual([
        ...ALLOWED_720, ...CUTOFF_GROUP.qualities,
      ]);
      expect(allowed).toHaveLength(5);
      expect(items.filter((i) => i.quality && i.allowed)).toHaveLength(4);
      const group = items.at(-1)!;
      expect(group).toMatchObject({ id: 1000, name: BRIGARR_PROFILE_NAME });
      expect(p.cutoff).toBe(1000);
      expect(group.items.map((x: any) => x.quality.name)).toEqual(CUTOFF_GROUP.qualities);
      expect(items.slice(0, -1).filter((i) => !i.allowed).every((i) => i.quality)).toBe(true);
      // The never-list, checked on the built profile itself: each one is present and allowed: false.
      // Sonarr has no BR-DISK; the remuxes are named differently in each app.
      const never = ['HDTV-2160p', 'WEBRip-2160p', 'WEBDL-2160p', 'Bluray-2160p', 'Raw-HD',
        ...(app === 'sonarr' ? ['Bluray-1080p Remux', 'Bluray-2160p Remux'] : ['Remux-1080p', 'Remux-2160p', 'BR-DISK'])];
      for (const name of never) {
        const found = items.filter((i) => i.quality?.name === name);
        expect(found, name).toHaveLength(1);
        expect(found[0]!.allowed, name).toBe(false);
      }
      expect(p.formatItems.filter((f) => f.score !== 0).map((f) => f.score).sort((a, b) => b - a)).toEqual([100, 90, 10, -10000]);
      expect(p.formatItems.find((f) => f.format === 9)?.score).toBe(0);
      expect(p).toMatchObject({ upgradeAllowed: true, minFormatScore: 0, cutoffFormatScore: 10, minUpgradeFormatScore: 1 });
      if (app === 'radarr') expect(p.language).toEqual({ id: -1, name: 'Any' });
      else expect(p.language).toBeUndefined();
    });
  }

  it('puts not-allowed qualities first in schema order', () => {
    const p = buildProfile('sonarr', schemaOf('sonarr'), ids());
    const names = (p.items as any[]).slice(0, 3).map((i) => i.quality.name);
    expect(names).toEqual(['Unknown', 'SDTV', 'WEBRip-480p']);
  });

  it('throws for a quality the app lacks', () => {
    const s = schemaOf('sonarr');
    s.items = (s.items as any[]).map((i) => (i.name === 'WEB 720p' ? { ...i, items: i.items.filter((x: any) => x.quality.name !== 'WEBDL-720p') } : i));
    expect(() => buildProfile('sonarr', s, ids())).toThrow(BadRequestError);
    expect(() => buildProfile('sonarr', s, ids())).toThrow('Sonarr has no quality named WEBDL-720p.');
  });
});

describe('toFormat', () => {
  it('fills the specs from the schema templates', () => {
    const f = toFormat('radarr', BRIGARR_FORMATS[3]!, fmtSchema('radarr'));
    expect(f.name).toBe('Brigarr: Other language');
    const specs = f.specifications as any[];
    expect(specs.map((s) => [s.implementation, s.negate, s.required])).toEqual([
      ['LanguageSpecification', true, true], ['LanguageSpecification', true, true], ['ReleaseTitleSpecification', true, true],
    ]);
    const val = (s: any, n: string) => s.fields.find((x: any) => x.name === n).value;
    expect(specs.map((s) => val(s, 'value'))).toEqual([1, -2, BRIGARR_FORMATS[3]!.specs[2]!.value]);
    expect(val(specs[0], 'exceptLanguage')).toBe(false);
  });
});

describe('planQuality', () => {
  it('creates four formats then the profile, for both apps', () => {
    for (const app of ['sonarr', 'radarr'] as const) {
      const r = planQuality(app, stock(app), { assignProfile: false });
      expect(r.changes.map((c) => c.action)).toEqual(['create-format', 'create-format', 'create-format', 'create-format', 'create-profile']);
      expect(r.changes.every((c) => c.target === app && c.blockedBy === null)).toBe(true);
      expect(r.differences.length).toBeGreaterThan(0);
    }
  });

  it('is deterministic and sorts formats by id', () => {
    const a = planQuality('sonarr', stock('sonarr'), { assignProfile: true });
    expect(planQuality('sonarr', stock('sonarr'), { assignProfile: true })).toEqual(a);
    const fmts = a.changes.filter((c) => c.action === 'create-format').map((c) => c.id);
    expect(fmts).toEqual([...fmts].sort());
  });

  it('adds the assign change with the exact sentence', () => {
    const s = stock('sonarr');
    const byName = (n: string) => s.profiles.find((p) => p.name === n)!.id!;
    s.titleProfiles = new Map([[byName('HD-1080p'), 139], [byName('HD - 720p/1080p'), 20], [byName('Any'), 1]]);
    const r = planQuality('sonarr', s, { assignProfile: true });
    expect(r.changes.at(-1)).toMatchObject({
      action: 'assign-profile', blockedBy: null,
      summary: 'Use Brigarr 1080p for 160 shows (139 on HD-1080p, 20 on HD - 720p/1080p, 1 on Any)',
    });
    expect(r.usage).toContainEqual({ profile: 'HD-1080p', titles: 139 });

    const rs = stock('radarr');
    const rid = (n: string) => rs.profiles.find((p) => p.name === n)!.id!;
    rs.titleProfiles = new Map([[rid('HD-1080p'), 1234], [rid('Any'), 50]]);
    expect(planQuality('radarr', rs, { assignProfile: true }).changes.at(-1)!.summary).toBe(
      'Use Brigarr 1080p for 1,284 movies (1,234 on HD-1080p, 50 on Any)',
    );
  });

  it('assigns only titles not already on the Brigarr profile', () => {
    const s = applied('sonarr');
    s.titleProfiles = new Map([[77, 100], [1, 3]]);
    s.titleIds = new Map([[9, 77], [3, 1], [2, 1], [5, 1]]);
    const r = planQuality('sonarr', s, { assignProfile: true });
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]!.detail.ids).toEqual([2, 3, 5]);
    expect(r.changes[0]!.summary).toBe('Use Brigarr 1080p for 3 shows (3 on Any)');
    const none = applied('sonarr');
    none.titleProfiles = new Map([[77, 100]]);
    expect(planQuality('sonarr', none, { assignProfile: true }).changes).toEqual([]);
  });

  it('does not assign unless asked', () => {
    const s = applied('sonarr', { titleProfiles: sonarrTitles });
    expect(planQuality('sonarr', s, { assignProfile: false }).changes).toEqual([]);
  });

  it('has nothing to do when it already matches', () => {
    for (const app of ['sonarr', 'radarr'] as const) {
      const r = planQuality(app, applied(app), { assignProfile: true });
      expect(r.changes).toEqual([]);
      expect(r.differences).toEqual([]);
    }
  });

  it('updates the profile when 2160p was allowed by hand', () => {
    const s = applied('sonarr');
    const p = s.profiles.find((x) => x.name === BRIGARR_PROFILE_NAME)!;
    p.items = (p.items as any[]).map((i) => (i.quality?.name === 'Bluray-2160p' ? { ...i, allowed: true } : i));
    const r = planQuality('sonarr', s, { assignProfile: false });
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ action: 'update-profile', target: 'sonarr', blockedBy: null });
    expect((r.changes[0]!.detail as any).id).toBe(77);
    expect(r.differences).toEqual(['Bluray-2160p is allowed in Sonarr; Brigarr doesn\'t allow it']);
  });

  it('updates a changed score, cutoff or setting', () => {
    const s = applied('radarr');
    const p = s.profiles.find((x) => x.name === BRIGARR_PROFILE_NAME)!;
    p.formatItems = p.formatItems.map((f) => (f.format === 2 ? { ...f, score: 50 } : f));
    p.cutoffFormatScore = 0;
    p.language = { id: -2, name: 'Original' };
    const r = planQuality('radarr', s, { assignProfile: false });
    expect(r.changes.map((c) => c.action)).toEqual(['update-profile']);
    expect(r.differences).toHaveLength(3);
  });

  it('updates a format whose spec drifted', () => {
    const s = applied('sonarr');
    const f = s.formats.find((x) => x.name === 'Brigarr: Dual audio')!;
    (f.specifications as any[])[0].negate = true;
    const r = planQuality('sonarr', s, { assignProfile: false });
    expect(r.changes.map((c) => [c.action, c.id])).toEqual([['update-format', 'sonarr:update-format:Brigarr: Dual audio']]);
    expect((r.changes[0]!.detail as any).id).toBe(2);
  });

  it('never touches formats or profiles that are not Brigarr\'s', () => {
    const s = applied('sonarr');
    s.formats.push({ id: 50, name: 'My 4K', specifications: [] });
    s.profiles.push({ id: 60, name: 'Ultra-HD 2', upgradeAllowed: true, cutoff: 1, items: [], minFormatScore: 0, cutoffFormatScore: 0, formatItems: [] });
    expect(planQuality('sonarr', s, { assignProfile: false }).changes).toEqual([]);
    const r = planQuality('sonarr', { ...stock('sonarr'), formats: [{ id: 50, name: 'My 4K', specifications: [] }] }, { assignProfile: true });
    expect(r.changes.map((c) => c.id + c.summary).join()).not.toContain('My 4K');
    expect(r.changes.filter((c) => c.action.endsWith('format'))).toHaveLength(4);
    expect(JSON.stringify(r.changes.map((c) => c.id))).not.toContain('Ultra-HD');
    expect(buildProfile('sonarr', schemaOf('sonarr'), ids({ 'My 4K': 50 })).formatItems.find((f) => f.format === 50)!.score).toBe(0);
  });

  it('blocks the profile when a quality is missing', () => {
    const st = stock('sonarr');
    st.schema.items = (st.schema.items as any[]).map((i) => (i.name === 'WEB 720p' ? { ...i, items: i.items.filter((x: any) => x.quality.name !== 'WEBDL-720p') } : i));
    const r = planQuality('sonarr', st, { assignProfile: true });
    const profile = r.changes.find((c) => c.action === 'create-profile')!;
    expect(profile.blockedBy).toBe('Sonarr has no quality named WEBDL-720p.');
    expect(r.changes.filter((c) => c.action === 'create-format').every((c) => c.blockedBy === null)).toBe(true);
  });

  it('blocks everything when writes are off', () => {
    const r = planQuality('radarr', { ...stock('radarr'), writesOn: false }, { assignProfile: false });
    expect(r.changes).toHaveLength(5);
    expect(r.changes.every((c) => c.blockedBy === "Writes are off for this right now (WRITE_HOSTS or WRITES_STAGE).")).toBe(true);
  });
});

