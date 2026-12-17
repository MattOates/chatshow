import { defineConfig, type Plugin } from 'vite';
import { defaultSystem } from '@chakra-ui/react';
import pkg from '../package.json' with { type: 'json' };

// Chakra's own variables, from Chakra, so the demo's Chakra theme can't drift from the real one.
const toCss = (o: object): string => Object.entries(o).map(([k, v]) => (typeof v === 'object' ? `${k.replaceAll('&', '')}{${toCss(v)}}` : `${k}:${v};`)).join('');
const chakraTokens: Plugin = {
  name: 'chakra-tokens',
  resolveId: (id) => (id === 'virtual:chakra-tokens.css' ? '\0chakra-tokens.css' : undefined),
  load: (id) => (id === '\0chakra-tokens.css' ? toCss(defaultSystem.getTokenCss()) : undefined),
};

// The project site: the landing page with a live chat. `npm run site` builds it into _site/, and
// TypeDoc adds the API reference at _site/api/. Relative base so it works under any Pages path.
export default defineConfig({
  plugins: [chakraTokens],
  base: './',
  define: { __VERSION__: JSON.stringify(pkg.version) },
  build: { outDir: '../_site', emptyOutDir: true, target: 'es2022' },
});
