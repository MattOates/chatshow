// @vitest-environment node
// A `useChat` backend runs the loop. The backend here is the AI SDK's own server side (`streamText` →
// `toUIMessageStreamResponse`) behind a fetch stub, so the protocol is the real one, both ways.
import { afterEach, expect, it } from 'vitest';
import { DefaultChatTransport, convertToModelMessages, isStepCount, jsonSchema, streamText, tool, type ToolSet, type UIMessage } from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { McpServer } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { ChatHost } from '../src/host';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]): any => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
const say = (text: string) => turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' });
const call = (id: string, toolName: string, input: object) => ({ type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) });

/** The route from docs/backend.md: the backend's tools, plus the ones the page offers. */
function backend(doStream: any[], own: ToolSet = {}, toolApproval?: any) {
  const model = new MockLanguageModelV4({ doStream });
  const bodies: any[] = [];
  const fetch = async (_url: any, init?: any) => {
    const { messages, tools, system, ...rest } = JSON.parse(init.body);
    bodies.push({ messages, tools, system, ...rest });
    const page = Object.fromEntries(Object.entries<any>(tools ?? {}).map(([name, t]) => [name, tool({ description: t.description, inputSchema: jsonSchema(t.parameters) })]));
    const all = { ...page, ...own };
    const result = streamText({ model, messages: await convertToModelMessages(messages, { tools: all }), tools: all, toolApproval, stopWhen: isStepCount(5), abortSignal: init.signal });
    return result.toUIMessageStreamResponse({ originalMessages: messages, generateMessageId: () => `srv-${bodies.length}`, onError: (e) => `Backend says: ${(e as Error).message}` });
  };
  return { model, bodies, transport: new DefaultChatTransport<UIMessage>({ api: 'https://app.test/api/chat', headers: { authorization: 'Bearer test' }, fetch }) };
}

let host: ChatHost;
afterEach(() => host?.dispose());
async function start(b: ReturnType<typeof backend>, o: { page?: boolean; approval?: ChatHost['toolApproval']; messages?: UIMessage[]; id?: string } = {}) {
  host = new ChatHost();
  host.storageKey = '';
  host.transport = b.transport;
  host.toolApproval = o.approval ?? 'auto';
  if (o.id) host.chatId = o.id;
  host.initialMessages = o.messages;
  if (o.page) {
    const server = new McpServer({ name: 'mem', version: '1' });
    server.registerTool('weather', { description: 'Weather now', inputSchema: z.object({ city: z.string() }) }, async ({ city }) => ({ content: [{ type: 'text', text: `sunny in ${city}` }] }));
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    host.servers = [{ name: 'mem', transport: c }];
  }
  await host.start();
  if (o.page) await expect.poll(() => host.conns[0]?.status).toBe('ready');
  return host;
}
const cards = () => host.items.filter((i) => i.kind === 'tool').map((i: any) => [i.tool.name, i.result?.content[0].text]);
const text = () => host.items.filter((i) => i.kind === 'assistant').map((i: any) => i.text).join('|');
const errors = () => host.items.filter((i) => i.kind === 'error').map((i: any) => i.text);

it('is a plain front end without servers: the body is what useChat sends, and the backend’s tools show as cards', async () => {
  const b = backend([turn(call('s1', 'lookup', { q: 'x' })), say('Found it')], { lookup: tool({ inputSchema: z.object({ q: z.string() }), execute: async () => ({ hits: 3 }) }) });
  await start(b, { id: 'chat-7' });
  const seen: any[] = [];
  host.addEventListener('message', (e) => seen.push((e as CustomEvent).detail));
  await host.send('hi');
  expect(errors()).toEqual([]);
  expect(Object.keys(b.bodies[0]).filter((k) => b.bodies[0][k] !== undefined).sort()).toEqual(['id', 'messages', 'trigger']);
  expect(b.bodies[0]).toMatchObject({ id: 'chat-7', trigger: 'submit-message', messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }] });
  expect(cards()).toEqual([['lookup', '{\n  "hits": 3\n}']]);
  expect(text()).toBe('Found it');
  expect(b.bodies).toHaveLength(1);
  // Ids are kept, so a backend can store messages by id.
  expect(seen[0].chatId).toBe('chat-7');
  expect(seen[0].uiMessages.map((m: UIMessage) => m.id)).toEqual([b.bodies[0].messages[0].id, 'srv-1']);
  expect(seen[0].messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
});

it('mixes backend tools with the page’s MCP tools in one turn, approving the page’s here', async () => {
  const b = backend([turn(call('s1', 'lookup', {}), call('p1', 'mem__weather', { city: 'Oslo' })), say('Sunny'), say('Again')], { lookup: tool({ inputSchema: z.object({}), execute: async () => 'row 1' }) });
  await start(b, { page: true });
  const sent = host.send('weather?');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  expect((host.dialog as any).title).toBe('Run mem__weather?');
  (host.dialog as any).resolve(true);
  await sent;
  expect(errors()).toEqual([]);
  expect(b.bodies[0].tools.mem__weather).toMatchObject({ description: 'Weather now', parameters: { type: 'object' } });
  expect(cards()).toEqual([['lookup', 'row 1'], ['mem__weather', 'sunny in Oslo']]);
  expect(text()).toBe('Sunny');
  // The model on the backend got both results, and the turn stays one assistant message.
  expect(JSON.stringify(b.model.doStreamCalls[1].prompt)).toMatch(/row 1.*sunny in Oslo/);
  await host.send('more');
  expect(b.bodies[2].messages.map((m: UIMessage) => m.role)).toEqual(['user', 'assistant', 'user']);
});

