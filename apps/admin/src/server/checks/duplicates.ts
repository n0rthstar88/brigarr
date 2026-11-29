import type { LibraryItem, ProblemFinding } from '@brigarr/contracts';
import { guessEpisodes } from '../check-rules';
import { normPath } from '../disk-scan';
import { baseName, finding, fullPath, isEpisodeName, label, sortStrings, unlinkFix, videos, type Index } from './common';

const EXTRA = /(sample|trailer|featurette|behind.the.scenes|deleted.scene|interview|\bNC(ED|OP)\b)/i;

/** The same TMDB/TVDB id on two entries in one app, or two copies of one episode / film in a folder. */
export function duplicates(ix: Index): ProblemFinding[] {
  const out: ProblemFinding[] = [];
  const groups = new Map<string, LibraryItem[]>();
  for (const item of ix.s.items) {
    const id = item.source === 'radarr' ? (item.tmdbId !== null ? `tmdb:${item.tmdbId}` : null) : (item.tvdbId !== null ? `tvdb:${item.tvdbId}` : null);
    if (id) groups.set(id, [...(groups.get(id) ?? []), item]);
  }
  for (const [id, items] of groups) {
    if (items.length < 2) continue;
    const sorted = [...items].sort((a, b) => (a.key < b.key ? -1 : 1));
    out.push(finding({
      kind: 'duplicate', subject: `id:${id}`, title: sorted[0]!.title,
      summary: `The same title is in ${sorted[0]!.source === 'radarr' ? 'Radarr' : 'Sonarr'} ${sorted.length} times`,
      why: `${sorted.map((i) => `${label(i)} at ${i.path}`).join(', ')} all have ${id.replace(':', ' id ')}.`,
      evidence: { id, entries: sorted.map((i) => `${i.key}:${normPath(i.path)}`) },
      fixes: sorted.map(unlinkFix),
    }));
  }

  for (const item of ix.s.items) {
    const folder = ix.disk.get(normPath(item.path));
    if (!folder) continue;
    const vids = videos(folder);
    const copies: string[][] = [];
    if (item.source === 'sonarr') {
      const byEp = new Map<string, string[]>();
      for (const v of vids) {
        const g = guessEpisodes(baseName(v.rel));
        if (g.season === null || g.episodes.length === 0) continue;
        const k = `${g.season}:${g.episodes.join(',')}`;
        byEp.set(k, [...(byEp.get(k) ?? []), v.rel]);
      }
      for (const rels of byEp.values()) if (rels.length > 1) copies.push(sortStrings(rels));
    } else {
      const top = vids.filter((v) => !v.rel.includes('/') && !EXTRA.test(v.rel) && !isEpisodeName(v.rel)).map((v) => v.rel);
      if (top.length > 1) copies.push(sortStrings(top));
    }
    if (copies.length === 0) continue;
    copies.sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
    const size = (rel: string) => folder.files.find((f) => f.rel === rel)?.bytes ?? 0;
    out.push(finding({
      kind: 'duplicate', subject: `files:${normPath(item.path)}`, title: item.title,
      summary: item.source === 'sonarr' ? `${copies.length} episode${copies.length > 1 ? 's are' : ' is'} there twice` : 'The film is in its folder more than once',
      why: `${label(item)}'s folder holds more than one copy of the same ${item.source === 'sonarr' ? 'episode' : 'film'}. ${item.source === 'sonarr' ? 'Sonarr' : 'Radarr'} only tracks one of them.`,
      evidence: { entry: item.key, groups: copies, sizes: copies.flat().map((r) => `${r}:${size(r)}`) },
      fixes: [],
      manualSteps: [
        `Brigarr can't delete copies no app tracks. Keep one file of each group and delete the others by hand on the media server (take a snapshot first):`,
        ...copies.map((g) => g.map((rel) => fullPath(folder, rel)).join('  |  ')),
        `Then use "Check now" so the problem clears.`,
      ],
    }));
  }
  return out;
}
