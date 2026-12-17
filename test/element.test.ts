// Element-level tests: render <chat-show> with a scripted model and assert on its shadow DOM,
// so UI behaviour is covered without driving a browser.
import { afterEach, describe, expect, it } from 'vitest';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { McpServer } from '@modelcontextprotocol/server';
import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import '../src/element';
import type { ChatShow } from '../src/element';
import { installAgent } from '../src/registry';

const usage: any = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const turn = (...parts: any[]) => ({ stream: convertArrayToReadableStream([{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: parts.some((p) => p.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined }, usage }]) });
const call = (toolName: string, input: object) => turn({ type: 'tool-call', toolCallId: `c${Math.random()}`, toolName, input: JSON.stringify(input) });
const say = (text: string) => turn({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' });

async function mount(model: MockLanguageModelV4, servers: any[]) {
  const el = document.createElement('chat-show') as ChatShow;
  Object.assign(el, { model, servers, toolApproval: 'never' });
  document.body.append(el);
  await expect.poll(() => servers.every((s) => (el as any).conns.some((c: any) => c.name === s.name && c.status === 'ready')), { timeout: 5000 }).toBe(true);
  return el;
}

/** An in-page MCP server with the given tools (each returns its own name). */
async function memServer(name: string, tools: string[], instructions?: string) {
  const server = new McpServer({ name, version: '1' }, { instructions });
  for (const t of tools) server.registerTool(t, { description: `${t} tool`, inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: t }] }));
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  return { name, transport: c };
}
const toolsSent = (model: MockLanguageModelV4, call = 0) => (model.doStreamCalls[call].tools ?? []).map((t: any) => t.name).sort();
const $ = (el: Element, sel: string) => el.shadowRoot!.querySelector(sel) as HTMLElement | null;
const $$ = (el: Element, sel: string) => [...el.shadowRoot!.querySelectorAll<HTMLElement>(sel)];
const click = async (el: ChatShow, sel: string) => { $(el, sel)!.click(); await el.updateComplete; };
const check = async (el: ChatShow, input: HTMLInputElement, on: boolean) => { input.checked = on; input.dispatchEvent(new Event('change')); await el.updateComplete; };

afterEach(() => { document.body.innerHTML = ''; localStorage.clear(); });

it('shows a progress bar on the tool card while a tool reports progress', async () => {
  const server = new McpServer({ name: 'mem', version: '1' });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  server.registerTool('slow', { description: 'Slow', inputSchema: z.object({}) }, async (_a, ctx) => {
    const progressToken = ctx.mcpReq._meta?.progressToken;
    await ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress: 1, total: 4, message: 'step 1' } });
    await gate;
    return { content: [{ type: 'text', text: 'slow done' }] };
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const el = await mount(new MockLanguageModelV4({ doStream: [call('mem__slow', {}), say('ok')] }), [{ name: 'mem', transport: c }]);

  const sent = el.send('go');
  await expect.poll(() => $(el, '.tool progress')?.getAttribute('value'), { timeout: 3000 }).toBe('1');
  expect($(el, '.tool progress')!.getAttribute('max')).toBe('4');
  expect($(el, '.tool summary')!.textContent).toContain('step 1 25%');
  release();
  await sent;
  expect($(el, '.tool progress')).toBeNull();
  expect($(el, '.tool .preview:last-of-type')!.textContent).toContain('slow done');
});

