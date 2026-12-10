import type { LibraryItem, ProblemFinding } from '@brigarr/contracts';
import { normPath } from '../disk-scan';
import { dirName, finding, fullPath, label, sortStrings, titleSubject, type Index } from './common';
import { MOVIE_METADATA, SHOW_METADATA } from './metadata';

interface Mismatch { type: 'Movie' | 'Series'; id: number | null; why: 'type' | 'id' }

/** Jellyfin shows a title as the other type, or matched it to another TMDB/TVDB id than the app that owns it. */
export function jellyfinType(ix: Index): ProblemFinding[] {
  const found = new Map<string, { item: LibraryItem; mismatches: Mismatch[] }>();
  const add = (item: LibraryItem, m: Mismatch) => {
    const e = found.get(item.key) ?? { item, mismatches: [] };
    e.mismatches.push(m);
    found.set(item.key, e);
  };
  for (const j of ix.s.jellyfin ?? []) {
    if (!j.path) continue;
    const folder = j.type === 'Series' ? j.path : dirName(j.path);
    // A movie file can sit in a Season folder of a show.
    const owner = [folder, dirName(folder)].map((p) => ix.byFolder.get(normPath(p))?.[0]).find(Boolean);
    if (!owner) continue;
    const jid = j.type === 'Movie' ? j.tmdbId : j.tvdbId;
    if ((owner.kind === 'movie') !== (j.type === 'Movie')) add(owner, { type: j.type, id: jid, why: 'type' });
    else if (owner.kind === 'movie' && j.tmdbId !== null && owner.tmdbId !== null && j.tmdbId !== owner.tmdbId) add(owner, { type: j.type, id: j.tmdbId, why: 'id' });
    else if (owner.kind === 'show' && j.tvdbId !== null && owner.tvdbId !== null && j.tvdbId !== owner.tvdbId) add(owner, { type: j.type, id: j.tvdbId, why: 'id' });
  }
  return [...found.values()].map(({ item, mismatches }) => {
    const sorted = [...mismatches].sort((a, b) => `${a.why}${a.type}${a.id}`.localeCompare(`${b.why}${b.type}${b.id}`));
    const m = sorted[0]!;
    const expect = item.kind === 'movie' ? 'a movie' : 'a show';
    // The wrong-kind metadata files the fix will remove: in the evidence, so a new one changes the fingerprint.
    const folder = ix.disk.get(normPath(item.path));
    const wrongKind = item.kind === 'movie' ? SHOW_METADATA : MOVIE_METADATA;
    const files = folder ? sortStrings(folder.files.filter((x) => wrongKind(x.rel)).map((x) => fullPath(folder, x.rel))) : [];
    return finding({
      kind: 'jellyfin-type', subject: titleSubject(item), title: item.title,
      summary: m.why === 'type' ? `Jellyfin shows ${expect} as a ${m.type === 'Movie' ? 'movie' : 'show'}` : 'Jellyfin matched this to a different title',
      why: m.why === 'type'
        ? `${label(item)} is ${expect}, but Jellyfin has a ${m.type} item in its folder (usually left-over show or movie metadata files).`
        : `${label(item)} has id ${item.kind === 'movie' ? item.tmdbId : item.tvdbId}; Jellyfin matched id ${m.id}.`,
      evidence: {
        entry: item.key, folder: normPath(item.path), jellyfinType: m.type, jellyfinId: m.id,
        all: sortStrings(sorted.map((x) => `${x.why}:${x.type}:${x.id}`)),
        files,
      },
      fixes: [{ id: 'jellyfin-clean', label: m.why === 'id'
        ? `Match it to the right title in Jellyfin (${item.kind === 'movie' ? `TMDB ${item.tmdbId}` : `TVDB ${item.tvdbId}`})`
        : 'Remove wrong metadata files and refresh the item in Jellyfin' }],
    });
  });
}
