import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contrast, isThemeId, themeCss, THEMES, THEMES_END, THEMES_START, type ThemeVar } from '../src/themes';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const CSS = read('../src/theme.css');
const GUEST_CSS = read('../../../apps/guest/src/web/guest.css');

/** [text, background]: every place text sits on a theme colour. */
const PAIRS: [ThemeVar, ThemeVar][] = [
  ...(['bg', 's1', 's2', 's3', 'panel-a', 'panel-b', 'pill-a', 'pill-b', 'side-a', 'side-b', 'page-a', 'page-b'] as const).map((b) => ['tx', b] as [ThemeVar, ThemeVar]),
  ...(['bg', 's1', 's2', 's3', 'panel-a', 'panel-b'] as const).flatMap((b) => [['mut', b], ['dim', b]] as [ThemeVar, ThemeVar][]),
  ['on-ac', 'fill-a'], ['on-ac', 'fill-b'], ['pill-on-tx', 'pill-on-bg'],
  ['hi', 'panel-a'], ['hi', 'panel-b'], ['hi', 'side-a'],
  ['soft', 'pill-a'], ['soft', 'pill-b'], ['soft', 'side-a'], ['soft', 'side-b'],
  ['grp', 'side-a'], ['grp', 'side-b'], ['ac-tx', 'panel-a'], ['ac-soft', 'side-a'], ['ac-soft', 'side-b'],
  ...(['ok', 'wa', 'bad'] as const).flatMap((c) => [[c, 'bg'], [c, 'panel-a'], [c, 'panel-b'], [c, 's1']] as [ThemeVar, ThemeVar][]),
];

describe('themes', () => {
  it('16 themes with unique kebab-case ids, Brigarr Night first', () => {
    expect(THEMES).toHaveLength(16);
    expect(THEMES[0]!.id).toBe('brigarr-night');
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(16);
    for (const t of THEMES) expect(t.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    expect(THEMES.map((t) => t.name)).toEqual(['Brigarr Night', 'Brigarr Day', 'Midnight Blue', 'Forest', 'Ember', 'Rose', 'Ocean', 'Amethyst',
      'Dracula', 'Nord', 'Gruvbox', 'Solarized Light', 'Catppuccin', 'Tokyo Night', 'High Contrast Dark', 'High Contrast Light']);
  });

  it('every theme passes AA', () => {
    const fails: string[] = [];
    for (const t of THEMES) {
      for (const [fg, bg] of PAIRS) {
        const r = contrast(t.vars[fg], t.vars[bg]);
        if (r < 4.5) fails.push(`${t.id}: ${fg} ${t.vars[fg]} on ${bg} ${t.vars[bg]} = ${r.toFixed(2)}`);
      }
    }
    expect(fails).toEqual([]);
  });

  it('brigarr-night equals today’s colours', () => {
    expect(THEMES[0]!.vars).toEqual({
      bg: '#07090e', s1: '#0d1118', s2: '#131925', s3: '#1b2331', line: '#1f2836', tx: '#e8ecf3', mut: '#a0a9ba', dim: '#97a1b4',
      ac: '#7c6cf6', ac2: '#5b8cff', ok: '#34d399', wa: '#fbbf24', bad: '#f87171',
      hi: '#ffffff', soft: '#c4cbd8', grp: '#a9b2c6', 'ac-tx': '#b9b2ff', 'ac-soft': '#d9d4ff', 'on-ac': '#ffffff', 'fill-a': '#6553e6', 'fill-b': '#3b68e0',
      'pill-on-bg': '#ffffff', 'pill-on-tx': '#0b0f17', 'side-a': '#161d2d', 'side-b': '#0c111b', 'page-a': '#0c0f17', 'page-b': '#05070b',
      'panel-a': '#222c40', 'panel-b': '#161d2c', 'pill-a': '#222b3d', 'pill-b': '#171e2c', nest: '#0a0d14', hl: '#ffffff', sh: '#000000',
    });
  });

  it('theme.css carries exactly the generated theme blocks (run: node packages/ui/scripts/write-themes.mjs)', () => {
    const start = CSS.indexOf(THEMES_START);
    const end = CSS.indexOf(THEMES_END);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(CSS.slice(start, end + THEMES_END.length)).toBe(themeCss());
  });

  it('theme.css and guest.css have no hard-coded colours outside theme blocks', () => {
    const outside = CSS.slice(0, CSS.indexOf(THEMES_START)) + CSS.slice(CSS.indexOf(THEMES_END) + THEMES_END.length);
    const colour = /#[0-9a-f]{3,8}\b|rgba?\(\s*\d|hsla?\(\s*\d|\b(white|black)\b(?!-)/gi;
    const code = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code(outside).match(colour)).toBeNull();
    expect(code(GUEST_CSS).match(colour)).toBeNull();
  });

  it('isThemeId accepts only listed ids', () => {
    expect(isThemeId('nord')).toBe(true);
    expect(isThemeId('x'.repeat(500))).toBe(false);
    expect(isThemeId('nord; } body { display:none')).toBe(false);
    expect(isThemeId(3)).toBe(false);
  });
});
