// The demo MCP server. It runs in the page itself (InMemoryTransport), so the site needs no backend.
import { McpServer, acceptedContent, completable, inputRequired } from '@modelcontextprotocol/server';
import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';
import { z } from 'zod';

const skills = await SkillsExtension.load(memorySkillFiles({
  'haiku/SKILL.md': '---\nname: haiku\ndescription: Write a haiku in the house style\n---\nWrite exactly three lines (5-7-5 syllables). End with an em dash and the word "fin". See style.md.',
  'haiku/style.md': 'House style: lowercase only, no punctuation except the closing em dash.',
  // A skill that also holds an agent config, so the host offers it as an installable agent.
  'pirate/SKILL.md': '---\nname: pirate\ndescription: Answer like a ship captain\n---\nAnswer everything in pirate speak.',
  'pirate/AGENTS.md': '---\nname: Pirate\ndescription: Answers like a ship captain\n---\nYou are a pirate captain. Answer everything in pirate speak.',
}));

// A tiny MCP App spoken over raw postMessage JSON-RPC, so it carries no SDK.
const COUNTER_HTML = `<!doctype html><html><head><style>
  body { font-family: var(--font-sans, system-ui); color: var(--color-text-primary, #222); background: var(--color-background-secondary, #f5f5f5); margin: 0; padding: 16px; }
  button { font: inherit; padding: 6px 12px; border-radius: var(--border-radius-md, 8px); border: 1px solid var(--color-border-primary, #ccc); background: var(--color-background-primary, #fff); color: inherit; cursor: pointer; }
  .n { font-size: 2rem; font-weight: 600; margin: 0 12px; }
</style></head><body>
  <div><button id="dec">−</button><span class="n" id="n">0</span><button id="inc">+</button> <button id="ask">Ask the model about this number</button></div>
  <script>
    let id = 0; const pending = {};
    const rpc = (method, params) => new Promise((res) => { const i = ++id; pending[i] = res; parent.postMessage({ jsonrpc: '2.0', id: i, method, params }, '*'); });
    const notify = (method, params) => parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
    const n = document.getElementById('n'); let value = 0;
    const set = (v) => { value = v; n.textContent = v; rpc('ui/update-model-context', { structuredContent: { counter: v } }); };
    addEventListener('message', (e) => {
      const m = e.data; if (!m || m.jsonrpc !== '2.0') return;
      if (m.id && pending[m.id]) { pending[m.id](m.result ?? m.error); delete pending[m.id]; return; }
      if (m.method === 'ui/notifications/tool-result') set(m.params.structuredContent?.start ?? 0);
      if (m.method === 'ui/notifications/host-context-changed' || m.method === 'ui/notifications/tool-input') {}
      if (m.id && m.method === 'ui/resource-teardown') parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*');
      if (m.id && m.method === 'ping') parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*');
    });
    document.getElementById('inc').onclick = async () => { const r = await rpc('tools/call', { name: 'add', arguments: { a: value, b: 1 } }); set(r.structuredContent.sum); };
    document.getElementById('dec').onclick = async () => { const r = await rpc('tools/call', { name: 'add', arguments: { a: value, b: -1 } }); set(r.structuredContent.sum); };
    document.getElementById('ask').onclick = () => rpc('ui/message', { role: 'user', content: [{ type: 'text', text: 'Tell me a fun fact about the number ' + value }] });
    (async () => {
      const r = await rpc('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'counter', version: '1.0.0' }, appCapabilities: {} });
      for (const [k, v] of Object.entries(r.hostContext?.styles?.variables ?? {})) if (v) document.documentElement.style.setProperty(k, v);
      notify('ui/notifications/initialized', {});
      notify('ui/notifications/size-changed', { height: document.body.scrollHeight });
    })();
  </script>
</body></html>`;

export function createDemoServer() {
  const server = new McpServer({ name: 'demo', version: '1.0.0' }, { instructions: 'Demo server for Chatshow.' });
  skills.attach(server);

  server.registerTool('add', {
    title: 'Add numbers', description: 'Add two numbers', annotations: { readOnlyHint: true },
    inputSchema: z.object({ a: z.number(), b: z.number() }), outputSchema: z.object({ sum: z.number() }),
  }, async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }], structuredContent: { sum: a + b } }));

  const confirm = z.object({ env: z.enum(['staging', 'production']).describe('Target'), confirm: z.boolean().describe('Really deploy?') });
  server.registerTool('deploy', {
    title: 'Deploy', description: 'Deploy the app (asks the user to confirm)', inputSchema: z.object({ version: z.string() }),
  }, async ({ version }, ctx) => {
    const ok = acceptedContent(ctx.mcpReq.inputResponses, 'confirm', confirm);
    if (!ok) return inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message: `Deploy ${version}?`, requestedSchema: confirm }) } });
    return { content: [{ type: 'text', text: ok.confirm ? `Deployed ${version} to ${ok.env}` : 'Deployment cancelled by user' }] };
  });

  server.registerTool('show_counter', {
    title: 'Counter', description: 'Show an interactive counter app', annotations: { readOnlyHint: true },
    inputSchema: z.object({ start: z.number().default(0) }), _meta: { ui: { resourceUri: 'ui://demo/counter.html' } },
  }, async ({ start }) => ({ content: [{ type: 'text', text: `Counter shown, starting at ${start}` }], structuredContent: { start } }));

  server.registerResource('counter-app', 'ui://demo/counter.html', { mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: COUNTER_HTML }],
  }));

  server.registerResource('readme', 'demo://readme', { title: 'Project README', mimeType: 'text/markdown' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'text/markdown', text: '# Demo project\nThe launch codename is BLUE HERON.' }],
  }));

  server.registerPrompt('review', {
    title: 'Code review', description: 'Review code in a language',
    argsSchema: z.object({ language: completable(z.string(), (v) => ['typescript', 'python', 'rust', 'go'].filter((l) => l.startsWith(v))) }),
  }, ({ language }) => ({ messages: [{ role: 'user', content: { type: 'text', text: `Give me three ${language} code review tips.` } }] }));

  return server;
}
