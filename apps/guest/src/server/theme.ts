import { DEFAULT_THEME, isThemeId } from '@brigarr/ui/src/themes';
import type { GuestDb } from './db';

/** Phase 8c: each guest's colour theme, kept on their guest row so it follows them to every device. */
export interface ThemeStore {
  /** The guest's own theme, else the admin's default (`mine` says which). Signed out = the default. */
  get(guestId: number | null): Promise<{ theme: string; mine: boolean }>;
  /** null goes back to the admin's default. The caller has checked `theme` is a listed id. */
  set(guestId: number, theme: string | null): Promise<{ theme: string; mine: boolean }>;
}

const CACHE_MS = 60_000;

export function createThemeStore(o: { db: GuestDb; defaultTheme: () => Promise<string>; now?: () => number }): ThemeStore {
  const now = o.now ?? Date.now;
  let cached: { theme: string; at: number } | null = null;
  let failedAt: number | null = null;
  let inFlight: Promise<string> | null = null;
  async function ask(): Promise<string> {
    try {
      const t = await o.defaultTheme();
      cached = { theme: isThemeId(t) ? t : DEFAULT_THEME, at: now() };
      failedAt = null;
      return cached.theme;
    } catch {
      // The admin not answering must not break the page: last known default, else Brigarr Night. Polish #5: the failure
      // is remembered for a minute, so a public page load doesn't become one internal call each while the admin is down.
      failedAt = now();
      return cached?.theme ?? DEFAULT_THEME;
    }
  }
  async function fallback(): Promise<string> {
    if (cached && now() - cached.at < CACHE_MS) return cached.theme;
    if (failedAt !== null && now() - failedAt < CACHE_MS) return cached?.theme ?? DEFAULT_THEME;
    // One call at a time: everyone waiting shares it.
    inFlight ??= ask().finally(() => { inFlight = null; });
    return inFlight;
  }
  async function get(guestId: number | null) {
    if (guestId !== null) {
      const row = o.db.prepare('SELECT theme FROM guests WHERE id = ?').get(guestId) as { theme: string | null } | undefined;
      if (row?.theme && isThemeId(row.theme)) return { theme: row.theme, mine: true };
    }
    return { theme: await fallback(), mine: false };
  }
  return {
    get,
    async set(guestId, theme) {
      o.db.prepare('UPDATE guests SET theme = ? WHERE id = ?').run(theme, guestId);
      return get(guestId);
    },
  };
}
