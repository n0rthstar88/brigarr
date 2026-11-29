import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: { environmentMatchGlobs: [['test/web/**', 'jsdom']] },
});