describe('servers and context', () => {
  it('lists agents a server offers in the Servers panel and installs one from there', async () => {
    const server = new McpServer({ name: 'pkgs', version: '1' });
    (await SkillsExtension.load(memorySkillFiles({
      'pirate/SKILL.md': '---\nname: pirate\ndescription: Talks like a pirate\n---\nPirate package.',
      'pirate/AGENTS.md': 'Talk like a pirate.',
      'plain/SKILL.md': '---\nname: plain\ndescription: Just a skill\n---\nNot an agent.',
    }))).attach(server);
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const el = await mount(new MockLanguageModelV4({ doStream: [] }), [{ name: 'pkgs', transport: c }]);
    await click(el, '[part~=servers-button]');
    const row = $(el, '.server[data-key="transport:pkgs"]')!;
    expect(row.querySelector('summary')!.textContent).toMatch(/2 skills · 1 agents/);
    expect([...row.querySelectorAll('.agent-row')].map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['pirate · Talks like a pirate Review & install']);
    (row.querySelector('.agent-row button') as HTMLButtonElement).click();
    await expect.poll(() => (el as any).dialog?.kind).toBe('install');
    ($(el, '.dialog button.primary') as HTMLButtonElement).click();
    await expect.poll(() => $(el, '[part~=agent-button]')!.textContent).toContain('pirate');
    await el.updateComplete;
    expect($(el, '.server[data-key="transport:pkgs"] .agent-row')!.textContent).toContain('installed');
  });

  it('server and tool switches change exactly what the model receives, and the Context panel shows it', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('1'), say('2'), say('3')] });
    const el = await mount(model, [await memServer('alpha', ['a1', 'a2'], 'Alpha rules.'), await memServer('beta', ['b1'])]);
    await el.send('hi');
    expect(toolsSent(model)).toEqual(['alpha__a1', 'alpha__a2', 'beta__b1']);
    // No agent selected: the only system text is the servers' own instructions.
    expect(model.doStreamCalls[0].prompt[0]).toEqual({ role: 'system', content: '## Instructions from MCP server "alpha"\nAlpha rules.' });

    await click(el, '[part~=context-button]');
    expect($$(el, '.sheet details.section summary').map((x) => x.textContent!.replace(/\s+/g, ' ').trim()))
      .toEqual([expect.stringMatching(/^Server alpha instructions/)]);
    // The prompt text is shown straight away, not hidden behind a toggle.
    expect($$(el, '.sheet details.section').every((d) => (d as HTMLDetailsElement).open)).toBe(true);
    expect($(el, '.sheet details.section pre')!.textContent).toBe('## Instructions from MCP server "alpha"\nAlpha rules.');
    expect($$(el, '.sheet h4').map((x) => x.textContent)).toEqual(['alpha', 'beta']);

    expect($(el, '[part~=servers-button]')!.textContent!.trim()).toBe('Servers 2/2');
    // Tool switch in the Context panel: only that tool goes.
    const a2 = $$(el, '.sheet .tool-row').find((r) => r.textContent!.includes('alpha__a2'))!.querySelector('input')!;
    await check(el, a2, false);
    await el.send('again');
    expect(toolsSent(model, 1)).toEqual(['alpha__a1', 'beta__b1']);

    // Server switch in the Servers panel: its tools and instructions go.
    await click(el, '[part~=servers-button]');
    await check(el, $(el, '.server[data-key="transport:alpha"] .switch input') as HTMLInputElement, false);
    expect($(el, '[part~=servers-button]')!.textContent!.trim()).toBe('Servers 1/2');
    await el.send('third');
    expect(toolsSent(model, 2)).toEqual(['beta__b1']);
    expect(JSON.stringify(model.doStreamCalls[2].prompt[0])).not.toContain('Alpha rules.');
    // Choices are saved on this device.
    expect(JSON.parse(localStorage.getItem('chatshow:servers')!)).toMatchObject({ off: ['transport:alpha'], toolsOff: ['transport:alpha::a2'] });
  });

  it('with nothing set up from outside there is no agent and no host prompt; a loaded folder is reviewed, then named in the header', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('1'), say('2')] });
    const el = await mount(model, []);
    expect($(el, '[part~=agent-button]')!.textContent).toContain('Select agent');
    const menu = $$(el, '#agent-menu .pick').map((x) => x.textContent!.replace(/\s+/g, ' ').trim());
    expect(menu).toEqual([expect.stringMatching(/^✓ ?No agent/), expect.stringMatching(/^Load agent folder…/)]);
    await el.send('hi');
    expect(model.doStreamCalls[0].prompt.some((m: any) => m.role === 'system')).toBe(false);

    const file = (path: string, text: string) => Object.assign(new File([text], path.split('/').pop()!), { webkitRelativePath: path });
    const picked = (el as any).pickAgent({ target: { files: [file('helper/AGENTS.md', 'Be brief.'), file('helper/mcp.json', '{"mcpServers":{"tools":{"url":"http://127.0.0.1:9/mcp"}}}')], value: 'x' } });
    await expect.poll(() => (el as any).dialog?.kind).toBe('install');
    expect($(el, '.dialog')!.textContent).toContain('Loaded from a folder');
    expect(($(el, '.dialog input[name=server]') as HTMLInputElement).checked).toBe(true);
    ($(el, '.dialog button.primary') as HTMLButtonElement).click();
    await picked;
    await el.updateComplete;
    expect($(el, '[part~=agent-button]')!.textContent).toContain('helper');
    await el.send('again');
    expect(model.doStreamCalls[1].prompt[0]).toEqual({ role: 'system', content: 'Be brief.' });
  });

  it('adds a server from the Servers panel, saves it, and lets the user remove it', async () => {
    const el = await mount(new MockLanguageModelV4({ doStream: [] }), [await memServer('page', ['p1'])]);
    await click(el, '[part~=servers-button]');
    const form = $(el, 'form.add') as HTMLFormElement;
    (form.elements.namedItem('url') as HTMLInputElement).value = 'http://127.0.0.1:9/mcp';
    (form.elements.namedItem('name') as HTMLInputElement).value = 'mine';
    form.dispatchEvent(new Event('submit', { cancelable: true })); // happy-dom wrongly rejects type=url, so skip requestSubmit's validation
    await expect.poll(() => $(el, '.server[data-key="http://127.0.0.1:9/mcp"]')?.textContent ?? '', { timeout: 5000 }).toContain('Connection failed');
    const row = $(el, '.server[data-key="http://127.0.0.1:9/mcp"]')!;
    expect(row.textContent).toContain('you');
    expect(row.textContent).toContain('in use');
    expect(JSON.parse(localStorage.getItem('chatshow:servers')!).added).toEqual([{ name: 'mine', url: 'http://127.0.0.1:9/mcp' }]);
    // Page servers can be switched off but not removed.
    expect($(el, '.server[data-key="transport:page"]')!.textContent).not.toContain('Remove');
    [...row.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!.click();
    await expect.poll(() => $(el, '.server[data-key="http://127.0.0.1:9/mcp"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem('chatshow:servers')!).added).toEqual([]);
  });

  it('an installed agent uses only its own servers; the page servers stay connected but unused', async () => {
    installAgent({ id: 'x#skill://pirate/', server: 'x', name: 'Pirate', version: 'v1', config: undefined as any,
      files: { 'AGENTS.md': 'Talk like a pirate.', 'mcp.json': JSON.stringify({ mcpServers: { ship: { url: 'http://127.0.0.1:9/mcp' } } }) } }, ['ship']);
    localStorage.setItem('chatshow:active-agent', JSON.stringify('x#skill://pirate/'));
    const model = new MockLanguageModelV4({ doStream: [say('Arr')] });
    const el = await mount(model, [await memServer('page', ['p1'])]);
    await expect.poll(() => (el as any).config.name).toBe('Pirate');
    await el.send('hi');
    expect(toolsSent(model)).toEqual([]);
    expect(model.doStreamCalls[0].prompt[0].content).toContain('Talk like a pirate.');
    await click(el, '[part~=servers-button]');
    expect($(el, '.server[data-key="transport:page"]')!.textContent).toContain('not used by this agent');
    // The header counts servers in use out of all connected ones (the agent's own server is unreachable here).
    expect($(el, '[part~=servers-button]')!.textContent!.trim()).toBe('Servers 0/2');
    expect($(el, '[part~=servers-button]')!.title).toBe('0 of 2 connected servers in use by agent “Pirate”');
    expect($(el, '.server[data-key="http://127.0.0.1:9/mcp"]')!.textContent).toContain('agent “Pirate”');
  });
});

const url: string | undefined = (globalThis as any).process?.env.FASTMCP_URL;

describe.skipIf(!url)('with the FastMCP test server', () => {
  it('a background task frees the chat, then delivers its result for a new turn', async () => {
    const model = new MockLanguageModelV4({ doStream: [call('fastmcp__long_job', { seconds: 1 }), say('Started it.'), say('It finished.')] });
    const el = await mount(model, [{ name: 'fastmcp', url }]);
    await el.send('run the job'); // returns once the turn ends, before the task does
    expect((el as any).busy).toBe(false);
    expect($(el, '.tool summary')!.textContent).toMatch(/task (working|input_required)/);

    // The task asks for input mid-flight: answer the dialog like a user would.
    await expect.poll(() => (el as any).dialog?.kind, { timeout: 5000 }).toBe('elicit');
    (el as any).dialog.resolve({ action: 'accept', content: { publish: true } });

    await expect.poll(() => model.doStreamCalls.length, { timeout: 10000 }).toBe(3);
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain('publish=');
    expect($(el, '.notice')!.textContent).toContain('completed');
    expect($(el, '.tool .preview:last-of-type')!.textContent).toContain('publish=');
  }, 20_000);
});

describe('attachments', () => {
  const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'dot.png', { type: 'image/png' });
  const user = (m: MockLanguageModelV4, i = 0) => m.doStreamCalls[i].prompt.find((p: any) => p.role === 'user')!.content as any[];

  it('sends picked files to the model as image and text parts, and shows them in the message', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('ok')] });
    const el = await mount(model, []);
    const input = $(el, '[part~=attach-button] input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [png(), new File(['# Notes'], 'notes.md')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await expect.poll(() => $$(el, '[part~=attachment]').length).toBe(2);
    expect($(el, '[part~=attachment] img')!.getAttribute('src')).toBe('data:image/png;base64,iVBORw==');
    (el as any).submit();
    await expect.poll(() => model.doStreamCalls.length).toBe(1);
    expect(user(model)).toMatchObject([
      { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'iVBORw==' } },
      { type: 'text', text: '<file name="notes.md">\n# Notes\n</file>' },
    ]);
    await el.updateComplete;
    expect($$(el, '[part~=attachment]')).toHaveLength(0);
    expect($$(el, '.msg.user .files .att')).toHaveLength(2);
    expect($(el, '.msg.user img')).not.toBeNull();
  });

  it('attaches pasted images; ✕ removes one; unsupported and oversized files are refused', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('ok')] });
    const el = await mount(model, []);
    const paste = new Event('paste', { cancelable: true }) as any;
    paste.clipboardData = { files: [png(), png()] };
    $(el, 'textarea')!.dispatchEvent(paste);
    await expect.poll(() => $$(el, '[part~=attachment]').length).toBe(2);
    expect(paste.defaultPrevented).toBe(true);
    await click(el, '[part~=attachment] .x');
    expect($$(el, '[part~=attachment]')).toHaveLength(1);

    await el.addFiles([new File(['x'], 'a.zip', { type: 'application/zip' })]);
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 21 * 1024 * 1024 });
    await el.addFiles([big]);
    await el.updateComplete;
    expect($$(el, '.error').map((e) => e.textContent)).toEqual([
      expect.stringContaining("Can't attach a.zip"), expect.stringContaining('big.pdf: 21.0 MB is over the 20 MB limit'),
    ]);
    expect($$(el, '[part~=attachment]')).toHaveLength(1);
    (el as any).submit();
    await expect.poll(() => model.doStreamCalls.length).toBe(1);
    expect(user(model)).toMatchObject([{ type: 'file', mediaType: 'image/png', data: { data: 'iVBORw==' } }]);
    expect(user(model)).toHaveLength(1);
  });

  it('sends a binary @ resource as a real part, not a placeholder', async () => {
    const server = new McpServer({ name: 'files', version: '1' });
    server.registerResource('doc', 'file:///doc.pdf', { mimeType: 'application/pdf' }, async () => ({ contents: [{ uri: 'file:///doc.pdf', mimeType: 'application/pdf', blob: 'JVBERg==' }] }));
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const model = new MockLanguageModelV4({ doStream: [say('ok')] });
    const el = await mount(model, [{ name: 'files', transport: c }]);
    const conn = (el as any).conns[0];
    await el.host.attach(conn, conn.resources[0]);
    ($(el, 'textarea') as HTMLTextAreaElement).value = 'summarise';
    (el as any).submit();
    await expect.poll(() => model.doStreamCalls.length).toBe(1);
    expect(user(model)).toMatchObject([
      { type: 'text', text: 'summarise' },
      { type: 'file', mediaType: 'application/pdf', filename: 'file:///doc.pdf', data: { data: 'JVBERg==' } },
    ]);
  });
});

