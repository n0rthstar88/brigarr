/**
 * Phase 8c: colour themes. Themes only change colours. This file is the source: `scripts/write-themes.mjs` writes the
 * `[data-theme]` blocks into theme.css, and a test keeps the two equal. A theme is picked by id from this fixed list, never
 * free-form colours (the guest site is public).
 */

export const THEME_VARS = [
  'bg', 's1', 's2', 's3', 'line', 'tx', 'mut', 'dim', 'ac', 'ac2', 'ok', 'wa', 'bad',
  /** Bright text: headings, hovered items. */ 'hi',
  /** Item and pill text. */ 'soft',
  /** Sidebar group headings. */ 'grp',
  /** Accent-tinted text (table headings) and the count badge text. */ 'ac-tx', 'ac-soft',
  /** Text on the filled accent (buttons, the current item, the on tab) and the fill's two ends. */ 'on-ac', 'fill-a', 'fill-b',
  /** The selected pill. */ 'pill-on-bg', 'pill-on-tx',
  'side-a', 'side-b', 'page-a', 'page-b', 'panel-a', 'panel-b', 'pill-a', 'pill-b',
  /** A panel inside a panel. */ 'nest',
  /** Highlight edges and soft tints (white on dark themes), and shadows. */ 'hl', 'sh',
] as const;
export type ThemeVar = (typeof THEME_VARS)[number];

/** Variables also written as `r,g,b` (`--ac-rgb`) for see-through tints: `rgba(var(--ac-rgb), .2)`. */
export const RGB_VARS: readonly ThemeVar[] = ['bg', 'ac', 'ac2', 'ok', 'wa', 'bad', 'nest', 'hl', 'sh'];

export interface Theme { id: string; name: string; dark: boolean; vars: Record<ThemeVar, string> }

