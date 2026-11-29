// Writes the generated theme blocks from src/themes.ts into src/theme.css (between the themes:start/end markers,
// or at the top of the file the first time). Run: node packages/ui/scripts/write-themes.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { themeCss, THEMES_END, THEMES_START } from '../src/themes.ts';

const file = fileURLToPath(new URL('../src/theme.css', import.meta.url));
const css = readFileSync(file, 'utf8');
const start = css.indexOf(THEMES_START);
const end = css.indexOf(THEMES_END);
const next = start >= 0 && end > start
  ? css.slice(0, start) + themeCss() + css.slice(end + THEMES_END.length)
  : `${themeCss()}\n${css}`;
writeFileSync(file, next);
console.log(`theme.css: ${start >= 0 ? 'updated' : 'added'} the theme blocks`);
