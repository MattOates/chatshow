// MCP Apps of a backend's own tools: the AI SDK marks the tool call, and the app's HTML and tool calls go through the page.
import { expect, it } from 'vitest';
import '../src/index';
import type { ChatShow } from '../src/element';

it('shows the MCP App of a tool the backend ran, and passes its tool calls to the backend', async () => {
  const el = document.createElement('chat-show') as ChatShow;
  const calls: any[] = [];
  const loaded: any[] = [];
  // A bare MCP App: the JSON-RPC handshake, then a tool call with the result it was given.
  const html = `<!doctype html><html><head></head><body><script>
    let id = 0; const send = (m) => parent.postMessage({ jsonrpc: '2.0', ...m }, '*');
    addEventListener('message', ({ data: m }) => {
      if (m.id === 1 && m.result) send({ method: 'ui/notifications/initialized', params: {} });
      if (m.method === 'ui/notifications/tool-result') send({ id: 2, method: 'tools/call', params: { name: 'refresh', arguments: { got: m.params.content[0].text } } });
    });
    send({ id: 1, method: 'ui/initialize', params: { appInfo: { name: 'a', version: '1' }, appCapabilities: {}, protocolVersion: '2026-01-26' } });
  </script></body></html>`;
  const chunks = [{ type: 'start' }, { type: 'tool-input-available', toolCallId: 't', toolName: 'dashboard', input: {}, dynamic: true, toolMetadata: { clientName: 'srv', app: { resourceUri: 'ui://srv/dash', mimeType: 'text/html;profile=mcp-app' } } },
    { type: 'tool-output-available', toolCallId: 't', output: { content: [{ type: 'text', text: '42 sales' }] }, dynamic: true }, { type: 'finish' }];
  Object.assign(el, {
    storageKey: '',
    transport: { reconnectToStream: async () => null, sendMessages: async () => new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); } }) },
    mcpApps: { loadResource: async (app: any) => { loaded.push(app); return { html }; }, callTool: async (p: any) => { calls.push(p); return { content: [] }; } },
  });
  document.body.append(el);
  await el.updateComplete;
  await el.send('sales?');
  await expect.poll(() => calls, { timeout: 5000 }).toEqual([{ name: 'refresh', arguments: { got: '42 sales' } }]);
  expect(loaded).toEqual([{ resourceUri: 'ui://srv/dash' }]);
  expect(el.shadowRoot!.querySelector('iframe')!.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  el.remove();
});
