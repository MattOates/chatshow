import { defineConfig } from 'vite';
import { playwright } from '@vitest/browser-playwright';
import pkg from './package.json' with { type: 'json' };

const deps = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies });

export default defineConfig({
  define: { __VERSION__: JSON.stringify(pkg.version) },
  build: {
    // chatshow: the element + core (browser). node: core + disk, stdio, readline. tui: the OpenTUI component. agui: the AG-UI client (optional). backend: helpers for the app's server route. cli: the `chatshow` command.
    lib: { entry: { chatshow: 'src/index.ts', node: 'src/node.ts', tui: 'src/tui.ts', agui: 'src/agui.ts', backend: 'src/backend.ts', cli: 'src/cli.ts' }, formats: ['es'], fileName: (_, name) => `${name}.js` },
    // Dependencies stay external so the host app's bundler dedupes them (ai, zod, the MCP SDK…).
    rollupOptions: { external: (id) => id.startsWith('node:') || deps.some((d) => id === d || id.startsWith(d + '/')) },
  },
  // OpenTUI's native core loads through Node's FFI (Node 26.4+), for the terminal component's tests.
  test: {
    projects: [
      { extends: true, test: { name: 'unit', environment: 'happy-dom', execArgv: ['--experimental-ffi'], exclude: ['**/node_modules/**', 'test/**/*.browser.test.{ts,tsx}'] } },
      // What happy-dom can't do (sandboxed iframes, workers, CSP), in headless Chrome: the installed one, no download.
      { extends: true, test: { name: 'browser', include: ['test/**/*.browser.test.{ts,tsx}'], browser: { enabled: true, headless: true, provider: playwright({ launchOptions: { channel: 'chrome' } }), instances: [{ browser: 'chromium' }] } } },
    ],
  },
});