it('tells the backend when a page tool is declined or fails', async () => {
  const b = backend([turn(call('p1', 'mem__weather', { city: 'Oslo' })), say('OK')]);
  await start(b, { page: true });
  const sent = host.send('go');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  (host.dialog as any).resolve(false);
  await sent;
  expect(b.bodies[1].messages.at(-1).parts.find((p: any) => p.toolCallId)).toMatchObject({ state: 'output-error', errorText: 'The user declined this tool call.' });
  expect(text()).toBe('OK');
});

it('asks for the approvals the backend requires, even with tool approval off, and sends the answer', async () => {
  let deleted = 0;
  const own = { remove: tool({ inputSchema: z.object({ id: z.number() }), execute: async () => { deleted++; return 'removed'; } }) };
  for (const ok of [true, false]) {
    deleted = 0;
    const b = backend([turn(call('a1', 'remove', { id: 4 })), say(ok ? 'Done' : 'Left it')], own, { remove: 'user-approval' });
    await start(b, { approval: 'never' });
    const sent = host.send('delete 4');
    await expect.poll(() => host.dialog?.kind).toBe('confirm');
    expect(host.dialog).toMatchObject({ title: 'Run remove?', note: 'Runs on the backend' });
    expect(deleted).toBe(0);
    (host.dialog as any).resolve(ok);
    await sent;
    expect(errors()).toEqual([]);
    expect(deleted).toBe(ok ? 1 : 0);
    expect(cards()).toEqual([['remove', ok ? 'removed' : 'The user declined this tool call.']]);
    expect(text()).toBe(ok ? 'Done' : 'Left it');
    host.dispose();
  }
});

it('opens a stored conversation, continues it under its ids, and switches to another', async () => {
  const stored: UIMessage[] = [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Earlier' }, { type: 'file', mediaType: 'image/png', filename: 'a.png', url: 'data:image/png;base64,AAAA' }] },
    { id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'dynamic-tool', toolName: 'lookup', toolCallId: 't', state: 'output-available', input: {}, output: 'old row' }, { type: 'step-start' }, { type: 'text', text: 'Before' }] },
  ];
  const b = backend([say('After'), say('Edited')]);
  await start(b, { id: 'c1', messages: stored });
  expect(host.items.map((i) => i.kind)).toEqual(['user', 'tool', 'assistant']);
  expect(host.items[0]).toMatchObject({ text: 'Earlier', attachments: [{ name: 'a.png', data: 'AAAA' }] });
  await host.send('next');
  expect(errors()).toEqual([]);
  expect(b.bodies[0].messages.slice(0, 2)).toEqual(stored);
  // Editing takes the message and its reply out of what the backend gets.
  expect(host.editLast()!.text).toBe('next');
  await host.send('edited');
  expect(b.bodies[1].messages.map((m: UIMessage) => m.parts.map((p: any) => p.text ?? '').join(''))).toEqual(['Earlier', 'Before', 'edited']);
  await host.openChat('c2');
  expect([host.items, host.messages, host.uiMessages, host.chatId]).toEqual([[], [], [], 'c2']);
  host.clear();
  expect(host.chatId).not.toBe('c2');
});

it('shows a backend error, and retry sends the turn again', async () => {
  const b = backend([turn({ type: 'error', error: new Error('no quota') }), say('Better')]);
  await start(b);
  await host.send('hi');
  expect(errors()).toEqual(['Backend says: no quota']);
  expect(host.canRetry).toBe(true);
  await host.retry();
  expect(text()).toContain('Better');
  expect(b.bodies[1].messages).toEqual(b.bodies[0].messages);
});

it('keeps what was said when stopped, without the unanswered tool call', async () => {
  const chunks = (signal: AbortSignal) => new ReadableStream({
    start(c) {
      for (const x of [{ type: 'start' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'Half' }, { type: 'tool-input-available', toolCallId: 'x', toolName: 'slow', input: {} }]) c.enqueue(x);
      signal.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')));
    },
  });
  const b = backend([]);
  await start(b);
  host.transport = { sendMessages: async (o) => chunks(o.abortSignal!) as any, reconnectToStream: async () => null };
  const sent = host.send('hi');
  await expect.poll(() => cards().length).toBe(1);
  host.stop();
  await sent;
  expect(errors()).toEqual([]);
  expect(host.uiMessages.at(-1)).toMatchObject({ role: 'assistant', parts: [{ type: 'text', text: 'Half', state: 'done' }] });
});

it('passes custom data parts on as log events, and shows sources', async () => {
  const b = backend([]);
  await start(b);
  host.transport = { reconnectToStream: async () => null, sendMessages: async () => convertArrayToReadableStream<any>([
    { type: 'start' }, { type: 'data-progress', data: { pct: 5 } }, { type: 'source-url', sourceId: 's', url: 'https://e.test/a', title: 'A' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'ok' }, { type: 'text-end', id: '1' }, { type: 'finish' },
  ]) };
  const logs: any[] = [];
  host.addEventListener('log', (e) => logs.push((e as CustomEvent).detail));
  await host.send('hi');
  expect(logs).toContainEqual({ server: 'backend', level: 'debug', data: { type: 'data-progress', id: undefined, data: { pct: 5 } } });
  expect(host.items).toContainEqual({ kind: 'notice', text: 'Source: A · https://e.test/a' });
});
