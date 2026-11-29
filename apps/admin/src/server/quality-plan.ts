import {
  ALLOWED_720, BRIGARR_FORMATS, BRIGARR_PROFILE_NAME, BRIGARR_PROFILE_SETTINGS, BRIGARR_RADARR_LANGUAGE, CUTOFF_GROUP,
  CUTOFF_GROUP_ID, type BrigarrFormat, type Change, type FormatSpec,
} from '@brigarr/contracts';
import type { CustomFormat, QualityProfile } from '@brigarr/clients';
import { BadRequestError } from './classification-service';
import { WRITES_OFF } from './writes';

type App = 'sonarr' | 'radarr';
type Obj = Record<string, any>;

export interface QualityState {
  profiles: QualityProfile[];
  formats: CustomFormat[];
  /** GET qualityprofile/schema */
  schema: QualityProfile;
  /** quality profile id -> number of titles using it */
  titleProfiles: Map<number, number>;
  /** title id -> quality profile id; the assign change lists exactly these titles */
  titleIds: Map<number, number>;
  /** This app's host is in WRITE_HOSTS. */
  writesOn: boolean;
}

export interface QualityPlanResult {
  changes: Change[];
  differences: string[];
  usage: Array<{ profile: string; titles: number }>;
}

const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };
const TITLE_NOUN: Record<App, [string, string]> = { sonarr: ['show', 'shows'], radarr: ['movie', 'movies'] };
const BRIGARR_SCORE = new Map(BRIGARR_FORMATS.map((f) => [f.name, f.score]));
const ALLOWED_NAMES = new Set<string>([...ALLOWED_720, ...CUTOFF_GROUP.qualities]);
const IMPLEMENTATION = { language: 'LanguageSpecification', title: 'ReleaseTitleSpecification' } as const;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Every single quality in a schema's items, groups flattened, in schema order. */
function flattenQualities(schema: QualityProfile): Obj[] {
  const out: Obj[] = [];
  for (const item of schema.items as Obj[]) {
    if (item.quality) out.push(item.quality);
    else for (const sub of (item.items ?? []) as Obj[]) out.push(sub.quality);
  }
  return out;
}

export function buildProfile(app: App, schema: QualityProfile, formatIds: Map<string, number>): QualityProfile {
  const all = flattenQualities(schema);
  const byName = new Map(all.map((q) => [q.name as string, q]));
  const single = (name: string) => {
    const q = byName.get(name);
    if (!q) throw new BadRequestError(`${APP_NAME[app]} has no quality named ${name}.`);
    return q;
  };
  const wanted720 = ALLOWED_720.map(single);
  const group1080 = CUTOFF_GROUP.qualities.map(single);
  const items: Obj[] = [
    ...all.filter((q) => !ALLOWED_NAMES.has(q.name)).map((q) => ({ quality: q, items: [], allowed: false })),
    ...wanted720.map((q) => ({ quality: q, items: [], allowed: true })),
    {
      name: CUTOFF_GROUP.name, id: CUTOFF_GROUP_ID, allowed: true,
      items: group1080.map((q) => ({ quality: q, items: [], allowed: true })),
    },
  ];
  const formatItems = [...formatIds.entries()]
    .sort(([a], [b]) => cmp(a, b))
    .map(([name, id]) => ({ format: id, name, score: BRIGARR_SCORE.get(name) ?? 0 }));
  const profile: QualityProfile = {
    name: BRIGARR_PROFILE_NAME, ...BRIGARR_PROFILE_SETTINGS, cutoff: CUTOFF_GROUP_ID, items, formatItems,
  };
  if (app === 'radarr') profile.language = { ...BRIGARR_RADARR_LANGUAGE };
  return profile;
}

/** `formatSchema` is GET customformat/schema: the spec templates the app offers. */
export function toFormat(app: App, def: BrigarrFormat, formatSchema: unknown[]): CustomFormat {
  const specifications = def.specs.map((spec, i) => {
    const impl = IMPLEMENTATION[spec.kind];
    const template = (formatSchema as Obj[]).find((t) => t.implementation === impl);
    if (!template) throw new BadRequestError(`${APP_NAME[app]} has no ${impl}.`);
    const { presets: _presets, ...rest } = structuredClone(template);
    const fields = (rest.fields as Obj[]).map((f) => {
      if (f.name === 'value') return { ...f, value: spec.value };
      if (f.name === 'exceptLanguage') return { ...f, value: false };
      return f;
    });
    return { ...rest, name: `${spec.negate ? 'Not ' : ''}${specName(spec, i)}`, negate: spec.negate, required: spec.required, fields };
  });
  return { name: def.name, includeCustomFormatWhenRenaming: false, specifications };
}

function specName(spec: FormatSpec, i: number): string {
  if (spec.kind === 'title') return 'Dual audio or multi';
  return spec.value === 1 ? 'English' : spec.value === -2 ? 'Original language' : `Language ${i + 1}`;
}

