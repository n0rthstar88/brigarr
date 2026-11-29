/** Brigarr makes a manual backup before every change; these keep the newest few per app. Scheduled backups are never chosen. */
export const KEEP_MANUAL_BACKUPS = 10;

/** Ids of manual backups beyond the newest `keep`, oldest first. Entries without an id or a valid time are left alone. */
export function oldManualBackups(list: unknown[], keep = KEEP_MANUAL_BACKUPS): number[] {
  const manual = list.flatMap((b) => {
    const o = b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
    const time = typeof o?.time === 'string' ? Date.parse(o.time) : NaN;
    return o && o.type === 'manual' && typeof o.id === 'number' && !Number.isNaN(time) ? [{ id: o.id, time }] : [];
  }).sort((a, b) => b.time - a.time);
  return manual.slice(keep).sort((a, b) => a.time - b.time).map((b) => b.id);
}
