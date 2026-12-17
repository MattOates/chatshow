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
import { emptyAgent } from '../src/config';
import { pageTools } from '../src/backend';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]): any => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
const say = (text: string) => turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' });
const call = (id: string, toolName: string, input: object) => ({ type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) });

/** Registering the page's tools without `chatshow/backend`. */
const byHand = (tools: any): ToolSet => Object.fromEntries(Object.entries<any>(tools ?? {}).map(([name, t]) => [name, tool({ description: t.description, inputSchema: jsonSchema(t.parameters) })]));

/** The route from docs/backend.md: the backend's tools, plus the ones the page offers. */
function backend(doStream: any[], own: ToolSet = {}, toolApproval?: any, pageToolsOf: (t: any) => ToolSet = byHand) {
  const model = new MockLanguageModelV4({ doStream });
  const bodies: any[] = [];
  const fetch = async (_url: any, init?: any) => {
    const { messages, tools, system, ...rest } = JSON.parse(init.body);
    bodies.push({ messages, tools, system, ...rest });
    const all = { ...pageToolsOf(tools), ...own };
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

// ── When things go wrong ─────────────────────────────────────────────────────

/** A stream of chunks that ends by dropping the connection, like a lost network. */
const dropped = (...chunks: any[]) => { let i = 0; return new ReadableStream<any>({ pull(c) { if (i < chunks.length) c.enqueue(chunks[i++]); else c.error(new TypeError('network error')); } }); };
const whole = (...chunks: any[]) => convertArrayToReadableStream<any>(chunks);
const words = (id: string, ...deltas: string[]) => [{ type: 'text-start', id }, ...deltas.map((delta) => ({ type: 'text-delta', id, delta }))];
const notFound = () => Promise.reject(Object.assign(new Error('Not found'), { statusCode: 404 }));
const script = (sends: ReadableStream<any>[], reconnects: (() => Promise<any>)[] = [], extra = {}) => {
  const sent: any[] = [];
  let asked = 0;
  return { sent, asked: () => asked, transport: {
    sendMessages: async (o: any) => { sent.push(structuredClone(o.messages)); return sends.shift()!; },
    reconnectToStream: async () => { asked++; return (reconnects.shift() ?? (async () => null))(); }, ...extra,
  } };
};

it('picks a dropped reply up again: a replay replaces the text, a continuation adds to it', async () => {
  const s = script(
    [dropped({ type: 'start', messageId: 'a' }, { type: 'start-step' }, ...words('1', 'Once upon'))],
    [async () => whole({ type: 'start', messageId: 'a' }, { type: 'start-step' }, ...words('1', 'Once upon', ' a time'), { type: 'text-end', id: '1' }, { type: 'finish' })],
  );
  await start({ transport: s.transport } as any);
  await host.send('story');
  expect([errors(), text(), s.sent.length]).toEqual([[], 'Once upon a time', 1]);
  expect(host.uiMessages.at(-1)!.parts.filter((p) => p.type === 'text')).toHaveLength(1);

  const c = script([dropped({ type: 'start', messageId: 'b' }, ...words('1', 'One'))], [async () => whole({ type: 'text-delta', id: '1', delta: ' two' }, { type: 'text-end', id: '1' }, { type: 'finish' })], { resumeStreamIsReplay: false });
  host.clear();
  host.transport = c.transport;
  await host.send('count');
  expect([errors(), text()]).toEqual([[], 'One two']);
});

it('without resume support, Retry goes on after the page tool instead of running it again', async () => {
  let runs = 0;
  const s = script([
    whole({ type: 'start', messageId: 'a' }, { type: 'start-step' }, { type: 'tool-input-available', toolCallId: 'p', toolName: 'mem__weather', input: { city: 'Oslo' } }, { type: 'finish-step' }, { type: 'finish' }),
    dropped({ type: 'start', messageId: 'a' }, { type: 'start-step' }, ...words('2', 'It is su')),
    whole({ type: 'start', messageId: 'a' }, { type: 'start-step' }, ...words('3', 'It is sunny'), { type: 'text-end', id: '3' }, { type: 'finish' }),
  ], [notFound]);
  await start({ transport: s.transport } as any, { page: true, approval: 'never' });
  host.addEventListener('change', () => { runs = Math.max(runs, cards().length); });
  await host.send('weather?');
  expect(errors()).toEqual(['The connection was lost before the reply finished.']);
  expect([text(), host.canRetry, s.asked()]).toEqual(['It is su', true, 1]); // what came stays readable
  await host.retry();
  expect([errors(), text(), cards()]).toEqual([[], 'It is sunny', [['mem__weather', 'sunny in Oslo']]]);
  expect(runs).toBe(1);
  expect(s.sent[2].at(-1).parts.map((p: any) => p.state ?? p.type)).toEqual(['step-start', 'output-available']);
  expect(host.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
});

it('a new message after a failed turn keeps what that turn finished', async () => {
  const s = script([
    whole({ type: 'start', messageId: 'a' }, { type: 'start-step' }, { type: 'tool-input-available', toolCallId: 'p', toolName: 'mem__weather', input: { city: 'Oslo' } }, { type: 'finish' }),
    dropped({ type: 'start', messageId: 'a' }), whole({ type: 'start', messageId: 'b' }, ...words('1', 'ok'), { type: 'finish' }),
  ], [notFound]);
  await start({ transport: s.transport } as any, { page: true, approval: 'never' });
  await host.send('weather?');
  await host.send('never mind');
  expect(s.sent[2].map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
  expect(JSON.stringify(s.sent[2][1])).toContain('sunny in Oslo');
});

const asked: UIMessage = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'go' }] };

it('opens a chat whose reply is still streaming, or whose reply never came', async () => {
  const s = script([whole({ type: 'start', messageId: 'a' }, ...words('1', 'Again'), { type: 'finish' })], [async () => whole({ type: 'start', messageId: 'a' }, ...words('1', 'Still here'), { type: 'finish' })]);
  await start({ transport: s.transport } as any, { messages: [asked] });
  await expect.poll(text).toBe('Still here');
  expect(s.sent).toEqual([]);
  await host.openChat('other', [asked]);
  await expect.poll(errors).toEqual(['The reply was interrupted.']);
  await host.retry();
  expect([errors(), text()]).toEqual([[], 'Again']);
});

it('a stored chat that waits for approval asks again, then goes on', async () => {
  const s = script([whole({ type: 'start', messageId: 'a' }, { type: 'tool-output-available', toolCallId: 't', output: 'removed' }, { type: 'start-step' }, ...words('1', 'Done'), { type: 'finish' })]);
  await start({ transport: s.transport } as any, { messages: [asked, { id: 'a', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'tool-remove', toolCallId: 't', state: 'approval-requested', input: { id: 4 }, approval: { id: 'ap' } } as any] }] });
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  expect(cards()).toEqual([['remove', undefined]]);
  (host.dialog as any).resolve(true);
  await expect.poll(() => [errors(), text()]).toEqual([[], 'Done']);
  expect(s.sent[0].at(-1).parts[1]).toMatchObject({ state: 'approval-responded', approval: { id: 'ap', approved: true } });
  expect(cards()).toEqual([['remove', 'removed']]);
});