// --- comparison -------------------------------------------------------------

const fieldValue = (spec: Obj, name: string): unknown =>
  ((spec.fields ?? []) as Obj[]).find((f) => f.name === name)?.value;

function specKey(s: Obj): string {
  const kind = s.implementation === IMPLEMENTATION.language ? 'language' : s.implementation === IMPLEMENTATION.title ? 'title' : String(s.implementation);
  return JSON.stringify([kind, fieldValue(s, 'value'), Boolean(s.negate), Boolean(s.required)]);
}

const formatMatches = (def: BrigarrFormat, existing: CustomFormat): boolean => {
  const want = def.specs.map((s) => JSON.stringify([s.kind, s.value, s.negate, s.required])).sort();
  const have = (existing.specifications as Obj[]).map(specKey).sort();
  return want.length === have.length && want.every((k, i) => k === have[i]);
};

interface Shape {
  allowed: Set<string>;
  groups: Map<string, string[]>;
  cutoff: string;
  scores: Map<string, number>;
}

function shapeOf(p: QualityProfile, formatName: (id: number) => string | undefined): Shape {
  const allowed = new Set<string>();
  const groups = new Map<string, string[]>();
  const idName = new Map<number, string>();
  for (const item of p.items as Obj[]) {
    if (item.quality) {
      idName.set(item.quality.id, item.quality.name);
      if (item.allowed) allowed.add(item.quality.name);
    } else {
      const members = ((item.items ?? []) as Obj[]).map((x) => x.quality.name as string);
      idName.set(item.id, item.name);
      groups.set(item.name, members);
      if (item.allowed) for (const m of members) allowed.add(m);
    }
  }
  const scores = new Map<string, number>();
  for (const f of p.formatItems) {
    const name = formatName(f.format) ?? f.name;
    if (name && f.score !== 0) scores.set(name, f.score);
  }
  return { allowed, groups, cutoff: idName.get(p.cutoff) ?? `#${p.cutoff}`, scores };
}

function profileDifferences(app: App, want: Shape, have: Shape, wantP: QualityProfile, haveP: QualityProfile): string[] {
  const out: string[] = [];
  const name = APP_NAME[app];
  for (const q of [...have.allowed].sort()) if (!want.allowed.has(q)) out.push(`${q} is allowed in ${name}; Brigarr doesn't allow it`);
  for (const q of [...want.allowed].sort()) if (!have.allowed.has(q)) out.push(`${q} isn't allowed in ${name}; Brigarr allows it`);
  const grp = (s: Shape) => JSON.stringify([...s.groups.entries()].map(([n, m]) => [n, [...m].sort()]).sort((a, b) => cmp(String(a[0]), String(b[0]))));
  if (grp(want) !== grp(have)) out.push(`The quality groups in ${name} differ from Brigarr's (one group, ${CUTOFF_GROUP.qualities.join(', ')})`);
  if (want.cutoff !== have.cutoff) out.push(`The cutoff in ${name} is ${have.cutoff}; Brigarr uses ${want.cutoff}`);
  for (const n of new Set([...want.scores.keys(), ...have.scores.keys()])) {
    const w = want.scores.get(n) ?? 0;
    const h = have.scores.get(n) ?? 0;
    if (w !== h) out.push(`${n} scores ${h} in ${name}; Brigarr uses ${w}`);
  }
  for (const k of ['upgradeAllowed', 'minFormatScore', 'cutoffFormatScore', 'minUpgradeFormatScore'] as const) {
    if (haveP[k] !== wantP[k]) out.push(`${k} is ${String(haveP[k])} in ${name}; Brigarr uses ${String(wantP[k])}`);
  }
  if (app === 'radarr' && (haveP.language as Obj | undefined)?.id !== (wantP.language as Obj).id) {
    out.push(`The language in Radarr is ${(haveP.language as Obj | undefined)?.name ?? 'unset'}; Brigarr uses ${(wantP.language as Obj).name}`);
  }
  return out;
}

// --- planner ----------------------------------------------------------------

const fmt = (n: number) => n.toLocaleString('en-US');

