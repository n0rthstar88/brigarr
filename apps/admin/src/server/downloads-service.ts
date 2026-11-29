import type { QueueItem, SabQueueSlot } from '@brigarr/clients';

/** The admin Downloads page: what SABnzbd and the apps are downloading now, and what waits for James. Read only. */
export interface DownloadsView {
  sab: SabQueueSlot[] | null;
  sonarr: QueueItem[] | null;
  radarr: QueueItem[] | null;
  held: number;
  stuck: number;
  errors: string[];
}

export function createDownloadsService(deps: {
  sab: { queue(): Promise<SabQueueSlot[]> } | null;
  arr: Record<'sonarr' | 'radarr', { queue(): Promise<QueueItem[]> }>;
  heldWaiting(): number;
  stuck(): Promise<number>;
}) {
  async function view(): Promise<DownloadsView> {
    const errors: string[] = [];
    const safe = async <T>(name: string, f: () => Promise<T>): Promise<T | null> => {
      try { return await f(); } catch { errors.push(`${name} didn't answer.`); return null; }
    };
    const [sab, sonarr, radarr, stuck] = await Promise.all([
      deps.sab ? safe('SABnzbd', () => deps.sab!.queue()) : Promise.resolve(null),
      safe('Sonarr', () => deps.arr.sonarr.queue()),
      safe('Radarr', () => deps.arr.radarr.queue()),
      deps.stuck().catch(() => 0),
    ]);
    return { sab, sonarr, radarr, held: deps.heldWaiting(), stuck, errors: errors.sort() };
  }
  return { view };
}

export type DownloadsService = ReturnType<typeof createDownloadsService>;