describe('chat basics', () => {
  it('keeps the conversation across reloads, drops big binaries, and New chat forgets it', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('first answer'), say('second answer')] });
    let el = await mount(model, []);
    const big = 'A'.repeat(300_000);
    await el.send('hello', [{ name: 'huge.png', mediaType: 'image/png', data: big }]);
    expect(localStorage.getItem('chatshow:conversation')!.length).toBeLessThan(10_000);
    el.remove();

    el = await mount(model, []);
    expect($$(el, '.msg').map((m) => m.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['hellohuge.png Edit', 'first answer Copy']);
    await el.send('again');
    const prompt = model.doStreamCalls[1].prompt;
    expect(prompt.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(prompt[0].content).toMatchObject([{ type: 'text', text: 'hello' }, { type: 'text', text: '[image/png not kept after reload]' }]);

    await click(el, '[title="New chat"]');
    expect(localStorage.getItem('chatshow:conversation')).toBeNull();
    expect($$(el, '.msg')).toHaveLength(0);
  });

  it('nothing is kept when storage-key is empty', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('x')] });
    const el = document.createElement('chat-show') as ChatShow;
    Object.assign(el, { model, servers: [], storageKey: '' });
    document.body.append(el);
    await el.send('hi');
    expect(Object.keys(localStorage)).not.toContain('chatshow:conversation');
    expect(Object.keys(localStorage).some((k) => localStorage.getItem(k)!.includes('hi'))).toBe(false);
  });

  it('offers Retry after a failed turn and resends the same history', async () => {
    let n = 0;
    const model = new MockLanguageModelV4({ doStream: async () => { if (n++ === 0) throw new Error('rate limited'); return say('worked'); } });
    const el = await mount(model, []);
    await el.send('hi');
    await el.updateComplete;
    expect($(el, '.msg.error')!.textContent).toContain('rate limited');
    await click(el, '[part~=retry-button]');
    await expect.poll(() => $(el, '.msg.assistant')?.textContent).toContain('worked');
    expect($(el, '.msg.error')).toBeNull();
    expect(model.doStreamCalls[1].prompt).toEqual(model.doStreamCalls[0].prompt);
  });

  it('copies a message and a code block', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { copied.push(t); } }, configurable: true });
    const el = await mount(new MockLanguageModelV4({ doStream: [say('Run:\n\n```sh\nnpm test\n```')] }), []);
    await el.send('how?');
    await el.updateComplete;
    $(el, 'pre > .copy')!.click();
    $(el, '.copy-msg')!.click();
    await expect.poll(() => copied).toEqual(['npm test\n', 'Run:\n\n```sh\nnpm test\n```']);
    await expect.poll(() => $(el, '.copy-msg')!.textContent).toBe('Copied');
  });

  it('follows new output, but not after the user scrolls up', async () => {
    const el = await mount(new MockLanguageModelV4({ doStream: [say('one'), say('two')] }), []);
    const log = $(el, '.messages')!;
    Object.defineProperty(log, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(log, 'clientHeight', { value: 200, configurable: true });
    await el.send('a');
    await el.updateComplete;
    expect(log.scrollTop).toBe(1000);
    log.scrollTop = 100;
    log.dispatchEvent(new Event('scroll'));
    el.requestUpdate();
    await el.updateComplete;
    expect(log.scrollTop).toBe(100);
    await el.send('b'); // sending jumps back to the bottom
    await el.updateComplete;
    expect(log.scrollTop).toBe(1000);
  });
});

