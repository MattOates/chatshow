// @vitest-environment node
/// <reference types="node" />
// The OpenTUI component, rendered headless: the same host as the element, with its header, dialogs,
// agent menu, Servers panel (cards, tool toggles), Context panel, `/` prompts, retry and edit.
import { afterEach, expect, it } from 'vitest';
import { createTestRenderer } from '@opentui/core/testing';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { McpServer } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { ChatShowRenderable } from '../src/tui';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
const say = (text: string) => turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' });
const helper = { name: 'Helper', instructions: 'Be brief.', mcpServers: [], skills: [], subAgents: [] };

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

async function mount(model: any, setup?: (s: McpServer) => void, opts: Record<string, unknown> = {}) {
  const server = new McpServer({ name: 'mem', version: '1' });
  server.registerTool('weather', { title: 'Weather', description: 'Weather now', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'sunny' }] }));
  setup?.(server);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const t = await createTestRenderer({ width: 100, height: 30 });
  destroy = () => t.renderer.destroy();
  const chat = new ChatShowRenderable(t.renderer, { model, servers: [{ name: 'mem', transport: c }], storageKey: '', ...opts } as any);
  t.renderer.root.add(chat);
  await chat.ready;
  const frame = async () => { await t.renderOnce(); return t.captureCharFrame(); };
  return { t, chat, frame, keys: t.mockInput };
}

it('chats, asking for tool approval in a dialog like the element', async () => {
  const model = new MockLanguageModelV4({ doStream: [turn({ type: 'tool-call', toolCallId: 'c1', toolName: 'mem__weather', input: '{}' }), say('It is **sunny**.')] });
  const { chat, frame, keys } = await mount(model);
  expect(await frame()).toContain('Select agent ▾');
  expect(await frame()).toContain('● Servers 1/1');

  await keys.typeText('weather?');
  keys.pressEnter();
  await expect.poll(frame).toContain('Run Weather?');
  expect(await frame()).toContain('Server: mem');
  expect(await frame()).toContain('a always allow');
  const done = new Promise<any[]>((res) => chat.once('message', res));
  keys.pressKey('y');

  const messages = await done;
  const shown = await frame();
  expect(shown).toContain('› weather?');
  expect(shown).toContain('⏺ Weather · mem');
  expect(shown).toContain('It is sunny.'); // markdown rendered, markers hidden
  expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
});

it('shows the Servers panel with the server and its tools, and switches a tool off', async () => {
  const { chat, frame, keys } = await mount(new MockLanguageModelV4({ doStream: [] }));
  keys.pressKey('F3');
  await expect.poll(frame).toContain('MCP servers');
  const shown = await frame();
  expect(shown).toContain('+ Add server…');
  expect(shown).toContain('● mem  [on] in use · page');
  expect(shown).toContain('[x] Weather');

  keys.pressArrow('down'); // the server
  await expect.poll(frame).toContain('in-process transport · Connected');
  keys.pressArrow('down'); // its tool
  await expect.poll(frame).toContain('Weather now');
  keys.pressKey(' ');
  await expect.poll(frame).toContain('[ ] Weather');
  expect(chat.host.context().tools.find((t) => t.tool.name === 'mem__weather')?.on).toBe(false);

  keys.pressEscape();
  await expect.poll(frame).not.toContain('+ Add server…');
});