it('moving the chat in the page, unlike Stop, goes on with the reply', async () => {
  const hang = new ReadableStream<any>({ start(c) { for (const x of [{ type: 'start', messageId: 'a' }, ...words('1', 'Half')]) c.enqueue(x); } });
  const s = script([hang], [async () => whole({ type: 'start', messageId: 'a' }, ...words('1', 'Half and the rest'), { type: 'finish' })]);
  await start({ transport: s.transport } as any);
  void host.send('go');
  await expect.poll(text).toBe('Half');
  host.dispose();
  await host.reconnect();
  await expect.poll(text).toBe('Half and the rest');
  expect([errors(), s.sent.length]).toEqual([[], 1]);
});

// ── Richer parts ─────────────────────────────────────────────────────────────

it('sends images from page tools to the model, through a route that uses pageTools', async () => {
  const b = backend([turn(call('p', 'cam__shot', {})), say('A cat')], {}, undefined, pageTools);
  await start(b, { approval: 'never' });
  const server = new McpServer({ name: 'cam', version: '1' });
  server.registerTool('shot', { inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'taken' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }));
  const [c, sv] = InMemoryTransport.createLinkedPair();
  await server.connect(sv);
  host.servers = [{ name: 'cam', transport: c }];
  await expect.poll(() => host.conns[0]?.status).toBe('ready');
  await host.send('look');
  expect([errors(), text()]).toEqual([[], 'A cat']);
  const result = (b.model.doStreamCalls[1].prompt.at(-1) as any).content[0].output;
  expect(result.value.map((v: any) => [v.type, v.mediaType ?? v.text])).toEqual([['text', 'taken'], ['file', 'image/png']]);
  expect(pageTools('nonsense')).toEqual({});
  expect(pageTools({ a: 1, b: { parameters: null } })).toEqual({});
});

