// @vitest-environment node
/// <reference types="node" />
// AG-UI: a remote agent runs the loop. A fetch stub plays the agent, replaying scripted SSE events and
// recording each RunAgentInput, so tests see exactly what the host sends back (tool results, resume).
import { afterEach, expect, it, vi } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { ChatHost } from '../src/host';

type Ev = Record<string, unknown> & { type: string };
const started = (b: any): Ev => ({ type: 'RUN_STARTED', threadId: b.threadId, runId: b.runId });
const finished = (b: any, outcome?: unknown): Ev => ({ type: 'RUN_FINISHED', threadId: b.threadId, runId: b.runId, ...(outcome ? { outcome } : {}) });
const say = (id: string, text: string): Ev[] => [
  { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' }, { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: text }, { type: 'TEXT_MESSAGE_END', messageId: id },
];
const call = (id: string, name: string, args: unknown, parent = `a-${id}`): Ev[] => [
  { type: 'TOOL_CALL_START', toolCallId: id, toolCallName: name, parentMessageId: parent },
  { type: 'TOOL_CALL_ARGS', toolCallId: id, delta: JSON.stringify(args) }, { type: 'TOOL_CALL_END', toolCallId: id },
];

/** A fetch that plays an AG-UI agent: `script(input, n)` returns the n-th run's events. */
function agent(script: (input: any, n: number) => Ev[]) {
  const inputs: any[] = [];
  const fetch = async (_url: any, init?: any) => {
    const input = JSON.parse(init.body);
    inputs.push(input);
    const events = script(input, inputs.length - 1);
    const body = new ReadableStream({
      start(c) {
        for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
        // A script without RUN_FINISHED/RUN_ERROR keeps the stream open, like an agent still working.
        if (events.some((e) => e.type === 'RUN_FINISHED' || e.type === 'RUN_ERROR')) c.close();
        else init.signal?.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')));
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { inputs, fetch };
}

let host: ChatHost | undefined;
afterEach(() => host?.dispose());

async function start(script: (input: any, n: number) => Ev[], opts: { approval?: 'auto' | 'never' } = {}) {
  const server = new McpServer({ name: 'mem', version: '1' });
  server.registerTool('weather', { title: 'Weather', description: 'Weather now', inputSchema: z.object({ city: z.string() }) }, async ({ city }) => ({ content: [{ type: 'text', text: `sunny in ${city}` }] }));
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const a = agent(script);
  host = new ChatHost();
  host.storageKey = '';
  host.aguiUrl = 'https://agent.test/run';
  host.toolApproval = opts.approval ?? 'never';
  // AG-UI's HttpAgent takes the fetch from the host, like MCP requests.
  host.fetch = a.fetch as any;
  host.servers = [{ name: 'mem', transport: c }];
  await host.start();
  await expect.poll(() => host!.conns[0]?.status).toBe('ready');
  return { host, inputs: a.inputs };
}

it('streams text and reasoning, and shows the agent’s own tool calls with their results', async () => {
  const { host, inputs } = await start((b) => [
    started(b),
    { type: 'REASONING_START', messageId: 'r1' }, { type: 'REASONING_MESSAGE_START', messageId: 'r1', role: 'reasoning' },
    { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r1', delta: 'thinking…' }, { type: 'REASONING_MESSAGE_END', messageId: 'r1' }, { type: 'REASONING_END', messageId: 'r1' },
    ...call('s1', 'search', { q: 'x' }),
    { type: 'TOOL_CALL_RESULT', messageId: 'tr1', toolCallId: 's1', content: 'found it', role: 'tool' },
    ...say('m1', 'Hello from the agent'),
    finished(b),
  ]);
  await host.send('hi');
  expect(inputs).toHaveLength(1);
  expect(inputs[0].messages.at(-1)).toMatchObject({ role: 'user', content: 'hi' });
  // Switched-on MCP tools are offered as frontend tools; the context carries what the system prompt would.
  expect(inputs[0].tools.map((t: any) => t.name)).toEqual(['mem__weather']);
  const tool = host.items.find((i) => i.kind === 'tool') as any;
  expect(tool).toMatchObject({ id: 's1', tool: { name: 'search' }, args: { q: 'x' }, result: { content: [{ text: 'found it' }] } });
  const reply = host.items.findLast((i) => i.kind === 'assistant') as any;
  expect(reply.text).toBe('Hello from the agent');
  expect(host.items.some((i) => i.kind === 'assistant' && i.reasoning.includes('thinking…'))).toBe(true);
  expect(host.messages.at(-1)).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'Hello from the agent' }] });
});

it('runs a frontend MCP tool the agent calls, with approval, and sends the result in the next run', async () => {
  const { host, inputs } = await start((b, n) => n === 0
    ? [started(b), ...call('c1', 'mem__weather', { city: 'Oslo' }), finished(b)]
    : [started(b), ...say('m2', 'It is sunny.'), finished(b)], { approval: 'auto' });
  const turn = host.send('weather?');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  expect(host.dialog).toMatchObject({ title: 'Run Weather?', note: 'Server: mem' });
  (host.dialog as any).resolve(true);
  await turn;
  expect(inputs).toHaveLength(2);
  expect(inputs[1].messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'c1', content: 'sunny in Oslo' });
  expect((host.items.find((i) => i.kind === 'tool') as any).result.content[0].text).toBe('sunny in Oslo');
  expect(host.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
});

it('keeps shared state from snapshots and deltas, shows it in Context and sends it back', async () => {
  const states: unknown[] = [];
  const { host, inputs } = await start((b) => [
    started(b), { type: 'STATE_SNAPSHOT', snapshot: { count: 1, items: [] } },
    { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/count', value: 2 }, { op: 'add', path: '/items/-', value: 'a' }] },
    { type: 'STEP_STARTED', stepName: 'planning' }, { type: 'STEP_FINISHED', stepName: 'planning' },
    ...say('m1', 'ok'), finished(b),
  ]);
  host.addEventListener('state', (e) => states.push((e as CustomEvent).detail.state));
  await host.send('go');
  expect(host.thread?.state).toEqual({ count: 2, items: ['a'] });
  expect(states.at(-1)).toEqual({ count: 2, items: ['a'] });
  expect(host.context().agui).toEqual({ url: 'https://agent.test/run', state: { count: 2, items: ['a'] } });
  await host.send('again');
  expect(inputs[1].state).toEqual({ count: 2, items: ['a'] });
  expect(inputs[1].threadId).toBe(inputs[0].threadId);
});

it('shows RUN_ERROR as an error that retry resends', async () => {
  const { host, inputs } = await start((b, n) => n === 0
    ? [started(b), { type: 'RUN_ERROR', message: 'agent exploded' }]
    : [started(b), ...say('m1', 'fine now'), finished(b)]);
  await host.send('hi');
  expect(host.items.at(-1)).toMatchObject({ kind: 'error' });
  expect((host.items.at(-1) as any).text).toContain('agent exploded');
  expect(host.canRetry).toBe(true);
  await host.retry();
  expect(inputs).toHaveLength(2);
  expect((host.items.at(-1) as any).text).toBe('fine now');
});

it('stop aborts a run mid-stream without an error', async () => {
  const { host } = await start((b) => [started(b), { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'partial' }]);
  const turn = host.send('hi');
  await expect.poll(() => (host.items.at(-1) as any)?.text).toBe('partial');
  host.stop();
  await turn;
  expect(host.busy).toBe(false);
  expect(host.items.some((i) => i.kind === 'error')).toBe(false);
});

// ── Human-in-the-loop: interrupt and resume ─────────────────────────────────

const interrupt = (b: any, ...interrupts: unknown[]) => finished(b, { type: 'interrupt', interrupts });

it('asks a tool-approval interrupt as a confirm and resumes with the answer', async () => {
  const { host, inputs } = await start((b, n) => n === 0
    ? [started(b), ...call('d1', 'deploy', { env: 'prod' }), interrupt(b, { id: 'i1', reason: 'tool_approval', message: 'Deploy to prod?', toolCallId: 'd1' })]
    : [started(b), ...say('m2', 'Deployed.'), finished(b)]);
  const turn = host.send('ship it');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  expect(host.dialog).toMatchObject({ title: 'Run deploy?', text: 'Deploy to prod?', preview: JSON.stringify({ env: 'prod' }, null, 2) });
  (host.dialog as any).resolve(true);
  await turn;
  expect(inputs[1].resume).toEqual([{ interruptId: 'i1', status: 'resolved', payload: { approved: true } }]);
  expect((host.items.at(-1) as any).text).toBe('Deployed.');
});

it('asks an interrupt with a responseSchema as a form; dismissing a second one cancels it', async () => {
  const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
  const { host, inputs } = await start((b, n) => n === 0
    ? [started(b), interrupt(b, { id: 'i1', reason: 'input', message: 'Your name?', responseSchema: schema }, { id: 'i2', reason: 'confirm', message: 'Proceed?' })]
    : [started(b), ...say('m2', 'Thanks'), finished(b)]);
  const turn = host.send('hello');
  await expect.poll(() => host.dialog?.kind).toBe('elicit');
  expect((host.dialog as any).params).toMatchObject({ message: 'Your name?', requestedSchema: schema });
  (host.dialog as any).resolve({ action: 'accept', content: { name: 'Ada' } });
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  expect(host.dialog).toMatchObject({ title: 'Proceed?' });
  (host.dialog as any).resolve(false);
  await turn;
  expect(inputs[1].resume).toEqual([
    { interruptId: 'i1', status: 'resolved', payload: { name: 'Ada' } },
    { interruptId: 'i2', status: 'cancelled' },
  ]);
});

it('cancels an interrupt that has expired, or that expires while it is asked', async () => {
  const soon = new Date(Date.now() + 1000).toISOString();
  const { host, inputs } = await start((b, n) => n === 0
    ? [started(b), interrupt(b, { id: 'old', reason: 'confirm', message: 'Too late?', expiresAt: '2000-01-01T00:00:00Z' }, { id: 'soon', reason: 'confirm', message: 'Quick?', expiresAt: soon })]
    : [started(b), ...say('m2', 'ok'), finished(b)]);
  const turn = host.send('hi');
  await expect.poll(() => host.dialog?.kind).toBe('confirm');
  expect((host.dialog as any).note).toContain('Answer by');
  await turn; // nobody answers: the dialog closes when it expires
  expect(host.dialog).toBeUndefined();
  expect(inputs[1].resume).toEqual([{ interruptId: 'old', status: 'cancelled' }, { interruptId: 'soon', status: 'cancelled' }]);
  expect(host.items.filter((i) => i.kind === 'notice').map((i: any) => i.text)).toEqual(['“Too late?” expired before it was answered', '“Quick?” expired before it was answered']);
});

it('still cancels an interrupt whose deadline passes while its dialog is being built', async () => {
  const deadline = Date.now() + 1000;
  // Formatting "Answer by" is slow the first time on a cold machine; here it lasts past the deadline.
  const slow = vi.spyOn(Date.prototype, 'toLocaleTimeString').mockImplementation(() => { while (Date.now() <= deadline); return 'soon'; });
  const { host, inputs } = await start((b, n) => n === 0
    ? [started(b), interrupt(b, { id: 'i1', reason: 'confirm', message: 'Quick?', expiresAt: new Date(deadline).toISOString() })]
    : [started(b), ...say('m2', 'ok'), finished(b)]);
  await host.send('hi');
  slow.mockRestore();
  expect(inputs[1].resume).toEqual([{ interruptId: 'i1', status: 'cancelled' }]);
});

it('asks open interrupts again after a reload, and resumes the same thread', async () => {
  const key = `agui-test-${Math.random()}`;
  const script = (b: any, n: number) => n === 0
    ? [started(b), interrupt(b, { id: 'i1', reason: 'confirm', message: 'Still there?' })]
    : [started(b), ...say('m2', 'Resumed'), finished(b)];
  const first = await start(script);
  first.host.storageKey = key;
  const turn = first.host.send('hi');
  await expect.poll(() => first.host.dialog?.kind).toBe('confirm');
  first.host.stop(); // the page closes with the question open
  (first.host.dialog as any).resolve(false);
  await turn;
  expect(first.host.thread?.interrupts.map((i) => i.id)).toEqual(['i1']);
  first.host.dispose();

  const a = agent((b, n) => script(b, n + 1));
  host = new ChatHost();
  host.storageKey = key;
  host.aguiUrl = 'https://agent.test/run';
  host.fetch = a.fetch as any;
  await host.start();
  await expect.poll(() => host!.dialog?.kind).toBe('confirm');
  expect(host.dialog).toMatchObject({ title: 'Still there?' });
  (host.dialog as any).resolve(true);
  await expect.poll(() => (host!.items.at(-1) as any)?.text).toBe('Resumed');
  expect(a.inputs[0].threadId).toBe(first.inputs[0].threadId);
  expect(a.inputs[0].resume).toEqual([{ interruptId: 'i1', status: 'resolved', payload: { confirmed: true } }]);
  host.clear();
});

it('keeps AG-UI out of the main bundle: the element loads it only when an AG-UI agent is set', async () => {
  const dist = new URL('../dist/', import.meta.url);
  const files: string[] = await readdir(dist).catch(() => []);
  if (!files.includes('agui.js')) return; // not built
  const chunks = await Promise.all(files.filter((f) => f.endsWith('.js')).map((f) => readFile(new URL(f, dist), 'utf8')));
  // Optional peers stay out of static imports: AG-UI and QuickJS load only when turned on,
  // and an app's bundler must build without them installed (so not in agui.js either).
  for (const c of chunks) expect(c).not.toMatch(/from ['"](@ag-ui\/|quickjs-emscripten)/);
  expect(chunks.some((c) => /import\(['"]\.\/agui\.js['"]\)/.test(c))).toBe(true);
});
