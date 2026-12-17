// @vitest-environment node
/// <reference types="node" />
// Code Mode: the model sees one tool, `run_code`, with a TypeScript API of the switched-on tools; the code runs
// in QuickJS (outside the browser) and each call it makes goes through the host like any tool call.
import { afterEach, expect, it } from 'vitest';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { McpServer } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { ChatHost } from '../src/host';
import { schemaToTs } from '../src/codemode';
import { quickjsSandbox } from '../src/quickjs';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
const say = (text: string) => turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' });
const runCode = (code: string) => turn({ type: 'tool-call', toolCallId: 'rc1', toolName: 'run_code', input: JSON.stringify({ code }) });
/** What the model got back from `run_code` (in its next call's prompt). */
const codeResult = (model: MockLanguageModelV4) => {
  const tool = model.doStreamCalls[1].prompt.find((m: any) => m.role === 'tool') as any;
  const out = tool.content[0].output;
  return out.type === 'error-text' ? `ERROR ${out.value}` : out.value.map((v: any) => v.text).join('');
};

let host: ChatHost | undefined;
afterEach(() => host?.dispose());

async function start(model: MockLanguageModelV4, opts: Partial<ChatHost> = {}) {
  const server = new McpServer({ name: 'mem', version: '1' });
  server.registerTool('weather', {
    title: 'Weather', description: 'Weather now', inputSchema: z.object({ city: z.string().describe('City name') }),
    outputSchema: z.object({ city: z.string(), temp: z.number() }),
  }, async ({ city }) => ({ content: [{ type: 'text', text: `${city}: 12` }], structuredContent: { city, temp: city === 'Oslo' ? 12 : 20 } }));
  server.registerTool('slow', { description: 'Takes a while', inputSchema: z.object({}), annotations: { readOnlyHint: true } },
    async () => { await new Promise((r) => setTimeout(r, 5000)); return { content: [{ type: 'text', text: 'late' }] }; });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  host = new ChatHost();
  Object.assign(host, { storageKey: '', model, toolApproval: 'never', codeMode: true, servers: [{ name: 'mem', transport: c }] }, opts);
  await host.start();
  await expect.poll(() => host!.conns[0]?.status).toBe('ready');
  return host;
}

it('converts JSON Schema to TypeScript', () => {
  expect(schemaToTs({
    type: 'object', required: ['id', 'kind'],
    properties: {
      id: { type: 'integer', description: 'The id' }, kind: { enum: ['a', 'b'] }, tags: { type: 'array', items: { type: 'string' } },
      'odd-key': { anyOf: [{ type: 'string' }, { type: 'null' }] }, meta: { type: 'object', additionalProperties: { type: 'number' } },
      pair: { type: 'array', items: { type: ['string', 'number'] } },
    },
  })).toBe(`{
  /** The id */
  id: number;
  kind: "a" | "b";
  tags?: string[];
  "odd-key"?: string | null;
  meta?: Record<string, number>;
  pair?: (string | number)[];
}`);
});

it('gives the model only run_code, with a typed API, and runs code that chains tools', async () => {
  const model = new MockLanguageModelV4({ doStream: [
    runCode(`const a = await mem.weather({ city: 'Oslo' }); const b = await mem.weather({ city: 'Rome' }); console.log('got', a.temp, b.temp); return { warmer: a.temp > b.temp ? a.city : b.city };`),
    say('Rome is warmer.'),
  ] });
  const h = await start(model);
  await h.send('which is warmer?');
  const tools = model.doStreamCalls[0].tools as any[];
  expect(tools.map((t) => t.name)).toEqual(['run_code']);
  expect(tools[0].description).toContain(`declare const mem: {
  /** Weather: Weather now */
  weather(args: {
    /** City name */
    city: string;
  }): Promise<{`);
  expect(codeResult(model)).toBe('console:\ngot 12 20\n\nreturned: {\n  "warmer": "Rome"\n}');
  // Each call the code made is its own card, under the run_code card.
  const cards = h.items.filter((i) => i.kind === 'tool') as any[];
  expect(cards.map((c) => [c.tool.name, c.parent, c.args])).toEqual([
    ['run_code', undefined, expect.objectContaining({ code: expect.stringContaining('mem.weather') })],
    ['mem__weather', 'rc1', { city: 'Oslo' }], ['mem__weather', 'rc1', { city: 'Rome' }],
  ]);
  expect(h.context().code).toContain('declare const mem');
});

it('asks before each call from code; a declined call throws in the code', async () => {
  const model = new MockLanguageModelV4({ doStream: [
    runCode(`try { await mem.weather({ city: 'Oslo' }); return 'ran'; } catch (e) { return 'declined: ' + e.message; }`), say('ok'),
  ] });
  const h = await start(model, { toolApproval: 'auto' });
  const sent = h.send('weather?');
  await expect.poll(() => h.dialog?.kind).toBe('confirm');
  expect(h.dialog).toMatchObject({ title: 'Run Weather?', preview: JSON.stringify({ city: 'Oslo' }, null, 2) });
  (h.dialog as any).resolve(false);
  await sent;
  expect(codeResult(model)).toBe('returned: "declined: The user declined this tool call."');
});

it('returns errors to the model: a syntax error, an uncaught throw, and a timeout', async () => {
  for (const [code, want] of [
    ['return (', 'ERROR Error: SyntaxError'],
    [`await mem.nope()`, 'ERROR Error: mem.nope is not a function'],
    ['while (true) {}', 'ERROR Error: Timed out after 200 ms'],
  ]) {
    const model = new MockLanguageModelV4({ doStream: [runCode(code), say('ok')] });
    const h = await start(model, { codeMode: { timeoutMs: 200 } });
    await h.send('go');
    expect(codeResult(model)).toContain(want);
    h.dispose();
  }
});

it('Stop ends a run that is waiting on a call', async () => {
  const model = new MockLanguageModelV4({ doStream: [runCode('await mem.slow(); return 1'), say('ok')] });
  const h = await start(model);
  const sent = h.send('go');
  await expect.poll(() => h.items.some((i) => i.kind === 'tool' && i.tool.name === 'mem__slow')).toBe(true);
  h.stop();
  await sent;
  expect(h.busy).toBe(false);
  expect(model.doStreamCalls).toHaveLength(1);
});

it('the QuickJS sandbox has no network, modules, process or timers', async () => {
  const r = await quickjsSandbox.run('return [typeof fetch, typeof require, typeof process, typeof setTimeout, typeof XMLHttpRequest]', { namespaces: [], call: async () => 0, timeoutMs: 1000 });
  expect(r.value).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
});