export function planQuality(app: App, state: QualityState, opts: { assignProfile: boolean }): QualityPlanResult {
  const name = APP_NAME[app];
  const differences: string[] = [];
  const formatChanges: Change[] = [];
  const formatIdByName = new Map<string, number>();
  const formatNameById = new Map<number, string>();
  for (const f of state.formats) if (f.id !== undefined) { formatIdByName.set(f.name, f.id); formatNameById.set(f.id, f.name); }

  for (const def of BRIGARR_FORMATS) {
    const existing = state.formats.find((f) => f.name === def.name);
    const detail = { name: def.name, score: def.score, specs: def.specs, ...(existing?.id !== undefined ? { id: existing.id } : {}) };
    if (!existing) {
      differences.push(`${def.name} doesn't exist in ${name} yet`);
      formatChanges.push({
        id: `${app}:create-format:${def.name}`, target: app, action: 'create-format',
        summary: `Create the custom format ${def.name} (score ${def.score > 0 ? '+' : ''}${def.score})`, detail, blockedBy: null,
      });
    } else if (!formatMatches(def, existing)) {
      differences.push(`${def.name} in ${name} differs from Brigarr's rules`);
      formatChanges.push({
        id: `${app}:update-format:${def.name}`, target: app, action: 'update-format',
        summary: `Update the custom format ${def.name} to Brigarr's rules`, detail, blockedBy: null,
      });
    }
  }
  formatChanges.sort((a, b) => cmp(a.id, b.id));

  // Brigarr formats that don't exist yet get id 0 here; the executor resolves them by name once created.
  const ids = new Map<string, number>(state.formats.filter((f) => f.id !== undefined).map((f) => [f.name, f.id!]));
  for (const def of BRIGARR_FORMATS) if (!ids.has(def.name)) ids.set(def.name, 0);

  const profileChanges: Change[] = [];
  let profileBlock: string | null = null;
  const existingProfile = state.profiles.find((p) => p.name === BRIGARR_PROFILE_NAME);
  let wanted: QualityProfile | null = null;
  try {
    wanted = buildProfile(app, state.schema, ids);
  } catch (e) {
    if (!(e instanceof BadRequestError)) throw e;
    profileBlock = e.message;
  }
  if (!existingProfile) {
    differences.push(`${BRIGARR_PROFILE_NAME} doesn't exist in ${name} yet`);
    profileChanges.push({
      id: `${app}:create-profile:${BRIGARR_PROFILE_NAME}`, target: app, action: 'create-profile',
      summary: `Create the quality profile ${BRIGARR_PROFILE_NAME}`,
      detail: wanted ? { profile: wanted } : {}, blockedBy: profileBlock,
    });
  } else if (wanted) {
    const diffs = profileDifferences(
      app, shapeOf(wanted, (id) => (id === 0 ? undefined : formatNameById.get(id))),
      shapeOf(existingProfile, (id) => formatNameById.get(id)), wanted, existingProfile,
    );
    if (diffs.length) {
      differences.push(...diffs);
      profileChanges.push({
        id: `${app}:update-profile:${BRIGARR_PROFILE_NAME}`, target: app, action: 'update-profile',
        summary: `Update the quality profile ${BRIGARR_PROFILE_NAME} to Brigarr's rules`,
        detail: { id: existingProfile.id, profile: { ...wanted, id: existingProfile.id } }, blockedBy: null,
      });
    }
  } else {
    profileChanges.push({
      id: `${app}:update-profile:${BRIGARR_PROFILE_NAME}`, target: app, action: 'update-profile',
      summary: `Update the quality profile ${BRIGARR_PROFILE_NAME} to Brigarr's rules`,
      detail: { id: existingProfile.id }, blockedBy: profileBlock,
    });
    differences.push(`${BRIGARR_PROFILE_NAME} in ${name} can't be checked: ${profileBlock}`);
  }

  // usage: every profile in the app, then ids no longer listed
  const nameOfProfile = (id: number) => state.profiles.find((p) => p.id === id)?.name ?? `profile ${id}`;
  const usage = [...state.titleProfiles.entries()]
    .map(([id, titles]) => ({ profile: nameOfProfile(id), titles }))
    .sort((a, b) => b.titles - a.titles || cmp(a.profile, b.profile));

  const assignChanges: Change[] = [];
  if (opts.assignProfile) {
    const others = [...state.titleProfiles.entries()]
      .filter(([id]) => id !== existingProfile?.id)
      .map(([id, titles]) => ({ id, profile: nameOfProfile(id), titles }))
      .filter((o) => o.titles > 0)
      .sort((a, b) => b.titles - a.titles || cmp(a.profile, b.profile));
    const total = others.reduce((n, o) => n + o.titles, 0);
    if (total > 0) {
      const [one, many] = TITLE_NOUN[app];
      assignChanges.push({
        id: `${app}:assign-profile:${BRIGARR_PROFILE_NAME}`, target: app, action: 'assign-profile',
        summary: `Use ${BRIGARR_PROFILE_NAME} for ${fmt(total)} ${total === 1 ? one : many} (${others.map((o) => `${fmt(o.titles)} on ${o.profile}`).join(', ')})`,
        detail: {
          profile: BRIGARR_PROFILE_NAME, titles: total, from: others,
          ids: [...state.titleIds].filter(([, pid]) => pid !== existingProfile?.id).map(([id]) => id).sort((a, b) => a - b),
        },
        blockedBy: profileBlock,
      });
    }
  }

  const changes = [...formatChanges, ...profileChanges, ...assignChanges].map((c) =>
    !c.blockedBy && !state.writesOn ? { ...c, blockedBy: WRITES_OFF } : c);
  return { changes, differences, usage };
}