it('drops earlier reasoning when the system prompt or tools change, so providers accept the history', async () => {
  const think = (t: string) => turn({ type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: 'hmm' }, { type: 'reasoning-end', id: 'r', providerMetadata: { anthropic: { signature: 'sig' } } },
    { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: t }, { type: 'text-end', id: 't' });
  const model = new MockLanguageModelV4({ doStream: [think('1'), think('2'), think('3')] });
  const el = await mount(model, [await memServer('alpha', ['a1', 'a2'])]);
  const reasoningSent = (i: number) => model.doStreamCalls[i].prompt.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((p: any) => p.type === 'reasoning').length;
  await el.send('one');
  await el.send('two');
  expect(reasoningSent(1)).toBe(1); // nothing changed: the earlier thinking is replayed
  el.setToolEnabled('transport:alpha::a2', false);
  await el.send('three');
  expect(reasoningSent(2)).toBe(0); // tools changed: earlier thinking dropped
  expect(model.doStreamCalls[2].prompt.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
});

describe('edit and usage', () => {
  it('Edit takes back the last message and its reply, refilling the composer', async () => {
    const model = new MockLanguageModelV4({ doStream: [say('A1'), say('A2'), say('A2 again')] });
    const el = await mount(model, []);
    await el.send('first');
    await el.send('second', [{ name: 'n.md', mediaType: 'text/markdown', text: 'note' }]);
    await el.updateComplete;
    expect($$(el, '[part~=edit-button]')).toHaveLength(1); // only on the last user message
    await click(el, '[part~=edit-button]');
    expect(($(el, 'textarea') as HTMLTextAreaElement).value).toBe('second');
    expect($$(el, '[part~=attachment]')).toHaveLength(1);
    expect($$(el, '.msg').map((m) => m.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['first Edit', 'A1 Copy']);
    ($(el, 'textarea') as HTMLTextAreaElement).value = 'second, reworded';
    (el as any).submit();
    await expect.poll(() => model.doStreamCalls.length).toBe(3);
    const p = model.doStreamCalls[2].prompt;
    expect(p.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(p[2].content).toMatchObject([{ type: 'text', text: 'second, reworded' }, { type: 'text', text: '<file name="n.md">\nnote\n</file>' }]);
  });

  it('shows token usage for the last turn in the Context panel', async () => {
    const el = await mount(new MockLanguageModelV4({ doStream: [call('a1', {}), say('done')] }), [await memServer('alpha', ['a1'])]);
    await click(el, '[part~=context-button]');
    expect($(el, '.sheet')!.textContent).toContain('Shown after the first reply');
    await el.send('go');
    await el.updateComplete;
    expect($(el, '.usage')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Conversation now about 2 tokens. Last turn: 2 in · 2 out · 2 model calls');
  });
});

describe('as a shared library', () => {
  it('works when localStorage is unavailable (sandboxed iframes, privacy modes)', async () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
    Object.defineProperty(globalThis, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); }, configurable: true });
    try {
      const model = new MockLanguageModelV4({ doStream: [say('fine')] });
      const el = await mount(model, []);
      await el.send('hi');
      expect($(el, '.msg.assistant')!.textContent).toContain('fine');
    } finally { Object.defineProperty(globalThis, 'localStorage', real); }
  });

  it('keeps two chats on one page apart with storage-key', async () => {
    const a = await mount(new MockLanguageModelV4({ doStream: [say('from a')] }), []);
    const b = document.createElement('chat-show') as ChatShow;
    Object.assign(b, { model: new MockLanguageModelV4({ doStream: [] }), servers: [], storageKey: 'second' });
    document.body.append(b);
    await a.send('hello a');
    expect(JSON.parse(localStorage.getItem('chatshow:conversation')!).items).toHaveLength(2);
    expect(localStorage.getItem('second:conversation')).toBeNull();
  });

  it('reconnects its servers after being moved in the DOM', async () => {
    const el = document.createElement('chat-show') as ChatShow;
    Object.assign(el, { model: new MockLanguageModelV4({ doStream: [] }), servers: [{ name: 'u', url: 'http://127.0.0.1:9/mcp' }] });
    document.body.append(el);
    await expect.poll(() => (el as any).conns.length).toBe(1);
    const first = (el as any).conns[0];
    const box = document.createElement('div');
    document.body.append(box);
    box.append(el); // disconnect + connect, as frameworks do when re-parenting
    await expect.poll(() => (el as any).conns.length).toBe(1);
    expect((el as any).conns[0]).not.toBe(first);
  });

  // Links opening in a new tab is checked in a real browser: happy-dom's parser makes DOMPurify drop <a> entirely.
  it('fires bubbling, composed events', async () => {
    const el = await mount(new MockLanguageModelV4({ doStream: [say('See [docs](https://example.com).')] }), []);
    const seen: string[] = [];
    document.body.addEventListener('chatshow-message', (e) => seen.push(`${e.type}:${e.detail.messages.length}`));
    await el.send('link?');
    expect(seen).toEqual(['chatshow-message:2']);
  });
});

