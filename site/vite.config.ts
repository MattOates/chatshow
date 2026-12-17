import { defineConfig } from 'vite';

// The project site: the landing page with a live chat. `npm run site` builds it into _site/, and
// TypeDoc adds the API reference at _site/api/. Relative base so it works under any Pages path.
export default defineConfig({
  base: './',
  build: { outDir: '../_site', emptyOutDir: true, target: 'es2022' },
});