it('keeps data parts and files in the conversation, updates a data part by id, and shows sources', async () => {
  const s = script([whole(
    { type: 'start' }, { type: 'data-progress', id: 'p', data: { pct: 5 } }, { type: 'data-ping', data: 1, transient: true }, { type: 'data-progress', id: 'p', data: { pct: 100 } },
    { type: 'source-url', sourceId: 's', url: 'https://e.test/a', title: 'A' }, ...words('1', 'ok'), { type: 'text-end', id: '1' }, { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' }, { type: 'finish' })]);
  await start({ transport: s.transport } as any);
  const data: any[] = [];
  host.addEventListener('data', (e) => data.push((e as CustomEvent).detail));
  await host.send('hi');
  expect(data.map((d) => [d.type, d.data, d.transient])).toEqual([['data-progress', { pct: 5 }, false], ['data-ping', 1, true], ['data-progress', { pct: 100 }, false]]);
  expect(host.items.slice(1)).toEqual([
    { kind: 'data', type: 'data-progress', id: 'p', data: { pct: 100 } }, { kind: 'notice', text: 'Source: A · https://e.test/a' },
    { kind: 'assistant', text: 'ok', reasoning: '', files: [{ name: 'image/png', mediaType: 'image/png', data: 'AAAA' }] }]);
});

it('doesn’t offer sub-agents without a model to run them, so nobody is asked for an API key', async () => {
  const b = backend([say('hi')]);
  host = new ChatHost();
  host.storageKey = '';
  host.transport = b.transport;
  await host.start({ name: 'A', instructions: 'x', subAgents: [{ ...emptyAgent('helper'), instructions: 'help' }] } as any);
  expect(host.context().tools.map((t) => t.tool.name)).not.toContain('delegate__helper');
  host.model = b.model;
  expect(host.context().tools.map((t) => t.tool.name)).toContain('delegate__helper');
});

it('reserves the turn before setup and discards a send superseded by openChat', async () => {
  const b = backend([say('ok')]);
  await start(b);
  const stale = host.send('old');
  await host.openChat('new');
  await stale;
  expect(b.bodies).toHaveLength(0);
  await Promise.all([host.send('first'), host.send('second')]);
  expect(b.bodies).toHaveLength(1);
  expect(host.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  expect(text()).toBe('ok');
});

it('drops queued files and pending reads when switching conversations', async () => {
  await start(backend([]));
  const file = { name: 'old.txt', mediaType: 'text/plain', text: 'old' };
  host.addAttachment(file);
  const read = host.loadAttachment(Promise.resolve(file));
  await host.openChat('other');
  await read;
  expect(host.attached).toEqual([]);
});

it('keeps approval separate from normalised tool names and replacement connections', async () => {
  const b = backend([turn(call('a', 'mem__weather', { city: 'A' })), say('ok'),
    turn(call('b', 'mem__weather', { city: 'B' })), say('done')]);
  await start(b, { page: true });
  const first = host.send('go');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  if (host.dialog?.kind !== 'confirm') throw Error();
  host.allowAlways(host.dialog.allowAlways!);
  host.dialog.resolve(true);
  await first;
  const server = new McpServer({ name: 'mem', version: '2' });
  for (const name of ['weather', 'a.b', 'a_b']) {
    server.registerTool(name, { inputSchema: z.object({ city: z.string() }) }, async () => ({ content: [] }));
  }
  const [client, peer] = InMemoryTransport.createLinkedPair();
  await server.connect(peer);
  host.servers = [];
  host.servers = [{ name: 'mem', transport: client }];
  await expect.poll(() => host.conns[0]?.status).toBe('ready');
  expect(host.context().tools.map(t => t.tool.name)).toEqual(['mem__weather', 'mem__a_b', 'mem__a_b_2']);
  const second = host.send('again');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  host.dialog.resolve(false);
  await second;
});

it('updates the tool allowlist without reconnecting an in-memory server', async () => {
  await start(backend([]), { page: true });
  const original = host.conns[0];
  const config = host.servers[0];
  host.servers = [{ ...config, allowedTools: [] }];
  expect(host.context().tools).toEqual([]);
  host.servers = [config];
  expect(host.context().tools[0].tool.name).toBe('mem__weather');
  expect(host.conns[0]).toBe(original);
});

it('replaces a connection when headers change at the same URL', async () => {
  await start(backend([]));
  const config = { name: 'test', url: 'https://example.test/mcp', disabled: true, headers: { 'Accept-Language': 'en' } };
  host.servers = [config];
  const original = host.conns[0];
  config.headers['Accept-Language'] = 'de';
  host.servers = [config];
  expect(host.conns[0]).not.toBe(original);
  expect(host.conns[0].config.headers).toEqual({ 'Accept-Language': 'de' });
});

it('Stop cancels a queued approval without dismissing an unrelated dialog', async () => {
  const b = backend([turn(call('a', 'mem__weather', { city: 'Oslo' }))]);
  await start(b, { page: true });
  const other = host.confirm({ title: 'Unrelated' });
  const sent = host.send('go');
  await expect.poll(() => cards().length).toBe(1);
  host.stop();
  await sent;
  expect(host.dialog).toMatchObject({ title: 'Unrelated' });
  if (host.dialog?.kind === 'confirm') host.dialog.resolve(true);
  expect(await other).toBe(true);
  expect(host.dialog).toBeUndefined();
  expect(b.bodies).toHaveLength(1);
});

it('Stop releases a visible approval and ignores a late click', async () => {
  const b = backend([turn(call('a', 'mem__weather', { city: 'Oslo' }))]);
  await start(b, { page: true });
  const sent = host.send('go');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  const stale = host.dialog;
  host.stop();
  await sent;
  expect(host.busy).toBe(false);
  expect(host.dialog).toBeUndefined();
  const next = host.confirm({ title: 'Next' });
  if (stale?.kind === 'confirm') stale.resolve(true);
  expect(host.dialog).toMatchObject({ title: 'Next' });
  if (host.dialog?.kind === 'confirm') host.dialog.resolve(false);
  await next;
});

it('ignores an earlier load when reopening the same chat ID', async () => {
  await start(backend([]));
  const reply = (text: string): UIMessage => ({ id: text, role: 'assistant', parts: [{ type: 'text', text }] });
  const earlier = host.openChat('same', [reply('old'), reply('older')]);
  await host.openChat('same', [reply('current')]);
  await earlier;
  expect(text()).toBe('current');
  expect(host.uiMessages.map(m => m.id)).toEqual(['current']);
});
