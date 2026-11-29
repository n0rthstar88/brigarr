// Plain wording for a change plan (Simple mode). Built only from what the server already sends;
// anything it doesn't recognise is shown with the change's own summary, never dropped.
import {
  LEGACY_ANIME_FOLDER, SECTION_FOLDERS, TARGET_NAMES, WRITES_OFF,
  type Change, type ChangePlan, type TargetSection,
} from '@brigarr/contracts';

export interface SimpleLine { key: string; tone: 'ok' | 'blocked'; text: string; changeIds: string[] }

const WRITES_OFF_TEXT = "Brigarr isn't allowed to change your apps yet (writes are turned off)";
const QUALITY_TEXT = 'Set up the Brigarr 1080p quality (max 1080p, English audio first)';
const QUALITY_ACTIONS = new Set(['create-format', 'update-format', 'create-profile', 'update-profile']);
const TAG_ACTIONS = new Set(['create-tag', 'set-tags', 'jellyfin-tags']);

const num = (n: number) => n.toLocaleString('en-US');
const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

/** The section and drive a /<drive>/Media-Server/<folder> path belongs to; 'legacy' for the old shared Anime folder. */
export function sectionOfPath(path: unknown): { section: TargetSection | 'legacy'; drive: string } | null {
  if (typeof path !== 'string') return null;
  const m = /^\/([^/]+)\/Media-Server\/(.+?)\/?$/.exec(path);
  if (!m) return null;
  const [, drive, folder] = m as unknown as [string, string, string];
  if (folder === LEGACY_ANIME_FOLDER) return { section: 'legacy', drive };
  const section = (Object.keys(SECTION_FOLDERS) as TargetSection[]).find((s) => SECTION_FOLDERS[s] === folder);
  return section ? { section, drive } : null;
}

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Which group a runnable change joins, or null to show its own summary. */
function groupOf(c: Change): string | null {
  if (QUALITY_ACTIONS.has(c.action)) return 'quality';
  if (TAG_ACTIONS.has(c.action)) return 'tags';
  switch (c.action) {
    case 'add-root': {
      const where = sectionOfPath(c.detail.path);
      return where && where.section !== 'legacy' ? `root:${where.section}` : null;
    }
    case 'add-library-path': return str(c.detail.name) && str(c.detail.path) ? `path:${str(c.detail.name)}` : null;
    case 'add-library': return str(c.detail.name) ? 'library' : null;
    case 'remove-root': return sectionOfPath(c.detail.path)?.section === 'legacy' ? 'legacy' : null;
    case 'remove-library': return str(c.detail.name) ? 'legacy-library' : null;
    case 'scan-libraries': return 'scan';
    case 'assign-profile': return int(c.detail.titles) !== null ? 'assign' : null;
    default: return null;
  }
}

function groupText(group: string, cs: Change[]): string {
  if (group === 'quality') return QUALITY_TEXT;
  if (group === 'legacy') {
    // Removed per drive, only where that drive's old folder is empty; name those drives so other drives' titles aren't hidden.
    const drives = [...new Set(cs.map((c) => sectionOfPath(c.detail.path)!.drive))];
    const list = drives.length === 1 ? drives[0]! : `${drives.slice(0, -1).join(', ')} and ${drives[drives.length - 1]!}`;
    return `The old shared Anime folder on ${list} is no longer used (it's empty) and will be removed`;
  }
  if (group === 'scan') return 'Then Jellyfin looks through its libraries once, so everything shows up (a few minutes on a big library)';
  if (group === 'legacy-library') return "The old Anime library in Jellyfin is no longer used (it's empty) and will be removed";
  if (group === 'library') {
    const names = cs.map((c) => str(c.detail.name)!);
    return names.length === 1 ? `1 new Jellyfin library: ${names[0]}` : `${names.length} new Jellyfin libraries: ${names.join(', ')}`;
  }
  if (group === 'assign') {
    const total = (t: Change['target']) => cs.filter((c) => c.target === t).reduce((n, c) => n + int(c.detail.titles)!, 0);
    const parts = [
      ...(total('sonarr') > 0 ? [count(total('sonarr'), 'show', 'shows')] : []),
      ...(total('radarr') > 0 ? [count(total('radarr'), 'movie', 'movies')] : []),
    ];
    return `Use it for ${parts.join(' and ')}`;
  }
  if (group === 'tags') {
    // Jellyfin's count covers every library title; without it, count each title Sonarr/Radarr will label once.
    const jf = cs.find((c) => c.action === 'jellyfin-tags');
    const fromJf = jf ? (int(jf.detail.matched) ?? 0) + (int(jf.detail.unmatched) ?? 0) : null;
    const titles = new Set(cs.filter((c) => c.action === 'set-tags').flatMap((c) =>
      (Array.isArray(c.detail.ids) ? c.detail.ids : []).map((id) => `${c.target}:${String(id)}`)));
    const n = fromJf ?? titles.size;
    const removes = cs.some((c) => c.action === 'set-tags' && c.detail.applyTags === 'remove');
    return `Label every title (${count(n, 'title', 'titles')}) so your apps agree${removes ? ', and take off old labels' : ''}`;
  }
  if (group.startsWith('root:')) {
    const section = group.slice(5) as TargetSection;
    return `${TARGET_NAMES[section]} gets its own folders on ${count(cs.length, 'drive', 'drives')}`;
  }
  // path:<library name>
  return `Jellyfin shows ${group.slice(5)} from ${count(cs.length, 'more drive', 'more drives')}`;
}

export function simplePlanLines(plan: ChangePlan): SimpleLine[] {
  const groups = new Map<string, Change[]>();
  const blocked = new Map<string, Change[]>();
  for (const c of plan.changes) {
    if (c.blockedBy) {
      blocked.set(c.blockedBy, [...(blocked.get(c.blockedBy) ?? []), c]);
      continue;
    }
    const g = groupOf(c) ?? `own:${c.id}`;
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  const ok: SimpleLine[] = [...groups].map(([g, cs]) => ({
    key: g, tone: 'ok', changeIds: cs.map((c) => c.id), text: g.startsWith('own:') ? cs[0]!.summary : groupText(g, cs),
  }));
  const no: SimpleLine[] = [...blocked].map(([reason, cs]) => ({
    key: `blocked:${reason}`, tone: 'blocked', changeIds: cs.map((c) => c.id),
    text: `${count(cs.length, 'thing', 'things')} can't be done yet: ${reason === WRITES_OFF ? WRITES_OFF_TEXT : reason}`,
  }));
  return [...ok, ...no];
}

/** The line being worked on: the first runnable line that still has an unfinished change. */
export function simpleCurrentLine(plan: ChangePlan, doneIds: string[]): string | null {
  const done = new Set(doneIds);
  return simplePlanLines(plan).find((l) => l.tone === 'ok' && l.changeIds.some((id) => !done.has(id)))?.text ?? null;
}
