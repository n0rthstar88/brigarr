import type { Database } from '../db';
import type { AlertSource } from '../discord';
import { createQueue, createState } from './posted';

/** Phase 7b: drive space low — media drives below 10 % or 200 GB free (whichever is larger), the apps host's disk below 20 GB. */

export interface DiskReading { key: string; label: string; free: number; total: number | null; kind: 'media' | 'root' }

const FLOOR = 200e9;
const ROOT_MIN = 20e9;
const REARM_MS = 24 * 3600_000;

export const isLow = (d: DiskReading): boolean =>
  d.kind === 'root' ? d.free < ROOT_MIN : d.free < Math.max(0.1 * (d.total ?? 0), FLOOR);

const size = (b: number): string => (b < 1e12 ? `${Math.round(b / 1e9)} GB` : `${(b / 1e12).toFixed(1)} TB`);

export function createDriveWatch(deps: { db: Database; read: () => Promise<DiskReading[]>; adminUrl: string; now?: () => Date }): { tick(): Promise<void>; source: AlertSource } {
  const now = deps.now ?? (() => new Date());
  const state = createState(deps.db);
  const queue = createQueue(deps.db, 'drives');
  async function tick(): Promise<void> {
    let readings: DiskReading[];
    try { readings = await deps.read(); } catch { return; } // an app that can't answer is the apps-down alert's job
    const t = now().getTime();
    for (const d of readings) {
      const key = `drive:${d.key}`;
      const s = state.get<{ alerted: boolean; aboveSince: number | null }>(key) ?? { alerted: false, aboveSince: null };
      if (isLow(d)) {
        if (!s.alerted) {
          queue.push(`${key}:${t}`, d.kind === 'root'
            ? `💾 ${d.label} is low: ${size(d.free)} free — updates and backups need room`
            : `💾 Drive ${d.label} is low: ${size(d.free)} free of ${size(d.total ?? 0)} — ${deps.adminUrl}/folders`);
        }
        state.set(key, { alerted: true, aboveSince: null });
      } else if (s.alerted) {
        if (s.aboveSince === null) state.set(key, { alerted: true, aboveSince: t });
        else if (t - s.aboveSince >= REARM_MS) state.set(key, { alerted: false, aboveSince: null });
      }
    }
  }
  return { tick, source: queue.source };
}

/** Media drives: each root folder's disk (the longest disk path that holds it, never '/'), once per disk. */
export function readingsFrom(disks: { path: string; freeSpace: number; totalSpace: number }[], roots: string[]): DiskReading[] {
  const out = new Map<string, DiskReading>();
  const inside = (root: string, p: string): boolean => root === p || root.startsWith(p.endsWith('/') ? p : `${p}/`);
  for (const root of roots) {
    const disk = disks.filter((d) => d.path !== '/' && inside(root, d.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (disk && !out.has(disk.path)) out.set(disk.path, { key: disk.path, label: disk.path.replace(/^\/+/, '') || disk.path, free: disk.freeSpace, total: disk.totalSpace, kind: 'media' });
  }
  return [...out.values()];
}
