// Plain status lines for the Folders & drives page (Simple mode).
import { TARGET_NAMES, TargetSection } from '@brigarr/contracts';

export interface FolderCellLike { section: TargetSection; drive: string; folder: boolean; root: boolean; jellyfin: boolean | null }
export interface FolderStatusLine { tone: 'ok' | 'wa'; text: string }

const PAIRS: Array<[TargetSection, TargetSection, string]> = [
  ['anime-movies', 'anime-shows', 'Anime'],
  ['kids-movies', 'kids-shows', 'Kids'],
];
const joinNames = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const drives = (n: number) => `${n} ${n === 1 ? 'drive' : 'drives'}`;

/** Section names with each fully listed Anime / Kids pair shortened to "Anime" / "Kids", in section order. */
function names(sections: TargetSection[]): string[] {
  const out: string[] = [];
  for (const s of TargetSection.options) {
    if (!sections.includes(s)) continue;
    const pair = PAIRS.find(([a, b]) => a === s || b === s);
    if (pair && sections.includes(pair[0]) && sections.includes(pair[1])) {
      if (s === pair[0]) out.push(pair[2]);
      continue;
    }
    out.push(TARGET_NAMES[s]);
  }
  return out;
}

export function folderStatusLines(cells: FolderCellLike[], driveList: string[]): FolderStatusLine[] {
  const ready = (c: FolderCellLike) => c.folder && c.root && c.jellyfin !== false;
  const missing = new Map<TargetSection, number>();
  const ok: TargetSection[] = [];
  for (const s of TargetSection.options) {
    const mine = cells.filter((c) => c.section === s);
    const n = mine.filter((c) => !ready(c)).length;
    if (mine.length > 0 && n === 0) ok.push(s);
    else if (n > 0) missing.set(s, n);
  }
  const lines: FolderStatusLine[] = [];
  if (ok.length > 0) {
    const list = names(ok);
    lines.push({ tone: 'ok', text: `${joinNames(list)} ${list.length === 1 && ok.length === 1 ? 'is' : 'are'} set up on all ${drives(driveList.length)}` });
  }
  // Group the sections still missing folders by how many drives they need, then name them.
  const byCount = new Map<number, TargetSection[]>();
  for (const [s, n] of missing) byCount.set(n, [...(byCount.get(n) ?? []), s]);
  for (const [n, sections] of byCount) {
    const list = names(sections);
    const one = list.length === 1;
    lines.push({ tone: 'wa', text: `${joinNames(list)} ${one ? 'needs its' : 'need their'} own folders on ${drives(n)}` });
  }
  return lines;
}