it('previews a Server Card in the add form', async () => {
  const fetch = async (u: any) => String(u).endsWith('/server-card')
    ? new Response(JSON.stringify({ $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json', name: 'acme/tickets', title: 'Acme Tickets', version: '2.0.0', description: 'Support tickets' }), { headers: { 'content-type': 'application/mcp-server-card+json' } })
    : new Response('', { status: 404 });
  const { frame, keys } = await mount(new MockLanguageModelV4({ doStream: [] }), undefined, { fetch });
  keys.pressKey('F3');
  await expect.poll(frame).toContain('+ Add server…');
  keys.pressEnter();
  await expect.poll(frame).toContain('Add a server');
  await keys.typeText('https://acme.test/mcp');
  await expect.poll(frame, { timeout: 3000 }).toContain('Acme Tickets 2.0.0');
  expect(await frame()).toContain("The server's own description, from its server card.");
});

it('shows the Context panel: system prompt sections and tools', async () => {
  const { frame, keys } = await mount(new MockLanguageModelV4({ doStream: [] }), undefined, { agent: helper });
  expect(await frame()).toContain('Helper ▾');
  keys.pressKey('F4');
  await expect.poll(frame).toContain('System prompt');
  const shown = await frame();
  expect(shown).toContain('Agent “Helper” instructions');
  expect(shown).toContain('Tools · 1 of 1 on');
  expect(shown).toContain('[x] mem__weather');
});

it('switches agent from the agent menu', async () => {
  const { chat, frame, keys } = await mount(new MockLanguageModelV4({ doStream: [] }), undefined, { agent: helper });
  keys.pressKey('F2');
  await expect.poll(frame).toContain('Load agent folder…');
  expect(await frame()).toContain('✓ Helper');
  keys.pressEnter(); // No agent
  await expect.poll(frame).toContain('Select agent ▾');
  expect(chat.host.config).toBeUndefined();
  expect(await frame()).toContain('— No agent —');
});

it('runs a / prompt from the composer menu, asking its arguments in a form', async () => {
  const model = new MockLanguageModelV4({ doStream: [say('Here is a haiku.')] });
  const { frame, keys } = await mount(model, (s) => s.registerPrompt('haiku', { description: 'Write a haiku', argsSchema: z.object({ topic: z.string() }) },
    ({ topic }: any) => ({ messages: [{ role: 'user', content: { type: 'text', text: `A haiku about ${topic}` } }] })));
  await keys.typeText('/hai');
  await expect.poll(frame).toContain('/haiku  Write a haiku · mem');
  keys.pressEnter();
  await expect.poll(frame).toContain('topic *');
  await keys.typeText('rain');
  keys.pressEnter();
  await expect.poll(frame).toContain('Here is a haiku.');
  expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain('A haiku about rain');
});

it('retries a failed turn with Ctrl+R and edits the last message with ↑', async () => {
  let n = 0;
  const model = new MockLanguageModelV4({ doStream: async () => { if (n++ === 0) throw new Error('rate limited'); return say('worked'); } });
  const { frame, keys, chat } = await mount(model);
  await keys.typeText('hi');
  keys.pressEnter();
  await expect.poll(frame).toContain('! rate limited  (Ctrl+R retries)');
  keys.pressKey('r', { ctrl: true });
  await expect.poll(frame).toContain('worked');

  keys.pressArrow('up');
  await expect.poll(frame).not.toContain('worked');
  expect((chat as any).input.value).toBe('hi');
});

it('loads an agent folder by path and installs it through the same review', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(join(tmpdir(), 'chatshow-tui-'));
  await writeFile(join(dir, 'AGENTS.md'), '---\nname: Folder agent\n---\nBe brief.');
  await writeFile(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { tickets: { url: 'http://127.0.0.1:9/mcp' } } }));
  const fetch = async () => new Response('', { status: 404 });
  const { chat, frame, keys } = await mount(new MockLanguageModelV4({ doStream: [] }), undefined, { fetch });
  keys.pressKey('F2');
  await expect.poll(frame).toContain('Load agent folder…');
  keys.pressArrow('down');
  keys.pressEnter();
  await expect.poll(frame).toContain('Path');
  await keys.typeText(dir);
  keys.pressEnter();
  await expect.poll(frame).toContain('Install agent');
  const shown = await frame();
  expect(shown).toContain('Loaded from a folder on this device.');
  expect(shown).toContain('tickets  http://127.0.0.1:9/mcp');
  expect(shown).toContain('[x]');
  keys.pressKey(' '); // untick the server
  keys.pressEnter();
  await expect.poll(() => chat.host.config?.instructions).toBe('Be brief.');
  expect(chat.host.config!.mcpServers).toEqual([]); // not approved, not connected
});

it('shows an AG-UI agent’s endpoint and shared state in the Context panel, and answers its interrupts', async () => {
  const sse = (events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  let n = 0;
  const fetch = async (_u: any, init: any) => {
    const { threadId, runId, resume } = JSON.parse(init.body);
    return sse(n++ === 0
      ? [{ type: 'RUN_STARTED', threadId, runId }, { type: 'STATE_SNAPSHOT', snapshot: { plan: 'ship' } },
          { type: 'RUN_FINISHED', threadId, runId, outcome: { type: 'interrupt', interrupts: [{ id: 'i1', reason: 'confirm', message: 'Ship it?' }] } }]
      : [{ type: 'RUN_STARTED', threadId, runId }, { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: `answer ${resume[0].status}` }, { type: 'TEXT_MESSAGE_END', messageId: 'm' }, { type: 'RUN_FINISHED', threadId, runId }]);
  };
  const { frame, keys } = await mount(undefined, undefined, { aguiUrl: 'https://agent.test/run', fetch });
  await keys.typeText('go');
  keys.pressEnter();
  await expect.poll(frame).toContain('Ship it?');
  keys.pressKey('y');
  await expect.poll(frame).toContain('answer resolved');
  keys.pressKey('F4');
  await expect.poll(frame).toContain('AG-UI agent https://agent.test/run · shared state');
});

it('is a front end for a backend: its reply shows, and Context says what it can’t', async () => {
  const transport = { reconnectToStream: async () => null, sendMessages: async () => convertArrayToReadableStream<any>([
    { type: 'start' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'hi from the backend' }, { type: 'text-end', id: '1' }, { type: 'finish' }]) };
  const { frame, keys } = await mount(undefined, undefined, { transport, chatId: 'c1' });
  await keys.typeText('go');
  keys.pressEnter();
  await expect.poll(frame).toContain('hi from the backend');
  keys.pressKey('F4');
  await expect.poll(frame).toContain('Your backend runs the chat');
});

it('shows Code Mode: run_code collapsed with its line count, nested calls, and the API in Context', async () => {
  const model = new MockLanguageModelV4({ doStream: [
    turn({ type: 'tool-call', toolCallId: 'rc', toolName: 'run_code', input: JSON.stringify({ code: "const w = await mem.weather();\nreturn w" }) }), say('All done.'),
  ] });
  const { frame, keys } = await mount(model, undefined, { codeMode: true, toolApproval: 'never' });
  await keys.typeText('go');
  keys.pressEnter();
  await expect.poll(frame).toContain('All done.');
  const f = await frame();
  expect(f).toContain('⏺ run_code · 2 lines of code (click to show)');
  expect(f).toContain('↳ ⏺ Weather · mem');
  keys.pressKey('F4');
  await expect.poll(frame).toContain('Code Mode · the model gets run_code');
});
