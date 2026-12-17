// @vitest-environment node
/// <reference types="node" />
// The terminal harness: an agent folder from disk, a stdio MCP server, and the readline chat loop.
import pkg from '../package.json' with { type: 'json' };
import { VERSION } from '../src/version';
import { expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { loadAgentDir, nodeHost, repl } from '../src/node';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
const say = (text: string) => turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' });

it('loads an agent folder from disk and chats in the terminal with a stdio server', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'chatshow-')), 'echo-agent');
  await mkdir(join(dir, 'node_modules/junk'), { recursive: true });
  await writeFile(join(dir, 'AGENTS.md'), 'Be brief.');
  await writeFile(join(dir, 'node_modules/junk/AGENTS.md'), 'ignored');
  await writeFile(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: {
    echo: { command: process.execPath, args: [join(import.meta.dirname, 'fixtures/stdio-server.mjs')], env: { ECHO_PREFIX: 'from env' } },
  } }));
  const agent = await loadAgentDir(dir);
  expect(agent).toMatchObject({ name: 'echo-agent', instructions: 'Be brief.' });

  const model = new MockLanguageModelV4({ doStream: [
    turn({ type: 'tool-call', toolCallId: 'c1', toolName: 'echo__echo', input: JSON.stringify({ text: 'hi' }) }),
    say('Done.'),
  ] });
  // Answer each prompt as it appears, like a person typing.
  const input = new PassThrough();
  const output = new PassThrough();
  const answers = ['say hi', 'y', '/exit'];
  let shown = '';
  output.on('data', (b) => {
    shown += b;
    if (/(> |\[y\/N[^\]]*\] )$/.test(shown)) input.write(answers.shift() + '\n');
  });

  const messages = await repl({ model, agent, input, output });
  expect(shown).toContain('echo-agent · 1/1 servers · 1 tools');
  expect(shown).toContain('Run echo__echo?\nServer: echo\n{\n  "text": "hi"\n} [y/N/a(lways)]');
  expect(shown).toContain('Done.');
  const sent = JSON.stringify(model.doStreamCalls[1].prompt);
  expect(sent).toContain('echo: hi (from env)'); // the stdio server got the env from mcp.json
  expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain('Instructions from MCP server \\"echo\\"');
  expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
}, 20_000);

it('connects to HTTP servers outside the browser (no location global)', async () => {
  const urls: string[] = [];
  const host = nodeHost({ storageKey: '', servers: [{ name: 'remote', url: 'http://127.0.0.1:1/mcp' }],
    fetch: async (u) => { urls.push(String(u)); throw new Error('offline'); } });
  await host.start();
  await expect.poll(() => host.conns[0]?.status).toBe('error');
  expect(urls[0]).toContain('127.0.0.1:1');
  expect(host.conns[0].error).not.toMatch(/location/);
  host.dispose();
});

it('tells servers the released version', () => expect(VERSION).toBe(pkg.version));
