import { isBrigarrTag, type Change, type Classification, type LibraryItem } from '@brigarr/contracts';
import type { ArrTag } from '@brigarr/clients';
import { WRITES_OFF, type WritesOn } from './writes';

type App = 'sonarr' | 'radarr';

export interface TagState {
  items: LibraryItem[];
  /** library key -> phase 2 classification */
  classifications: Map<string, Classification>;
  apps: Record<App, { tags: ArrTag[]; titleTags: Map<number, number[]> }>;
  jellyfin: { matched: number; unmatched: number } | null;
  writesOn: WritesOn;
}

const APP_NAME: Record<App, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };
const TITLE_NOUN: Record<App, [string, string]> = { sonarr: ['show', 'shows'], radarr: ['movie', 'movies'] };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const fmt = (n: number) => n.toLocaleString('en-US');

/**
 * Turns each title's classification tags into tag changes. Only labels that are Brigarr's own
 * (isBrigarrTag) are ever added or removed, so tags made by hand (like `keep`) always stay.
 */
export function planTags(state: TagState): { changes: Change[]; notes: string[] } {
  const notes: string[] = [];
  const changes: Change[] = [];
  const unclassified = state.items.filter((i) => !state.classifications.has(i.key)).length;
  if (unclassified > 0) {
    notes.push(unclassified === 1
      ? "1 title isn't classified yet, so its tags are left alone."
      : `${fmt(unclassified)} titles aren't classified yet, so their tags are left alone.`);
  }

  for (const app of ['sonarr', 'radarr'] as const) {
    const { tags, titleTags } = state.apps[app];
    const labelOf = new Map(tags.map((t) => [t.id, t.label]));
    const existing = new Set(tags.map((t) => t.label));
    const adds = new Map<string, number[]>();
    const removes = new Map<string, number[]>();
    const wantedLabels = new Set<string>();
    const push = (m: Map<string, number[]>, label: string, id: number) => {
      const ids = m.get(label);
      if (ids) ids.push(id); else m.set(label, [id]);
    };

    for (const it of state.items) {
      if (it.source !== app) continue;
      const c = state.classifications.get(it.key);
      if (!c) continue;
      const wanted = new Set<string>(c.tags);
      const have = new Set<string>();
      for (const id of titleTags.get(it.sourceId) ?? []) {
        const label = labelOf.get(id);
        if (label !== undefined && isBrigarrTag(label)) have.add(label);
      }
      for (const label of wanted) {
        wantedLabels.add(label);
        if (!have.has(label)) push(adds, label, it.sourceId);
      }
      for (const label of have) if (!wanted.has(label)) push(removes, label, it.sourceId);
    }

    for (const label of [...wantedLabels].sort(cmp)) {
      if (existing.has(label)) continue;
      changes.push({
        id: `${app}:create-tag:${label}`, target: app, action: 'create-tag',
        summary: `Create the tag ${label} in ${APP_NAME[app]}`, detail: { label }, blockedBy: null,
      });
    }

    const [one, many] = TITLE_NOUN[app];
    const sets: Array<{ label: string; applyTags: 'add' | 'remove'; ids: number[] }> = [];
    for (const [label, ids] of adds) sets.push({ label, applyTags: 'add', ids });
    for (const [label, ids] of removes) sets.push({ label, applyTags: 'remove', ids });
    sets.sort((a, b) => cmp(a.label, b.label) || cmp(a.applyTags, b.applyTags));
    for (const s of sets) {
      const ids = [...new Set(s.ids)].sort((a, b) => a - b);
      const n = `${fmt(ids.length)} ${ids.length === 1 ? one : many}`;
      changes.push({
        id: `${app}:set-tags:${s.applyTags}:${s.label}`, target: app, action: 'set-tags',
        summary: s.applyTags === 'add' ? `Add ${s.label} to ${n}` : `Remove ${s.label} from ${n}`,
        detail: { label: s.label, applyTags: s.applyTags, ids }, blockedBy: null,
      });
    }
  }

  if (state.jellyfin && state.jellyfin.matched === 0) {
    // Audit F11: nothing to write, and a change that can never finish would offer "Apply 1 change" forever.
    notes.push('No titles are in Jellyfin yet, so there are no Jellyfin tags to write.');
  } else if (state.jellyfin) {
    const { matched, unmatched } = state.jellyfin;
    changes.push({
      id: 'jellyfin:jellyfin-tags', target: 'jellyfin', action: 'jellyfin-tags',
      summary: `Update tags on Jellyfin items for ${fmt(matched)} ${matched === 1 ? 'title' : 'titles'} (only items whose tags differ are written); ${fmt(unmatched)} ${unmatched === 1 ? "title isn't" : "titles aren't"} in Jellyfin`,
      detail: { matched, unmatched }, blockedBy: null,
    });
  } else {
    notes.push('No managed Jellyfin is set up, so Jellyfin tags are skipped.');
  }

  return {
    changes: changes.map((c) => (state.writesOn[c.target] ? c : { ...c, blockedBy: WRITES_OFF })),
    notes,
  };
}
