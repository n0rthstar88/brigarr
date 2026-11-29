import { DEFAULT_THEME, isThemeId } from '@brigarr/ui/src/themes';
import type { Database } from './db';

/** Phase 8c: the admin's default colour theme (admin panel, and the guest site for anyone who hasn't picked one). */
export interface Look {
  get(): { defaultTheme: string };
  /** Refuses an id that isn't in Brigarr's fixed list. */
  set(theme: string): { defaultTheme: string };
}

const KEY = 'look';

export function createLook(db: Database): Look {
  function get() {
    const row = db.prepare('SELECT json FROM settings WHERE key = ?').get(KEY) as { json: string } | undefined;
    let t: unknown = null;
    try { t = row ? (JSON.parse(row.json) as { defaultTheme?: unknown }).defaultTheme : null; } catch { t = null; }
    return { defaultTheme: isThemeId(t) ? t : DEFAULT_THEME };
  }
  return {
    get,
    set(theme) {
      if (!isThemeId(theme)) throw new Error('not a theme');
      db.prepare('INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json').run(KEY, JSON.stringify({ defaultTheme: theme }));
      return get();
    },
  };
}
