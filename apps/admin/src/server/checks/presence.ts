import type { ProblemFinding } from '@brigarr/contracts';
import { normPath } from '../disk-scan';
import { baseName, dirName, finding, folderSubject, label, sortStrings, titleSubject, videos, type Index } from './common';

/** Folders holding video that no app entry points at. */
export function unownedFolders(ix: Index): ProblemFinding[] {
  const out: ProblemFinding[] = [];
  for (const [key, folder] of ix.disk) {
    if (ix.byFolder.has(key)) continue;
    const vids = videos(folder);
    if (vids.length === 0) continue;
    out.push(finding({
      kind: 'unowned-folder', subject: folderSubject(folder.path), title: baseName(folder.path),
      summary: 'A folder no app knows about',
      why: `${folder.path} holds ${vids.length} video file${vids.length === 1 ? '' : 's'}, but neither Sonarr nor Radarr has an entry for it, so nothing keeps it up to date.`,
      evidence: { folder: key, path: folder.path, videos: sortStrings(vids.map((v) => `${v.rel}:${v.bytes}`)) },
      fixes: [{ id: 'link-folder', label: 'Add this folder to Sonarr or Radarr' }],
      manualSteps: [
        'If it is a copy you don\'t want, delete the folder by hand on the media server (take a snapshot first). Brigarr can\'t delete files no app owns.',
        folder.path,
      ],
    }));
  }
  return out;
}

/** Entries the app thinks have files whose folder (or every video in it) is gone. Wanted titles are never flagged. */
export function missingFiles(ix: Index): ProblemFinding[] {
  const roots = new Set(ix.s.roots.map(normPath));
  const unreadable = new Set(ix.s.unreadable.map(normPath));
  const byName = new Map<string, string[]>();
  for (const f of ix.s.disk) {
    if (videos(f).length === 0) continue;
    const n = baseName(f.path).toLowerCase();
    byName.set(n, [...(byName.get(n) ?? []), f.path]);
  }
  const out: ProblemFinding[] = [];
  for (const item of ix.s.items) {
    if (!item.hasFiles) continue;
    const key = normPath(item.path);
    if (!roots.has(normPath(dirName(item.path))) || unreadable.has(key)) continue;
    if (videos(ix.disk.get(key)).length > 0) continue;
    const found = (byName.get(baseName(item.path).toLowerCase()) ?? []).filter((p) => normPath(p) !== key && !ix.byFolder.has(normPath(p)))[0] ?? null;
    out.push(finding({
      kind: 'missing-files', subject: titleSubject(item), title: item.title,
      summary: found ? 'Its files are in another folder' : 'Its files are missing',
      why: `${label(item)} should have files in ${item.path}, but ${ix.disk.has(key) ? 'that folder has no video' : 'that folder isn\'t there'}.${found ? ` A folder with the same name is at ${found}.` : ''}`,
      evidence: { entry: item.key, folder: key, path: item.path, found },
      fixes: [
        ...(found ? [{ id: 'repoint-found' as const, label: `Point the entry at ${found}` }] : []),
        { id: 'rescan', label: `Ask ${item.source === 'sonarr' ? 'Sonarr' : 'Radarr'} to rescan it (it then forgets the missing files)` },
      ],
    }));
  }
  return out;
}
