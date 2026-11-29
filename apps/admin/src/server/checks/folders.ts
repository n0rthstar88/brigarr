import type { LibraryItem, ProblemFinding } from '@brigarr/contracts';
import { normPath } from '../disk-scan';
import {
  APP_NAME, baseName, finding, folderSubject, isEpisodeName, label, ownedFiles, sortStrings, titleMatchesFolder, titleSubject,
  unlinkFix, videos, wrongShowFiles, type Index,
} from './common';

/** How likely an entry is the wrong one in a shared folder: a "series" with no episode files, then a name that doesn't fit. */
function wrongness(ix: Index, item: LibraryItem): number {
  const eps = videos(ix.disk.get(normPath(item.path))).some((x) => isEpisodeName(x.rel));
  return (item.source === 'sonarr' && !eps ? 2 : 0) + (titleMatchesFolder(item) ? 0 : 1);
}

export function folderTwice(ix: Index): ProblemFinding[] {
  const out: ProblemFinding[] = [];
  for (const key of ix.shared) {
    const entries = [...ix.byFolder.get(key)!].sort((a, b) => wrongness(ix, b) - wrongness(ix, a) || (a.key < b.key ? -1 : 1));
    const first = entries[0]!;
    const folder = ix.disk.get(key);
    const wrong = wrongShowFiles(ix, first);
    out.push(finding({
      kind: 'folder-twice',
      subject: folderSubject(first.path),
      title: baseName(first.path),
      summary: `${entries.length} entries use the same folder`,
      why: `${entries.map(label).join(' and ')} all point at ${first.path}. The first one listed looks like the wrong one.`,
      // Videos only: metadata, art and subtitle churn must not reopen a dismissed problem.
      evidence: { folder: key, path: folder?.path ?? first.path, entries: sortStrings(entries.map((e) => e.key)), videos: sortStrings(videos(folder).map((f) => `${f.rel}:${f.bytes}`)) },
      fixes: entries.map(unlinkFix),
      deletable: wrong && folder ? ownedFiles(first, folder, wrong) : [],
    }));
  }
  return out;
}

export function wrongType(ix: Index): ProblemFinding[] {
  const out: ProblemFinding[] = [];
  for (const item of ix.s.items) {
    const key = normPath(item.path);
    const folder = ix.disk.get(key);
    if (!folder || ix.shared.has(key)) continue;
    const vids = videos(folder);
    const eps = vids.filter((x) => isEpisodeName(x.rel));
    const evidence = { entry: item.key, folder: key, path: item.path, videos: sortStrings(vids.map((v) => `${v.rel}:${v.bytes}`)) };
    const wrong = wrongShowFiles(ix, item);
    if (wrong) {
      out.push(finding({
        kind: 'wrong-type', subject: titleSubject(item), title: item.title,
        summary: `A different show's episodes are in "${baseName(item.path)}"`,
        why: `${label(item)} points at a folder named after another title in the library, and its episode files are in there.`,
        evidence, fixes: [unlinkFix(item)], deletable: ownedFiles(item, folder, wrong),
      }));
    } else if (item.source === 'sonarr' && vids.length === 1 && eps.length === 0) {
      out.push(finding({
        kind: 'wrong-type', subject: titleSubject(item), title: item.title,
        summary: 'A "show" whose folder holds one film',
        why: `${label(item)}'s folder has a single video with no episode numbers in its name.`,
        evidence,
        fixes: [unlinkFix(item), { id: 'add-to-app', label: `Add "${baseName(item.path)}" to Radarr at this folder` }],
      }));
    } else if (item.source === 'radarr' && eps.length >= 2) {
      out.push(finding({
        kind: 'wrong-type', subject: titleSubject(item), title: item.title,
        summary: 'A "movie" whose folder holds episodes',
        why: `${label(item)}'s folder has ${eps.length} files named like episodes.`,
        evidence,
        fixes: [unlinkFix(item), { id: 'add-to-app', label: `Add "${baseName(item.path)}" to Sonarr at this folder` }],
      }));
    }
  }
  return out;
}

export { APP_NAME };
