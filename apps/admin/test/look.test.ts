import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db';
import { createLook } from '../src/server/look';

describe('admin default theme', () => {
  it('starts as Brigarr Night, saves a listed theme, refuses others', () => {
    const db = openDb(':memory:');
    const look = createLook(db);
    expect(look.get()).toEqual({ defaultTheme: 'brigarr-night' });
    expect(look.set('nord')).toEqual({ defaultTheme: 'nord' });
    expect(() => look.set('x'.repeat(500))).toThrow();
    expect(createLook(db).get()).toEqual({ defaultTheme: 'nord' });
  });

  it('a damaged stored value reads as the default', () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO settings (key, json) VALUES ('look', '{\"defaultTheme\":\"evil\"}')").run();
    expect(createLook(db).get()).toEqual({ defaultTheme: 'brigarr-night' });
  });
});
