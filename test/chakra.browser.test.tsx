// <chat-show> in a real Chakra UI v3 app (React, in Chrome): the bundled mapping, colour mode, colour
// palettes, custom themes, the typed TSX element, and MCP Apps following the theme.
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Box, ChakraProvider, createSystem, defaultConfig, defaultSystem } from '@chakra-ui/react';
import { McpServer } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { z } from 'zod';
import '../src/element';
import type { ChatShow } from '../src/element';
import type { ChatShowProps } from '../src/react';
import { TOKENS } from '../src/theme';
import '../themes/chakra.css';
import css from '../themes/chakra.css?raw';

const themes = import.meta.glob<string>('../themes/*.css', { query: '?raw', import: 'default', eager: true });

const html = document.documentElement;
let root: Root;
beforeEach(() => { const div = document.body.appendChild(document.createElement('div')); div.style.height = '600px'; root = createRoot(div); });
afterEach(() => { root.unmount(); document.body.innerHTML = ''; html.className = ''; });

async function show(props: ChatShowProps = {}, system = defaultSystem, colorPalette?: string) {
  root.render(<ChakraProvider value={system}><Box colorPalette={colorPalette} height="100%"><chat-show storageKey="" {...props} /></Box></ChakraProvider>);
  await expect.poll(() => document.querySelector('chat-show')?.shadowRoot?.querySelector('.send')).toBeTruthy();
  return document.querySelector('chat-show')!;
}
/** A CSS colour as the browser computes it. */
const rgb = (value: string) => { const d = document.body.appendChild(document.createElement('div')); d.style.color = value; const c = getComputedStyle(d).color; d.remove(); return c; };
const chakra = (token: string) => rgb(`var(--chakra-colors-${token})`);
const send = (el: ChatShow) => getComputedStyle(el.shadowRoot!.querySelector('.send')!);

it('maps every colour, font, radius and shadow to a variable Chakra defines', async () => {
  const el = await show();
  const names = [...css.matchAll(/var\((--chakra-[\w-]+)/g)].map((m) => m[1]);
  expect(names.length).toBeGreaterThan(30);
  // The palette's variables exist only where a `colorPalette` applies; they have fallbacks.
  const missing = names.filter((n) => !n.includes('color-palette') && !getComputedStyle(el).getPropertyValue(n));
  expect(missing).toEqual([]);
  expect(TOKENS.filter((t) => !css.includes(`  ${t}:`))).toEqual(['--border-width-regular']);
});

it('maps to the design system’s own variables in every theme, never to colour codes', () => {
  expect(Object.keys(themes).length).toBeGreaterThan(2);
  for (const [file, text] of Object.entries(themes)) expect(text.replace(/\/\*[\s\S]*?\*\//g, ''), file).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(/i);
});

it('follows Chakra’s colour mode, not the operating system', async () => {
  const el = await show();
  for (const mode of ['light', 'dark', 'light']) {
    html.className = mode;
    expect(getComputedStyle(el).colorScheme).toBe(mode);
    expect(getComputedStyle(el).backgroundColor).toBe(chakra('bg'));
    expect(getComputedStyle(el).color).toBe(chakra('fg'));
  }
  html.className = 'dark';
  expect(getComputedStyle(el).backgroundColor).toBe('rgb(9, 9, 11)');
});

it('uses the surrounding colorPalette for primary actions, else Chakra’s default', async () => {
  let el = await show();
  expect(send(el).backgroundColor).toBe(chakra('gray-solid'));
  el = await show({}, defaultSystem, 'teal');
  await expect.poll(() => send(el).backgroundColor).toBe(chakra('teal-solid'));
  expect(send(el).color).toBe(chakra('teal-contrast'));
});

it('follows a customised theme', async () => {
  const system = createSystem(defaultConfig, { theme: { tokens: { fonts: { body: { value: 'Georgia' } } }, semanticTokens: { colors: { bg: { DEFAULT: { value: '#123456' } } }, radii: { l2: { value: '11px' } } } } });
  const el = await show({}, system);
  await expect.poll(() => getComputedStyle(el).backgroundColor).toBe('rgb(18, 52, 86)');
  expect(getComputedStyle(el).fontFamily).toBe('Georgia');
  expect(getComputedStyle(el.shadowRoot!.querySelector('textarea')!).borderTopLeftRadius).toBe('11px');
});

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (reason: string, ...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: reason, raw: undefined }, usage }]) }) as any;

it('takes properties and events as React props, and keeps MCP Apps on the page’s theme', async () => {
  // The app reports each host context it gets by writing it to its model context.
  const app = `<script>
    const post = (m) => parent.postMessage({ jsonrpc: '2.0', ...m }, '*');
    const tell = (c) => post({ id: 'c' + Math.random(), method: 'ui/update-model-context', params: { structuredContent: { theme: c.theme, bg: c.styles?.variables?.['--color-background-primary'] } } });
    addEventListener('message', ({ data }) => {
      if (data.id === 1) { post({ method: 'ui/notifications/initialized' }); tell(data.result.hostContext); }
      if (data.method === 'ui/notifications/host-context-changed') tell(data.params);
    });
    post({ id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'a', version: '1' }, appCapabilities: {} } });
  </script>`;
  const server = new McpServer({ name: 'mem', version: '1' });
  server.registerTool('card', { description: 'Card', inputSchema: z.object({}), _meta: { ui: { resourceUri: 'ui://mem/card' } } }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
  server.registerResource('card', 'ui://mem/card', { mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: app }] }));
  const [transport, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const model = new MockLanguageModelV4({ doStream: [
    turn('tool-calls', { type: 'tool-call', toolCallId: 'c1', toolName: 'mem__card', input: '{}' }),
    turn('stop', { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'done' }, { type: 'text-end', id: 't' }),
  ] });
  const servers = [{ name: 'mem', transport }];
  let heard = 0;
  function Page() {
    const [turns, setTurns] = useState(0);
    heard = turns;
    return <ChakraProvider value={defaultSystem}><chat-show storageKey="" servers={servers} model={model} toolApproval="never" onchatshow-message={(e) => setTurns(e.detail.messages.length)} /></ChakraProvider>;
  }
  html.className = 'dark';
  root.render(<Page />);
  await expect.poll(() => document.querySelector('chat-show')?.conns[0]?.status).toBe('ready');
  const el = document.querySelector('chat-show')!;
  await el.send('go');
  await expect.poll(() => heard).toBeGreaterThan(0);
  const told = () => el.context().sections.map((x) => x.text).join('\n');
  await expect.poll(told, { timeout: 4000 }).toMatch(/"theme":"dark"/);
  html.className = 'light';
  await expect.poll(told).toMatch(/"theme":"light","bg":"#fff/i);
});
