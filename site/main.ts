import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/jetbrains-mono';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import '../src/element.js'; // registers <chat-show> (see sideEffects in package.json)
import m3css from '../themes/material3.css?inline';
import primercss from '../themes/primer.css?inline';
import chakracss from '../themes/chakra.css?inline';
import 'virtual:chakra-tokens.css'; // what ChakraProvider puts on a real page
import { createDemoServer } from './server.js';

const chat = document.querySelector('chat-show')!;

// The demo server lives in this page, so the static site needs no backend.
// ponytail: an in-memory transport connects once; Retry in the Servers panel can't reconnect it.
const [client, server] = InMemoryTransport.createLinkedPair();
await createDemoServer().connect(server);
chat.servers = [{ name: 'demo', transport: client }];
chat.addEventListener('chatshow-log', (e) => console.log('[mcp]', e.detail));

// Design-system switch: each theme file is a plain mapping onto chatshow's tokens.
const themes: Record<string, { css: string; snippet: string }> = {
  '': { css: '', snippet: `chat-show {\n  --color-background-primary: #ffffff;\n  --color-text-primary: #1d2633;\n  --chatshow-color-accent: #1d2633;\n  /* …or keep the defaults */\n}` },
  m3: { css: m3css, snippet: `@import 'chatshow/themes/material3.css';\n\n/* maps --md-sys-color-* onto the chat, e.g. */\nchat-show { --chatshow-color-accent: var(--md-sys-color-primary); }` },
  primer: { css: primercss, snippet: `@import 'chatshow/themes/primer.css';\n\n/* maps Primer's functional colours, e.g. */\nchat-show { --chatshow-color-accent: var(--button-primary-bgColor-rest); }` },
  chakra: { css: chakracss, snippet: `import 'chatshow/themes/chakra.css';\n\n// follows your Chakra v3 theme, colour mode and colorPalette\n<Box colorPalette="teal">\n  <chat-show servers={servers} />\n</Box>` },
};
// Chakra's dark mode is a class on the page; this one follows the system setting.
const dark = matchMedia('(prefers-color-scheme: dark)');
const setDark = () => document.documentElement.classList.toggle('dark', dark.matches);
dark.addEventListener('change', setDark);
setDark();
const style = document.head.appendChild(document.createElement('style'));
const code = document.getElementById('theme-code')!;
const apply = (key: string) => {
  style.textContent = themes[key].css;
  code.textContent = themes[key].snippet;
  history.replaceState(null, '', key ? `?theme=${key}` : location.pathname);
};
const initial = new URLSearchParams(location.search).get('theme') ?? '';
const radios = document.querySelectorAll<HTMLInputElement>('#theme input');
for (const r of radios) {
  r.checked = r.value === (initial in themes ? initial : '');
  r.addEventListener('change', () => apply(r.value));
}
apply(initial in themes ? initial : '');