function hex(h: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(h);
  if (!m) throw new Error(`not a #rrggbb colour: ${h}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbOf(h: string): string {
  return hex(h).join(',');
}

/** a moved t of the way to b. */
export function mix(a: string, b: string, t: number): string {
  const x = hex(a);
  const y = hex(b);
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG 2 contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = hex(h).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hiL, loL] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (hiL + 0.05) / (loL + 0.05);
}

interface Base { bg: string; s1: string; s2: string; s3: string; line: string; tx: string; mut: string; dim?: string; ac: string; ac2: string; ok: string; wa: string; bad: string; fillA: string; fillB: string; onAc?: string }

function core(p: Base) {
  return { bg: p.bg, s1: p.s1, s2: p.s2, s3: p.s3, line: p.line, tx: p.tx, mut: p.mut, dim: p.dim ?? p.mut, ac: p.ac, ac2: p.ac2, ok: p.ok, wa: p.wa, bad: p.bad, 'fill-a': p.fillA, 'fill-b': p.fillB, 'on-ac': p.onAc ?? '#ffffff' };
}

function dark(id: string, name: string, p: Base & Partial<Record<ThemeVar, string>>): Theme {
  const { bg, s1, s2, s3, tx, mut, ac } = p;
  return { id, name, dark: true, vars: {
    ...core(p),
    hi: '#ffffff', soft: mix(mut, tx, 0.5), grp: mut, 'ac-tx': mix(ac, '#ffffff', 0.45), 'ac-soft': mix(ac, '#ffffff', 0.7),
    'pill-on-bg': tx, 'pill-on-tx': bg, 'side-a': s2, 'side-b': s1, 'page-a': s1, 'page-b': bg,
    'panel-a': s3, 'panel-b': s2, 'pill-a': s3, 'pill-b': s2, nest: bg, hl: '#ffffff', sh: '#000000',
    ...pick(p),
  } };
}

function light(id: string, name: string, p: Base & Partial<Record<ThemeVar, string>>): Theme {
  const { s1, s2, tx, mut, ac, bg } = p;
  return { id, name, dark: false, vars: {
    ...core(p),
    hi: tx, soft: mix(mut, tx, 0.5), grp: mut, 'ac-tx': mix(ac, '#000000', 0.35), 'ac-soft': mix(ac, '#000000', 0.45),
    'pill-on-bg': tx, 'pill-on-tx': s1, 'side-a': s1, 'side-b': s2, 'page-a': bg, 'page-b': s2,
    'panel-a': s1, 'panel-b': mix(s1, s2, 0.5), 'pill-a': s1, 'pill-b': s2, nest: s2, hl: '#000000', sh: '#4a5568',
    ...pick(p),
  } };
}

/** Explicit per-theme overrides of derived values (anything named like a ThemeVar). */
function pick(p: object): Partial<Record<ThemeVar, string>> {
  const given = p as Record<string, string | undefined>;
  const out: Partial<Record<ThemeVar, string>> = {};
  for (const v of THEME_VARS) {
    const x = given[v];
    if (x !== undefined && !['bg', 's1', 's2', 's3', 'line', 'tx', 'mut', 'dim', 'ac', 'ac2', 'ok', 'wa', 'bad'].includes(v)) out[v] = x;
  }
  return out;
}

export const THEMES: readonly Theme[] = [
  // Today's look (UI polish 0.4.1), value for value.
  { id: 'brigarr-night', name: 'Brigarr Night', dark: true, vars: {
    bg: '#07090e', s1: '#0d1118', s2: '#131925', s3: '#1b2331', line: '#1f2836', tx: '#e8ecf3', mut: '#a0a9ba', dim: '#97a1b4',
    ac: '#7c6cf6', ac2: '#5b8cff', ok: '#34d399', wa: '#fbbf24', bad: '#f87171',
    hi: '#ffffff', soft: '#c4cbd8', grp: '#a9b2c6', 'ac-tx': '#b9b2ff', 'ac-soft': '#d9d4ff', 'on-ac': '#ffffff', 'fill-a': '#6553e6', 'fill-b': '#3b68e0',
    'pill-on-bg': '#ffffff', 'pill-on-tx': '#0b0f17', 'side-a': '#161d2d', 'side-b': '#0c111b', 'page-a': '#0c0f17', 'page-b': '#05070b',
    'panel-a': '#222c40', 'panel-b': '#161d2c', 'pill-a': '#222b3d', 'pill-b': '#171e2c', nest: '#0a0d14', hl: '#ffffff', sh: '#000000',
  } },
  light('brigarr-day', 'Brigarr Day', { bg: '#f4f6fb', s1: '#ffffff', s2: '#eef1f7', s3: '#e3e8f1', line: '#d5dbe6', tx: '#141a26', mut: '#4f596b',
    ac: '#5b4ad6', ac2: '#2f5fd0', ok: '#0f7a52', wa: '#8a5a00', bad: '#b42323', fillA: '#5141d0', fillB: '#2b58c8' }),
  dark('midnight-blue', 'Midnight Blue', { bg: '#050a18', s1: '#0a1226', s2: '#101b35', s3: '#172544', line: '#1d2c4d', tx: '#e6edf9', mut: '#9fb0cc',
    ac: '#4f8cff', ac2: '#38bdf8', ok: '#34d399', wa: '#fbbf24', bad: '#f87171', fillA: '#2f5fd8', fillB: '#1d6fb0' }),
  dark('forest', 'Forest', { bg: '#06100b', s1: '#0b1912', s2: '#11241a', s3: '#173023', line: '#1d3a2a', tx: '#e5f2ea', mut: '#9fbcab',
    ac: '#34c77b', ac2: '#8bd450', ok: '#4ade80', wa: '#facc15', bad: '#f87171', fillA: '#16804a', fillB: '#2f7d1f' }),
  dark('ember', 'Ember', { bg: '#120806', s1: '#1c0e0a', s2: '#27150f', s3: '#331c14', line: '#3d2219', tx: '#f7ebe6', mut: '#c4a89d',
    ac: '#ff7a3d', ac2: '#ffb347', ok: '#4ade80', wa: '#fcd34d', bad: '#fb7185', fillA: '#b13f16', fillB: '#9a5200' }),
  dark('rose', 'Rose', { bg: '#13070c', s1: '#1d0c13', s2: '#29121c', s3: '#351826', line: '#401d2e', tx: '#f9e8ef', mut: '#c9a3b3',
    ac: '#f472b6', ac2: '#fb7185', ok: '#4ade80', wa: '#fcd34d', bad: '#fca5a5', fillA: '#b0306a', fillB: '#b02f45' }),
  dark('ocean', 'Ocean', { bg: '#03111a', s1: '#071a26', s2: '#0b2433', s3: '#102f41', line: '#15384d', tx: '#e3f4fa', mut: '#93b9c9',
    ac: '#22c3d6', ac2: '#3b9cff', ok: '#34d399', wa: '#fbbf24', bad: '#f87171', fillA: '#0b6f7d', fillB: '#1f5fbd' }),
  dark('amethyst', 'Amethyst', { bg: '#0d0716', s1: '#150c22', s2: '#1e122f', s3: '#28193d', line: '#301f48', tx: '#f0e9fb', mut: '#b5a3cf',
    ac: '#a66bff', ac2: '#d36bff', ok: '#34d399', wa: '#fbbf24', bad: '#f87171', fillA: '#7339d0', fillB: '#9232b8' }),
  dark('dracula', 'Dracula', { bg: '#1e1f29', s1: '#282a36', s2: '#30323f', s3: '#383a4a', line: '#44475a', tx: '#f8f8f2', mut: '#c0c4d6',
    ac: '#bd93f9', ac2: '#ff79c6', ok: '#50fa7b', wa: '#f1fa8c', bad: '#ff8a8a', fillA: '#7445c4', fillB: '#a83a76' }),
  dark('nord', 'Nord', { bg: '#242933', s1: '#2e3440', s2: '#3b4252', s3: '#434c5e', line: '#4c566a', tx: '#eceff4', mut: '#c8cfdc',
    ac: '#88c0d0', ac2: '#81a1c1', ok: '#b4cf9d', wa: '#ebcb8b', bad: '#f2b3b9', fillA: '#35647f', fillB: '#45628f' }),
  dark('gruvbox', 'Gruvbox', { bg: '#1d2021', s1: '#282828', s2: '#32302f', s3: '#3c3836', line: '#504945', tx: '#ebdbb2', mut: '#cbbd9f',
    ac: '#fe8019', ac2: '#fabd2f', ok: '#b8bb26', wa: '#fabd2f', bad: '#fd8a7d', fillA: '#9a470b', fillB: '#7f5f00' }),
  light('solarized-light', 'Solarized Light', { bg: '#fdf6e3', s1: '#fffbef', s2: '#eee8d5', s3: '#e6dfc8', line: '#d9d1b8', tx: '#073642', mut: '#4b5b5f',
    ac: '#268bd2', ac2: '#6c71c4', ok: '#566800', wa: '#7d5800', bad: '#b8261d', fillA: '#1d6aa1', fillB: '#4f54a3' }),
  dark('catppuccin', 'Catppuccin', { bg: '#11111b', s1: '#181825', s2: '#1e1e2e', s3: '#313244', line: '#45475a', tx: '#cdd6f4', mut: '#b0b7d0',
    ac: '#cba6f7', ac2: '#89b4fa', ok: '#a6e3a1', wa: '#f9e2af', bad: '#f38ba8', fillA: '#7347bd', fillB: '#3866b8' }),
  dark('tokyo-night', 'Tokyo Night', { bg: '#16161e', s1: '#1a1b26', s2: '#1f2335', s3: '#292e42', line: '#3b4261', tx: '#c8d1f7', mut: '#adb5d9',
    ac: '#7aa2f7', ac2: '#bb9af7', ok: '#9ece6a', wa: '#e0af68', bad: '#f7768e', fillA: '#3a5bbd', fillB: '#7048bd' }),
  dark('high-contrast-dark', 'High Contrast Dark', { bg: '#000000', s1: '#0a0a0a', s2: '#141414', s3: '#1f1f1f', line: '#8a8a8a', tx: '#ffffff', mut: '#e0e0e0',
    ac: '#ffd400', ac2: '#00e5ff', ok: '#3dff8a', wa: '#ffd400', bad: '#ff7b7b', fillA: '#ffd400', fillB: '#ffe866', onAc: '#000000',
    soft: '#f0f0f0', 'ac-tx': '#ffe566', 'ac-soft': '#fff3b0' }),
  light('high-contrast-light', 'High Contrast Light', { bg: '#ffffff', s1: '#ffffff', s2: '#f2f2f2', s3: '#e6e6e6', line: '#4d4d4d', tx: '#000000', mut: '#262626',
    ac: '#0033cc', ac2: '#6600cc', ok: '#006b2e', wa: '#6b4d00', bad: '#b00000', fillA: '#0033cc', fillB: '#4b0099' }),
];

export type ThemeId = string;
export const DEFAULT_THEME = 'brigarr-night';

/** Put a theme on the page (the CSS picks it up from <html data-theme>). Unknown ids fall back to the default. */
export function applyTheme(id: unknown, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = isThemeId(id) ? id : DEFAULT_THEME;
}

export function isThemeId(x: unknown): x is ThemeId {
  return typeof x === 'string' && THEMES.some((t) => t.id === x);
}

/** Colours that stay the same in every theme: text over poster images (always dark behind it). */
export const FIXED_VARS: Record<string, string> = {
  'poster-tx': '#e8ecf3', 'poster-sub': '#cbd2dd', 'poster-shade-rgb': '0,0,0', 'poster-badge-rgb': '10,12,18',
};

export const THEMES_START = '/* themes:start — written by packages/ui/scripts/write-themes.mjs from src/themes.ts; edit themes.ts, not this block */';
export const THEMES_END = '/* themes:end */';

function block(sel: string, t: Theme): string {
  const decl = THEME_VARS.map((v) => `--${v}: ${t.vars[v]};`);
  const rgb = RGB_VARS.map((v) => `--${v}-rgb: ${rgbOf(t.vars[v])};`);
  return `${sel} {\n  ${decl.join(' ')}\n  ${rgb.join(' ')}\n  color-scheme: ${t.dark ? 'dark' : 'light'};\n}`;
}

/** The generated part of theme.css: the default on :root, then one block per theme, then the fixed colours. */
export function themeCss(): string {
  const [first, ...rest] = THEMES;
  const fixed = Object.entries(FIXED_VARS).map(([k, v]) => `--${k}: ${v};`).join(' ');
  return [
    THEMES_START,
    block(`:root, [data-theme="${first!.id}"]`, first!),
    ...rest.map((t) => block(`[data-theme="${t.id}"]`, t)),
    `:root { ${fixed} }`,
    THEMES_END,
  ].join('\n');
}