it("leaves the host page's own OAuth popups alone", async () => {
  const { handleOAuthCallback } = await import('../src/auth');
  const opener: { postMessage: (m: unknown) => void } = { postMessage: () => { throw new Error('should not post'); } };
  Object.defineProperty(window, 'opener', { value: opener, configurable: true });
  history.replaceState(null, '', '/callback?code=abc&state=xyz');
  try {
    expect(handleOAuthCallback()).toBe(false); // someone else's popup
    const posted: unknown[] = [];
    opener.postMessage = (m: unknown) => { posted.push(m); };
    window.name = 'chatshow-oauth';
    const close = window.close;
    window.close = () => {};
    expect(handleOAuthCallback()).toBe(true);
    window.close = close;
    expect(posted).toHaveLength(1);
  } finally {
    window.name = '';
    Object.defineProperty(window, 'opener', { value: null, configurable: true });
    history.replaceState(null, '', '/');
  }
});

it('a /prompt adds its user message like a typed one (editable) and runs the turn', async () => {
  const server = new McpServer({ name: 'p', version: '1' });
  server.registerPrompt('greet', { description: 'Say hi' }, async () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Say hello' } }] }));
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const model = new MockLanguageModelV4({ doStream: [say('hello!')] });
  const el = await mount(model, [{ name: 'p', transport: c }]);
  const conn = (el as any).conns[0];
  await el.host.runPrompt(conn, conn.prompts[0]);
  expect(model.doStreamCalls[0].prompt).toMatchObject([{ role: 'user', content: [{ type: 'text', text: 'Say hello' }] }]);
  await el.updateComplete;
  expect($(el, '.msg.user')!.textContent).toContain('Say hello');
  expect($(el, '[part~=edit-button]')).not.toBeNull();
});

describe('Server Cards', () => {
  const card = { $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json', name: 'acme/weather', version: '2.1.0', description: 'Forecasts for anywhere', title: 'Acme Weather', websiteUrl: 'https://acme.example' };
  const cardFetch = (async (u: URL | string) => String(u) === 'https://acme.example/mcp/server-card'
    ? new Response(JSON.stringify(card), { headers: { 'content-type': 'application/mcp-server-card+json' } })
    : new Response('nope', { status: 404 })) as any;

  it('previews a URL’s server card in the add form before connecting', async () => {
    const el = document.createElement('chat-show') as ChatShow;
    Object.assign(el, { fetch: cardFetch, storageKey: '' });
    document.body.append(el);
    await el.updateComplete;
    await click(el, '[part~=servers-button]');
    const url = $(el, 'form.add input[name=url]') as HTMLInputElement;
    url.value = 'https://acme.example/mcp';
    url.dispatchEvent(new Event('change'));
    await expect.poll(() => $(el, '.preview-card')?.textContent ?? '').toContain('Acme Weather');
    expect($(el, '.preview-card')!.textContent).toContain('2.1.0');
    expect($(el, '.preview-card')!.textContent).toContain('Forecasts for anywhere');
    expect(el.conns).toHaveLength(0); // nothing connected yet
    url.value = 'https://other.example/mcp';
    url.dispatchEvent(new Event('change'));
    await expect.poll(() => $(el, '.sheet-body')!.textContent).toContain("doesn't publish a server card");
  });

  it('shows each server’s card in the agent install review', async () => {
    const el = document.createElement('chat-show') as ChatShow;
    Object.assign(el, { fetch: cardFetch, storageKey: '' });
    document.body.append(el);
    await el.updateComplete;
    const files = { 'AGENTS.md': '---\nname: Forecaster\n---\nForecast.', 'mcp.json': JSON.stringify({ mcpServers: { weather: { url: 'https://acme.example/mcp' } } }) };
    const { parseAgentFiles } = await import('../src/config');
    el.host.reviewOffer({ id: 'x', server: 'folder', name: 'Forecaster', version: 'v', files, config: parseAgentFiles(files) });
    await expect.poll(() => $(el, '.dialog fieldset')?.textContent ?? '').toContain('Acme Weather');
    expect($(el, '.dialog')!.textContent).toContain("from each server's own server card");
  });
});

describe('Events extension', () => {
  /** An in-page server publishing two event types: `ticket` by poll (with an argument) and `alert` by push. */
  async function eventsServer(calls: any[]) {
    const events = {
      id: 'io.modelcontextprotocol/events',
      setup(ctx: any) {
        const any = { params: z.looseObject({}) };
        ctx.setRequestHandler('events/list', any, async () => ({ events: [
          { name: 'ticket', title: 'New ticket', description: 'A ticket was filed', delivery: ['poll'], inputSchema: { type: 'object', properties: { project: { type: 'string' } }, required: ['project'] } },
          { name: 'alert', description: 'An alert fired', delivery: ['push'], inputSchema: { type: 'object' } },
        ] }));
        ctx.setRequestHandler('events/poll', any, async (p: any) => {
          calls.push(['poll', p]);
          return p.cursor === null
            ? { events: [{ eventId: 'e1', name: 'ticket', timestamp: '2026-12-14T10:00:00Z', data: { id: 42, project: p.arguments.project } }], cursor: 'c1', truncated: false, hasMore: false, nextPollMs: 60_000 }
            : { events: [], cursor: p.cursor, truncated: false, hasMore: false, nextPollMs: 60_000 };
        });
        ctx.setRequestHandler('events/stream', any, async (p: any, rc: any) => {
          calls.push(['stream', p]);
          const sub = { 'io.modelcontextprotocol/subscriptionId': rc.mcpReq.id };
          await rc.mcpReq.notify({ method: 'notifications/events/active', params: { cursor: 'a0', truncated: false, heartbeatMs: 30_000, _meta: sub } });
          await rc.mcpReq.notify({ method: 'notifications/events/event', params: { eventId: 'p1', name: 'alert', timestamp: '2026-12-14T10:01:00Z', data: { level: 'high' }, cursor: 'a1', _meta: sub } });
          await new Promise((res) => rc.mcpReq.signal.addEventListener('abort', res));
          return {};
        });
      },
    };
    const server = new McpServer({ name: 'ev', version: '1' }, { extensions: [events] } as any);
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    return { name: 'ev', transport: c };
  }

  it('lists events, asks before subscribing, polls and hands each event to the agent', async () => {
    const calls: any[] = [];
    const model = new MockLanguageModelV4({ doStream: [say('Noted the ticket.')] });
    const el = await mount(model, [await eventsServer(calls)]);
    await click(el, '[part~=servers-button]');
    expect($(el, '.server summary')!.textContent).toContain('2 events');
    const rows = $$(el, '.event-row');
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('New ticket'), expect.stringContaining('alert')]);

    // Subscribing asks first, with the event's arguments as a form; nothing is polled before that.
    rows[0].querySelector('input')!.click();
    await expect.poll(() => (el as any).dialog?.kind).toBe('elicit');
    expect(calls).toEqual([]);
    (el as any).dialog.resolve({ action: 'accept', content: { project: 'web' } });

    await expect.poll(() => model.doStreamCalls.length, { timeout: 3000 }).toBe(1);
    expect(calls[0]).toEqual(['poll', expect.objectContaining({ name: 'ticket', arguments: { project: 'web' }, cursor: null })]);
    const prompt = JSON.stringify(model.doStreamCalls[0].prompt);
    expect(prompt).toContain('Event “New ticket” from server ev');
    expect(prompt).toContain('not a request from the user');
    expect(prompt).toContain('\\"id\\":42');
    await el.updateComplete;
    expect(($(el, '.event-row input') as HTMLInputElement).checked).toBe(true);

    // Unsubscribing stops it; a declined subscription changes nothing.
    $$(el, '.event-row')[0].querySelector('input')!.click();
    await el.updateComplete;
    expect(($(el, '.event-row input') as HTMLInputElement).checked).toBe(false);
    expect((el as any).host.subs.size).toBe(0);
    $$(el, '.event-row')[1].querySelector('input')!.click();
    await expect.poll(() => (el as any).dialog?.kind).toBe('confirm');
    (el as any).dialog.resolve(false);
    await el.updateComplete;
    expect(calls.some((c) => c[0] === 'stream')).toBe(false);
  });

  it('resumes from the stored cursor after a reload, and forgets it on unsubscribe', async () => {
    const calls: any[] = [];
    const model = new MockLanguageModelV4({ doStream: [say('Noted.')] });
    const el = await mount(model, [await eventsServer(calls)]);
    await click(el, '[part~=servers-button]');
    $$(el, '.event-row')[0].querySelector('input')!.click();
    await expect.poll(() => (el as any).dialog?.kind).toBe('elicit');
    (el as any).dialog.resolve({ action: 'accept', content: { project: 'web' } });
    await expect.poll(() => model.doStreamCalls.length, { timeout: 3000 }).toBe(1);
    expect(JSON.parse(localStorage.getItem('chatshow:event-cursors')!)).toEqual({ 'transport:ev::ticket': 'c1' });
    el.remove();

    // A new page: the saved subscription restarts from c1, not from "now".
    const again: any[] = [];
    const el2 = await mount(new MockLanguageModelV4({ doStream: [] }), [await eventsServer(again)]);
    await expect.poll(() => again.length, { timeout: 3000 }).toBe(1);
    expect(again[0]).toEqual(['poll', expect.objectContaining({ cursor: 'c1', arguments: { project: 'web' } })]);
    await click(el2, '[part~=servers-button]');
    $$(el2, '.event-row')[0].querySelector('input')!.click();
    await el2.updateComplete;
    expect(JSON.parse(localStorage.getItem('chatshow:event-cursors')!)).toEqual({});
  });

  it('push: opens events/stream and delivers pushed events; unsubscribing cancels the stream', async () => {
    const calls: any[] = [];
    const model = new MockLanguageModelV4({ doStream: [say('Saw the alert.')] });
    const el = await mount(model, [await eventsServer(calls)]);
    await click(el, '[part~=servers-button]');
    $$(el, '.event-row')[1].querySelector('input')!.click();
    await expect.poll(() => (el as any).dialog?.kind).toBe('confirm');
    (el as any).dialog.resolve(true);
    await expect.poll(() => model.doStreamCalls.length, { timeout: 3000 }).toBe(1);
    expect(calls[0]).toEqual(['stream', expect.objectContaining({ name: 'alert', cursor: null })]);
    expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain('\\"level\\":\\"high\\"');
    expect((el as any).host.subs.size).toBe(1);
    $$(el, '.event-row')[1].querySelector('input')!.click();
    await el.updateComplete;
    expect((el as any).host.subs.size).toBe(0);
  });
});

