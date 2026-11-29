// Plain wording for move previews (Simple mode).
import { TARGET_NAMES, type MovePlan, type MovePlanRow } from '@brigarr/contracts';
import { formatBytes } from '../labels';
import { sectionOfPath } from './plan';

export const SIMPLE_NOTE_LABEL = 'Where is your backup of these files? (a snapshot name, or "none")';
/** Shown under a greyed-out move button while the backup box is empty, so it's clear what turns it on. */
export const SIMPLE_NOTE_HINT = 'Fill in the backup box above (or type "none") to turn this on.';
export const NOTE_HINT = 'Type the backup note above to turn this on.';
const WATCH_ONE = 'Its watch history is saved first and put back after.';
const WATCH_MANY = 'Watch history is saved first and put back after.';

/** Section name of a section root folder, or null. */
function rootName(root: string | null): string | null {
  const s = sectionOfPath(root);
  return s && s.section !== 'legacy' ? TARGET_NAMES[s.section] : null;
}

/** Name of the section folder a title folder sits in. */
function folderName(titlePath: string): string {
  const parent = titlePath.replace(/\/+$/, '').replace(/\/[^/]+$/, '');
  const s = sectionOfPath(parent);
  if (!s) return 'its current folder';
  return s.section === 'legacy' ? 'the old Anime folder' : TARGET_NAMES[s.section];
}

export function simpleFromTo(row: MovePlanRow): string {
  return `${folderName(row.fromPath)} → ${rootName(row.toRoot) ?? '—'}`;
}

export function simpleMoveSentence(plan: MovePlan): string {
  const rows = plan.rows.filter((r) => !r.blocked);
  const cantMove = plan.rows.length - rows.length;
  const tail = cantMove > 0 ? ` ${cantMove} can't move (see why below).` : '';
  if (rows.length === 0) return 'Nothing here can move (see why below).';
  const cross = rows.filter((r) => r.crossDrive);
  const crossSize = formatBytes(cross.reduce((n, r) => n + r.sizeOnDisk, 0));
  if (rows.length === 1) {
    const r = rows[0]!;
    const to = rootName(r.toRoot) ?? 'its new section';
    return r.crossDrive
      ? `${r.title} is copied to ${to} on another drive (${crossSize}). ${WATCH_ONE}${tail}`
      : `${r.title} moves to ${to} on the same drive. ${WATCH_ONE}${tail}`;
  }
  const targets = new Set(rows.map((r) => rootName(r.toRoot)));
  const only = targets.size === 1 ? [...targets][0] : null;
  const to = only ? `to ${only}` : 'to their right section';
  const copied = cross.length > 0
    ? ` ${cross.length} of them ${cross.length === 1 ? 'is' : 'are'} copied to another drive (${crossSize}).`
    : ' on the same drive.';
  return `${rows.length} titles move ${to}${cross.length > 0 ? '.' : ''}${copied} ${WATCH_MANY}${tail}`;
}
