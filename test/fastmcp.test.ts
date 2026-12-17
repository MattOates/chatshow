// Integration test against the FastMCP server in test/fastmcp/ (a fixture: the library is the TypeScript in src/).
// Run: `make test-all` (needs uv). Skipped unless FASTMCP_URL is set.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { McpConnection } from '../src/mcp';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { mcpHostTools, runAgent, type LoopEvent } from '../src/loop';
import { appUri } from '../src/apps';
import { codeApi } from '../src/codemode';
import { discoverOffers } from '../src/registry';
import type { TaskView } from '../src/tasks';

const url: string | undefined = (globalThis as any).process?.env.FASTMCP_URL;

describe.skipIf(!url)('FastMCP server', () => {
  const asked: string[] = [];
  const logs: unknown[] = [];
  let changes = 0;
  const conn = new McpConnection({ name: 'fastmcp', url }, {
    elicit: async (_s, p: any): Promise<any> => {
      asked.push(p.mode === 'url' ? `url:${p.url}` : p.message);
      if (p.mode === 'url') return { action: 'accept' };
      return { action: 'accept', content: 'environment' in (p.requestedSchema.properties ?? {}) ? { environment: 'staging', replicas: 3 } : { publish: true } };
    },
    log: (_s, _l, d) => logs.push(d),
    changed: () => { changes++; },
  });
  const text = (r: any) => r.content.map((c: any) => c.text ?? c.type).join(' ');

  beforeAll(async () => { await conn.connect(); });
  afterAll(() => conn.close());

  it('turns the server\'s real schemas into a Code Mode API (output schemas, constraints, defaults)', () => {
    const d = codeApi(mcpHostTools(conn)).declarations;
    expect(d).toMatch(/^declare const fastmcp: \{/);
    expect(d).toContain('add(args: {\n    a: number;\n    b: number;\n  }): Promise<');
    expect(d).toContain('    /** Range 1–20. */\n    to: number;');
    expect(d).toContain('    /** Range 1–30. Default 5. */\n    seconds?: number;');
    // FastMCP wraps plain returns in { result } and says so in the output schema; the code gets that object.
    expect(d).toContain('long_job(args: {\n    /** Range 1–30. Default 5. */\n    seconds?: number;\n  }): Promise<{\n    result: string;\n  }>;');
  });

  it('connects and lists every feature', () => {
    expect(conn.status).toBe('ready');
    expect(conn.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['add', 'deploy', 'long_job', 'show_counter']));
    expect(conn.prompts.map((p) => p.name)).toContain('review');
    expect(conn.resources.map((r) => r.uri)).toContain('test://readme');
    expect(conn.skills.map((s) => s.frontmatter.name).sort()).toEqual(['haiku', 'reviewer']);
    expect(conn.instructions).toContain('Test server');
  });

  it('structured output, errors and images', async () => {
    expect((await conn.callTool('add', { a: 2, b: 3 })).structuredContent).toEqual({ sum: 5 });
    expect((await conn.callTool('fail', {})).isError).toBe(true);
    expect((await conn.callTool('image', {})).content[0].type).toBe('image');
  });

  it('form and URL elicitation via input_required', async () => {
    expect(text(await conn.callTool('deploy', { service: 'api' }))).toContain("'environment': 'staging'");
    expect(text(await conn.callTool('connect_account', {}))).toContain('accept');
    expect(asked).toEqual(expect.arrayContaining(['Where should api be deployed?', 'url:https://example.com/authorize?demo=1']));
  });

  it('progress', async () => {
    const progress: number[] = [];
    expect(text(await conn.callTool('count', { to: 3 }, { onProgress: (p) => progress.push(p.progress) }))).toBe('Counted to 3');
    expect(progress).toEqual([1, 2, 3]);
  });

  it('runs a background task through input_required to completion', async () => {
    const seen: string[] = [];
    const r = await conn.callTool('long_job', { seconds: 1 }, { onTask: (t: TaskView) => seen.push(t.status) });
    expect(text(r)).toContain('publish=')
    expect(seen).toContain('input_required');
    expect(asked).toContain('Worked 1s. Publish the result?');
  }, 20_000);

  it('a task does not block the turn: it returns at once and its result arrives later', async () => {
    const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
    const turn = (...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
    const model = new MockLanguageModelV4({ doStream: [
      turn({ type: 'tool-call', toolCallId: 'j1', toolName: 'fastmcp__long_job', input: '{"seconds":2}' }),
      turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Started it.' }, { type: 'text-end', id: 't' }),
    ] });
    const events: LoopEvent[] = [];
    const t0 = Date.now();
    await runAgent({ model, messages: [{ role: 'user', content: 'run the job' }], tools: mcpHostTools(conn), onEvent: (e) => events.push(e) });
    expect(Date.now() - t0).toBeLessThan(1500); // the job sleeps 2s before even asking for input
    const bg = events.find((e) => e.type === 'tool-background');
    const stub = events.find((e) => e.type === 'tool-result') as any;
    expect(stub.result.content[0].text).toContain('Started background task');
    expect(text(await (bg as any).done)).toContain('publish=');
  }, 20_000);

  it('app tool points at a readable ui:// resource', async () => {
    const tool = mcpHostTools(conn).find((t) => t.name === 'fastmcp__show_counter')!;
    const uri = appUri(tool.mcpTool)!;
    expect(uri).toBe('ui://fastmcp/counter.html');
    const res = await conn.client!.readResource({ uri });
    expect(res.contents[0].mimeType).toBe('text/html;profile=mcp-app');
  });

  it('prompt completion and resource templates', async () => {
    const c = await conn.client!.complete({ ref: { type: 'ref/prompt', name: 'review' }, argument: { name: 'language', value: 'ty' } });
    expect(c.completion.values).toEqual(['typescript']);
    const w = await conn.client!.readResource({ uri: 'test://weather/Lisbon' });
    expect((w.contents[0] as any).text).toContain('Lisbon');
  });

  it('skills load with verified digests and the agent package is offered', async () => {
    const skill = await conn.skillsClient!.read(conn.skills.find((s) => s.frontmatter.name === 'haiku')!, 'SKILL.md');
    expect(JSON.stringify(skill)).toContain('5-7-5');
    const offers = await discoverOffers(conn);
    expect(offers.map((o) => o.name)).toEqual(['Strict Reviewer']);
    expect(offers[0].config.mcpServers[0].url).toBe(url);
  });

  it('tools/list_changed refreshes the tool list', async () => {
    for (let i = 0; i < 2; i++) { // toggle twice so the server ends where it started
      const before = changes;
      const added = text(await conn.callTool('toggle_secret_tool', {})).includes('added');
      // Wait for a change notification *and* the refreshed list together; they can land in either order.
      await expect.poll(() => changes > before && conn.tools.some((t) => t.name === 'secret') === added, { timeout: 4000 }).toBe(true);
    }
  }, 10_000);
});
