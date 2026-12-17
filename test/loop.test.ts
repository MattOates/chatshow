import { expect, it } from 'vitest';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { McpServer, inputRequired, acceptedContent } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { McpConnection } from '../src/mcp';
import { mcpHostTools, runAgent } from '../src/loop';
import { appUri } from '../src/apps';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });

it('runs an MCP tool call with an elicitation round-trip, then answers', async () => {
  const server = new McpServer({ name: 'demo', version: '1.0.0' });
  const confirm = z.object({ confirm: z.boolean() });
  server.registerTool('deploy', { description: 'Deploy', inputSchema: z.object({ env: z.string() }) }, async ({ env }, ctx) => {
    const ok = acceptedContent(ctx.mcpReq.inputResponses, 'confirm', confirm);
    if (ok?.confirm !== true) return inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message: `Deploy to ${env}?`, requestedSchema: confirm }) } });
    return { content: [{ type: 'text', text: `deployed to ${env}` }] };
  });
  server.registerTool('chart', { description: 'Chart', inputSchema: z.object({}), _meta: { ui: { resourceUri: 'ui://demo/chart.html' } } }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);

  const elicited: string[] = [];
  const conn = new McpConnection({ name: 'demo' }, {
    elicit: async (_s, p) => { elicited.push(p.message); return { action: 'accept', content: { confirm: true } }; },
    log: () => {}, changed: () => {},
  });
  await conn.connect(clientT);
  expect(conn.status).toBe('ready');
  const tools = mcpHostTools(conn);
  expect(tools.map((t) => t.name)).toEqual(['demo__deploy', 'demo__chart']);
  expect(appUri(tools[1].mcpTool)).toBe('ui://demo/chart.html');

  const model = new MockLanguageModelV4({
    doStream: [
      turn({ type: 'tool-call', toolCallId: 'c1', toolName: 'demo__deploy', input: '{"env":"prod"}' }),
      turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Deployed.' }, { type: 'text-end', id: 't' }),
    ],
  });
  const events: string[] = [];
  const added = await runAgent({
    model, messages: [{ role: 'user', content: 'ship it' }], tools,
    onEvent: (e) => events.push(e.type === 'tool-result' ? `result:${(e.result.content[0] as any).text}` : e.type),
  });
  expect(elicited).toEqual(['Deploy to prod?']);
  expect(events).toContain('result:deployed to prod');
  expect(added.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
  expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain('deployed to prod');
  await conn.close();
});


it('does not dispatch a tool or ask for the next one if Stop races with approval', async () => {
  const ac = new AbortController();
  let approvals = 0, calls = 0;
  const model = new MockLanguageModelV4({ doStream: [turn(...['a', 'b'].map(toolCallId =>
    ({ type: 'tool-call', toolCallId, toolName: 'write', input: '{}' })))] });
  await runAgent({
    model, signal: ac.signal, messages: [{ role: 'user', content: 'go' }],
    tools: [{ name: 'write', description: 'Write', inputSchema: { type: 'object' },
      run: async () => { calls++; return { content: [] }; } }],
    approve: async () => { approvals++; ac.abort(); return true; },
  });
  expect([approvals, calls]).toEqual([1, 0]);
});