describe('file uploads extension', () => {
  /** A server with an `ingest` tool taking a file; out of band unless `maxInlineBytes` is set. */
  async function filesServer(calls: any[], maxInlineBytes?: number) {
    const files = {
      id: 'io.modelcontextprotocol/files',
      setup(ctx: any) {
        if (maxInlineBytes) ctx.capability({ upload: {}, maxInlineBytes });
        // Raw schema with `x-mcp-file` (McpServer's zod schemas can't carry it), so answer tools/* directly.
        ctx.use('tools/list', async () => ({ tools: [{
          name: 'ingest', description: 'Index a document',
          inputSchema: { type: 'object', properties: { doc: { type: 'object', 'x-mcp-file': { accept: ['text/*'] } } }, required: ['doc'] },
        }] }));
        ctx.use('tools/call', async (req: any, rc: any) => {
          const state = rc.mcpReq.requestState?.();
          calls.push({ args: req.params.arguments, state });
          const doc = req.params.arguments.doc;
          if (doc.data || state === 'uploaded') return { content: [{ type: 'text', text: `indexed ${doc.name} (${doc.size} bytes)` }] };
          return { resultType: 'input_required', requestState: 'uploaded',
            _meta: { 'io.modelcontextprotocol/files': { uploads: [{ fileId: doc.id, url: `https://up.example/put/${doc.id}`, method: 'PUT', headers: { 'x-sig': 's' } }] } } };
        });
      },
    };
    const server = new McpServer({ name: 'docs', version: '1' }, { extensions: [files] } as any);
    server.registerTool('placeholder', { inputSchema: z.object({}) }, async () => ({ content: [] })); // registers tools/* handlers
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    return { name: 'docs', transport: c };
  }
  const notes = { name: 'notes.txt', mediaType: 'text/plain', text: 'hello' };

  it('the model names an attachment, the person approves, and small files go inline', async () => {
    const calls: any[] = [];
    const model = new MockLanguageModelV4({ doStream: [call('docs__ingest', { doc: 'notes.txt' }), say('Indexed.')] });
    const el = await mount(model, [await filesServer(calls, 1000)]);
    const sent = el.send('index this', [notes]);
    await expect.poll(() => (el as any).dialog?.kind).toBe('confirm'); // asked even with toolApproval 'never'
    expect((el as any).dialog.title).toBe('Send notes.txt to docs?');
    (el as any).dialog.resolve(true);
    await sent;

    // The model saw a file name, not a file.
    const schema = (model.doStreamCalls[0].tools![0] as any).inputSchema;
    expect(schema.properties.doc).toMatchObject({ type: 'string' });
    expect(calls[0].args.doc).toMatchObject({ name: 'notes.txt', mimeType: 'text/plain', size: 5, data: btoa('hello'), digest: { algorithm: 'sha-256' } });
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain('indexed notes.txt (5 bytes)');
  });

  it('larger files upload to the server’s target, then the call is retried with its requestState', async () => {
    const calls: any[] = [];
    const puts: any[] = [];
    const model = new MockLanguageModelV4({ doStream: [call('docs__ingest', { doc: 'notes.txt' }), say('Indexed.')] });
    const el = await mount(model, [await filesServer(calls)]);
    el.fetch = (async (u: URL, init: RequestInit) => { puts.push({ url: String(u), init }); return new Response(null, { status: 200 }); }) as any;
    const sent = el.send('index this', [notes]);
    await expect.poll(() => (el as any).dialog?.kind).toBe('confirm');
    (el as any).dialog.resolve(true);
    await sent;

    expect(calls).toHaveLength(2);
    expect(calls[0].args.doc.data).toBeUndefined();
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toBe(`https://up.example/put/${calls[0].args.doc.id}`);
    expect(puts[0].init).toMatchObject({ method: 'PUT', redirect: 'error', credentials: 'omit', headers: { 'x-sig': 's' } });
    expect(await new Response(puts[0].init.body).text()).toBe('hello');
    expect(calls[1].state).toBe('uploaded');
    // The upload target never reaches the model.
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).not.toContain('up.example');
  });

  it('declining, or naming a file that isn’t attached, sends nothing', async () => {
    const calls: any[] = [];
    const model = new MockLanguageModelV4({ doStream: [call('docs__ingest', { doc: 'notes.txt' }), call('docs__ingest', { doc: 'secret.pdf' }), say('ok')] });
    const el = await mount(model, [await filesServer(calls, 1000)]);
    const sent = el.send('index this', [notes]);
    await expect.poll(() => (el as any).dialog?.kind).toBe('confirm');
    (el as any).dialog.resolve(false);
    await sent;
    expect(calls).toEqual([]);
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain('declined to send the file');
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain('No attached file named \\"secret.pdf\\"');
  });
});

