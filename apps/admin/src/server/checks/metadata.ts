import type { ProblemFinding } from '@brigarr/contracts';
import { normPath } from '../disk-scan';
import { baseName, finding, fullPath, label, sortStrings, titleSubject, type Index } from './common';

/** Show metadata in a movie folder, or movie metadata in a show folder. */
export const SHOW_METADATA = (rel: string): boolean => {
  const n = baseName(rel);
  return /^tvshow\.nfo$/i.test(n) || /^season(\d+|-specials)[^/]*\.(jpg|jpeg|png)$/i.test(n) || /S\d{1,2}E\d{1,3}.*\.nfo$/i.test(n) || /S\d{1,2}E\d{1,3}.*-thumb\.jpg$/i.test(n);
};
export const MOVIE_METADATA = (rel: string): boolean => !rel.includes('/') && /^movie\.nfo$/i.test(rel);

export function wrongMetadata(ix: Index): ProblemFinding[] {
  const out: ProblemFinding[] = [];
  for (const item of ix.s.items) {
    const folder = ix.disk.get(normPath(item.path));
    if (!folder) continue;
    const test = item.kind === 'movie' ? SHOW_METADATA : MOVIE_METADATA;
    const files = sortStrings(folder.files.filter((f) => test(f.rel)).map((f) => fullPath(folder, f.rel)));
    if (files.length === 0) continue;
    out.push(finding({
      kind: 'metadata', subject: titleSubject(item), title: item.title,
      summary: item.kind === 'movie' ? 'Show metadata files in a film folder' : 'Movie metadata in a show folder',
      why: `${label(item)}'s folder has ${files.length} Jellyfin ${item.kind === 'movie' ? 'show' : 'movie'} file${files.length === 1 ? '' : 's'}; they can make Jellyfin show it as the wrong type.`,
      evidence: { entry: item.key, files },
      fixes: [{ id: 'remove-metadata', label: `Remove ${files.length === 1 ? 'that file' : `those ${files.length} files`} (a copy is kept)` }],
    }));
  }
  return out;
}