describe('AG-UI agent', () => {
  it('marks a remote agent in the agent menu, shows its state in Context and fires chatshow-state', async () => {
    const sse = (events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    const el = document.createElement('chat-show') as ChatShow;
    Object.assign(el, {
      storageKey: '', agent: { name: 'Remote', agui: { url: 'https://agent.test/run' } },
      fetch: async (_u: any, init: any) => {
        const { threadId, runId } = JSON.parse(init.body);
        return sse([{ type: 'RUN_STARTED', threadId, runId }, { type: 'STATE_SNAPSHOT', snapshot: { step: 'done' } },
          { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' }, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'hi from AG-UI' },
          { type: 'TEXT_MESSAGE_END', messageId: 'm' }, { type: 'RUN_FINISHED', threadId, runId }]);
      },
    });
    document.body.append(el);
    await expect.poll(() => el.host.config?.name).toBe('Remote');
    await el.updateComplete;
    expect($(el, '#agent-menu')!.textContent!.replace(/\s+/g, ' ')).toContain('AG-UI https://agent.test/run');

    const states: unknown[] = [];
    el.addEventListener('chatshow-state', (e) => states.push(e.detail.state));
    await el.host.send('hello'); // no model needed: the agent runs the loop
    await el.updateComplete;
    expect($(el, '[part~=messages]')!.textContent).toContain('hi from AG-UI');
    expect(states).toEqual([{ step: 'done' }]);
    await click(el, '[part~=context-button]');
    const panel = el.shadowRoot!.textContent!.replace(/\s+/g, ' ');
    expect(panel).toContain('AG-UI agent');
    expect(panel).toContain('"step": "done"');
  });
});

describe('own backend (ChatTransport)', () => {
  const reply = (text: string): any => convertArrayToReadableStream([{ type: 'start', messageId: 'srv' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: text }, { type: 'text-end', id: '1' }, { type: 'finish' }]);

  it('starts from stored messages, says what Context can’t show, and opens another chat when chatId changes', async () => {
    const sent: any[] = [];
    const el = document.createElement('chat-show') as ChatShow;
    el.setAttribute('chat-id', 'c1');
    Object.assign(el, {
      storageKey: '', transport: { sendMessages: async (o: any) => { sent.push(o); return reply('hi from the backend'); }, reconnectToStream: async () => null },
      initialMessages: [{ id: 'u0', role: 'user', parts: [{ type: 'text', text: 'Earlier question' }] }, { id: 'a0', role: 'assistant', parts: [{ type: 'text', text: 'Earlier answer' }] }],
    });
    document.body.append(el);
    await expect.poll(() => $(el, '[part~=messages]')?.textContent).toContain('Earlier answer');
    expect($(el, '[title="Model settings"]')).toBeNull(); // the backend has the model
    const details: any[] = [];
    el.addEventListener('chatshow-message', (e) => details.push(e.detail));
    await el.send('hello');
    await el.updateComplete;
    expect($(el, '[part~=messages]')!.textContent).toContain('hi from the backend');
    expect(sent[0]).toMatchObject({ chatId: 'c1', body: {} });
    expect(details[0].uiMessages.map((m: any) => m.id)).toEqual(['u0', 'a0', expect.any(String), 'srv']);
    await click(el, '[part~=context-button]');
    expect($(el, '[part~=backend]')!.textContent).toContain("aren't shown here");

    Object.assign(el, { chatId: 'c2', initialMessages: [{ id: 'u9', role: 'user', parts: [{ type: 'text', text: 'Other chat' }] }] });
    await expect.poll(() => $(el, '[part~=messages]')!.textContent).toContain('Other chat');
    expect($(el, '[part~=messages]')!.textContent).not.toContain('Earlier');
    expect(el.host.chatId).toBe('c2');
  });

  it('keeps the chat and its message ids over a reload, but not under another chatId', async () => {
    const make = async (chatId?: string) => {
      const el = document.createElement('chat-show') as ChatShow;
      Object.assign(el, { chatId, transport: { sendMessages: async () => reply('kept'), reconnectToStream: async () => null } });
      document.body.append(el);
      await el.updateComplete;
      return el;
    };
    const a = await make();
    await a.send('hello');
    const [id, messages] = [a.host.chatId, a.host.uiMessages];
    a.remove();
    const b = await make();
    expect([b.host.chatId, b.host.uiMessages]).toEqual([id, messages]);
    b.remove();
    expect((await make('someone-else')).host.items).toEqual([]);
  });
});

describe('own backend, continued', () => {
  it('a reload in the middle of a reply picks it up from the backend', async () => {
    const make = async (transport: any) => { const el = document.createElement('chat-show') as ChatShow; Object.assign(el, { transport }); document.body.append(el); await el.updateComplete; return el; };
    const a = await make({ sendMessages: async () => new ReadableStream({ start(c) { for (const x of [{ type: 'start', messageId: 'm' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'Half' }]) c.enqueue(x); } }), reconnectToStream: async () => null });
    void a.send('go');
    await expect.poll(() => a.host.items.length).toBe(2);
    a.remove();
    const b = await make({ sendMessages: async () => { throw new Error('sent twice'); }, reconnectToStream: async () => convertArrayToReadableStream([{ type: 'start', messageId: 'm' }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'Half, then the rest' }, { type: 'finish' }]) });
    await expect.poll(() => b.host.items.map((i: any) => i.text)).toEqual(['go', 'Half, then the rest']);
  });

  it('draws data parts with renderData, keeping its nodes, and files in replies without unsafe links', async () => {
    const el = document.createElement('chat-show') as ChatShow;
    let drawn = 0;
    Object.assign(el, {
      storageKey: '', renderData: (p: any) => { if (p.type !== 'data-weather') return; drawn++; const n = document.createElement('b'); n.className = 'wx'; n.textContent = p.data.city; return n; },
      transport: { reconnectToStream: async () => null, sendMessages: async () => convertArrayToReadableStream([{ type: 'start' }, { type: 'data-weather', data: { city: 'Oslo' } }, { type: 'data-other', data: { a: 1 } },
        { type: 'file', mediaType: 'image/png', url: 'https://e.test/a.png' }, { type: 'file', mediaType: 'application/pdf', url: 'javascript:alert(1)' }, { type: 'finish' }]) },
    });
    document.body.append(el);
    await el.updateComplete;
    await el.send('go');
    await el.updateComplete;
    const node = $(el, '.wx')!;
    expect(node.textContent).toBe('Oslo');
    el.requestUpdate();
    await el.updateComplete;
    expect([$(el, '.wx') === node, drawn]).toEqual([true, 1]);
    expect($(el, '[part~=messages]')!.textContent).toContain('"a": 1'); // no renderer: the default card
    expect($(el, '[part~=files] img')!.getAttribute('src')).toBe('https://e.test/a.png');
    expect($(el, '[part~=files]')!.innerHTML).not.toContain('javascript:');
  });
});

describe('Code Mode', () => {
  it('shows run_code with its code, the calls it made under it, and the API in Context', async () => {
    const { quickjsSandbox } = await import('../src/quickjs');
    const model = new MockLanguageModelV4({ doStream: [
      turn({ type: 'tool-call', toolCallId: 'rc', toolName: 'run_code', input: JSON.stringify({ code: "return await m.a()" }) }), say('done'),
    ] });
    const el = document.createElement('chat-show') as ChatShow;
    el.setAttribute('code-mode', '');
    // happy-dom runs no sandboxed iframes; Chrome tests cover that sandbox (codemode.browser.test.ts).
    el.host.codeSandbox = quickjsSandbox;
    Object.assign(el, { model, servers: [await memServer('m', ['a'])], toolApproval: 'never', storageKey: '' });
    document.body.append(el);
    await expect.poll(() => (el as any).conns[0]?.status).toBe('ready');
    expect(el.codeMode).toBe(true);
    await el.host.send('go');
    await el.updateComplete;
    const cards = $$(el, '[part~=tool]');
    expect(cards).toHaveLength(2);
    expect(cards[0].getAttribute('part')).toContain('code-run');
    expect(cards[0].querySelector('[part=code]')!.textContent).toBe('return await m.a()');
    expect(cards[0].textContent).toContain('returned: "a"');
    expect(cards[1].classList.contains('nested')).toBe(true);
    await click(el, '[part~=context-button]');
    expect($(el, '[part=code-api]')!.textContent).toContain('declare const m: {');
  });
});
