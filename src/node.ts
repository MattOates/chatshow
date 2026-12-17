/// <reference types="node" />
// The same host for terminal apps: agent folders from disk, stdio MCP servers, files as attachments, and a readline chat.
// Everything in `./core.js` works here too; this adds what only Node has.
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { FetchLike, Transport } from '@modelcontextprotocol/client';
import type { ChatTransport, LanguageModel, ModelMessage, UIMessage } from 'ai';
import { parseAgentFiles, type AgentConfig, type AgentInput, type FileMap, type LoadOptions, type McpServerConfig } from './config.js';
import { ChatHost, agentName, installReview, type Dialog, type Item } from './host.js';
import { MAX_ATTACHMENT, isMediaFile, isTextFile, resultText, type Attachment } from './messages.js';

export * from './core.js';
export { quickjsSandbox } from './quickjs.js';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.venv', '__pycache__']);
const MAX_FILE = 1024 * 1024;

/** A folder as a path → text map (what `parseAgentFiles` reads), skipping dependency folders and large files. */
export async function readDir(dir: string): Promise<FileMap> {
  const root = resolve(dir);
  const files: FileMap = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(e.parentPath, e.name);
    const rel = relative(root, path).split(/[\\/]/);
    if (!e.isFile() || rel.some((p) => SKIP.has(p)) || (await stat(path)).size > MAX_FILE) continue;
    const text = await readFile(path, 'utf8');
    if (!text.includes('\0')) files[[basename(root), ...rel].join('/')] = text; // keep the folder name: it's the fallback agent name
  }
  return files;
}

/** Loads an agent from a folder in any format `parseAgentFiles` understands. */
export async function loadAgentDir(dir: string, opts?: LoadOptions): Promise<AgentConfig> {
  const agent = parseAgentFiles(await readDir(dir), opts);
  agent.name ||= basename(resolve(dir)); // a one-file folder has no shared prefix to take the name from
  return agent;
}

/** Starts a stdio server (`command`) as a child process, with its `env` and `cwd`. Undefined for URL servers. */
export function stdioTransport(s: McpServerConfig): Transport | undefined {
  if (!s.command || s.url) return;
  return new StdioClientTransport({ command: s.command, args: s.args, env: s.env && { ...process.env as Record<string, string>, ...s.env }, cwd: s.cwd, stderr: 'ignore' });
}

const MEDIA: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav' };

/** A file from disk as an attachment: text-like files as text; images, PDFs and audio as base64. */
export async function readFileAttachment(path: string): Promise<Attachment> {
  const name = basename(path);
  const mediaType = MEDIA[extname(name).slice(1).toLowerCase()] ?? (isTextFile(name, '') ? 'text/plain' : '');
  if (!isTextFile(name, mediaType) && !isMediaFile(mediaType)) throw new Error(`Can't attach ${name}: not text, an image, a PDF or audio`);
  if ((await stat(path)).size > MAX_ATTACHMENT) throw new Error(`${name} is over ${MAX_ATTACHMENT / 1024 / 1024} MB`);
  const bytes = await readFile(path);
  return isMediaFile(mediaType) ? { name, mediaType, data: bytes.toString('base64') } : { name, mediaType, text: bytes.toString('utf8') };
}

/** A ChatHost that starts stdio servers and takes options like the element's properties. */
export function nodeHost(o: HostOptions = {}): ChatHost {
  const h = new ChatHost();
  h.transportFor = stdioTransport;
  if (o.model) h.model = o.model;
  if (o.fetch) h.fetch = o.fetch;
  if (o.toolApproval) h.toolApproval = o.toolApproval;
  if (o.storageKey !== undefined) h.storageKey = o.storageKey;
  if (o.aguiUrl) h.aguiUrl = o.aguiUrl;
  if (o.transport) h.transport = o.transport;
  if (o.chatId) h.chatId = o.chatId;
  if (o.initialMessages) h.initialMessages = o.initialMessages;
  if (o.codeMode) h.codeMode = o.codeMode;
  h.servers = o.servers ?? [];
  return h;
}

/** The element's properties, for terminal hosts. */
export interface HostOptions {
  model?: LanguageModel;
  /** A remote AG-UI agent that runs the loop instead of `model` (needs `@ag-ui/client`). */
  aguiUrl?: string;
  /** Your backend runs the loop instead of `model`: an AI SDK `ChatTransport`, such as `new DefaultChatTransport({ api })`. */
  transport?: ChatTransport<UIMessage>;
  /** The conversation's id, sent to your backend. */
  chatId?: string;
  /** A conversation to start with, such as one your backend stored. */
  initialMessages?: UIMessage[];
  /** Code Mode: the model writes code against its tools, run in QuickJS (needs `quickjs-emscripten`). */
  codeMode?: boolean | { timeoutMs?: number };
  /** Agent config, file map or URL. */
  agent?: AgentInput;
  servers?: McpServerConfig[];
  fetch?: FetchLike;
  toolApproval?: 'auto' | 'always' | 'never';
  /** What's kept on the device (needs `--localstorage-file` in Node); empty keeps nothing. */
  storageKey?: string;
}

export interface ReplOptions extends HostOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/** Answers a host dialog with plain questions (the REPL's way of showing it). */
export async function answerDialog(d: Dialog, ask: (q: string) => Promise<string>, host: ChatHost) {
  const yes = async (q: string) => /^y(es)?$/i.test((await ask(`${q} [y/N]`)).trim());
  switch (d.kind) {
    case 'confirm': {
      const q = [d.title, d.text, ...(d.list ?? []).map((x) => `  · ${x}`), d.note, d.preview].filter(Boolean).join('\n');
      const a = (await ask(`${q} [y/N${d.allowAlways ? '/a(lways)' : ''}]`)).trim();
      if (d.allowAlways && /^a(lways)?$/i.test(a)) host.allowAlways(d.allowAlways);
      return d.resolve(/^(y(es)?|a(lways)?)$/i.test(a));
    }
    case 'elicit': {
      const p = d.params as any;
      if (p.mode === 'url') return d.resolve({ action: (await yes(`${d.server} asks you to open ${p.url}\n${p.message}\nOpened it?`)) ? 'accept' : 'decline' });
      const content: Record<string, unknown> = {};
      for (const [k, s] of Object.entries<any>(p.requestedSchema?.properties ?? {})) {
        const v = (await ask(`${d.server}: ${p.message}\n${s.title ?? k}${s.enum ? ` (${s.enum.join('/')})` : ''}:`)).trim();
        if (v !== '') content[k] = s.type === 'boolean' ? /^y|true/i.test(v) : s.type === 'number' || s.type === 'integer' ? Number(v) : s.type === 'array' ? v.split(/\s*,\s*/) : v;
      }
      return d.resolve({ action: 'accept', content: content as any });
    }
    case 'prompt': {
      const args: Record<string, string> = {};
      for (const a of d.prompt.arguments ?? []) args[a.name] = (await ask(`/${d.prompt.name} ${a.name}${a.required ? ' *' : ''}:`)).trim();
      return d.resolve(args);
    }
    case 'install': {
      const r = installReview(d);
      const approved: string[] = [];
      for (const s of r.servers) if (await yes(`Connect ${s.name} (${s.url})${s.card?.description ? ` · ${s.card.description}` : ''}?`)) approved.push(s.name);
      return d.resolve((await yes(`${d.previous ? 'Update' : 'Install'} agent “${d.offer.name}”? ${r.source}`)) ? approved : undefined);
    }
    case 'settings': {
      const provider = (await ask('Provider (anthropic/openai-compatible):')).trim() === 'openai-compatible' ? 'openai-compatible' : 'anthropic';
      const model = (await ask(`Model${d.suggestedModel ? ` (${d.suggestedModel})` : ''}:`)).trim() || d.suggestedModel?.replace(/^[^:]+:/, '');
      if (!model) return d.resolve(undefined);
      const baseURL = provider === 'anthropic' ? undefined : (await ask('Base URL:')).trim();
      const apiKey = process.env[provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY']; // never typed into the transcript
      return d.resolve({ provider, model, baseURL, apiKey });
    }
  }
}

/**
 * A line-by-line terminal chat over {@link ChatHost}: streamed replies, tool calls, dialogs as questions.
 * Ctrl-C stops a turn, `/exit` or Ctrl-D quits. Returns the conversation.
 */
export async function repl(o: ReplOptions): Promise<ModelMessage[]> {
  const out = o.output ?? process.stdout;
  const rl = createInterface({ input: o.input ?? process.stdin, output: out, terminal: false });
  const host = nodeHost(o);
  // Print what's new in the conversation: streamed text by its length so far, other items once.
  const shown = new Map<Item, number>();
  let asking: Dialog | undefined;
  host.addEventListener('change', () => {
    for (const i of host.items) {
      const n = shown.get(i);
      if (i.kind === 'assistant') { out.write(i.text.slice(n ?? 0)); shown.set(i, i.text.length); continue; }
      if (i.kind === 'tool') {
        const state = i.result ? (i.result.isError ? 'failed' : 'done') : i.task ? `task ${i.task.status}` : 'running';
        if (n === undefined || (i.result && n !== 2)) out.write(`\n· ${i.tool.mcpTool?.title ?? i.tool.mcpTool?.name ?? i.tool.name}${i.tool.server ? ` · ${i.tool.server.name}` : ''} (${state})\n`);
        if (i.result?.isError && n !== 2) out.write(`  ✗ ${resultText(i.result)}\n`);
        shown.set(i, i.result ? 2 : 1);
        continue;
      }
      if (n !== undefined) continue;
      shown.set(i, 1);
      if (i.kind === 'data') out.write(`\n· ${i.type.slice(5)}: ${JSON.stringify(i.data)}\n`);
      if (i.kind === 'error') out.write(`\n! ${i.text}\n`);
      else if (i.kind === 'notice') out.write(`\n— ${i.text} —\n`);
    }
    const d = host.dialog;
    if (d && d !== asking) { asking = d; void answerDialog(d, (q) => rl.question(`${q} `), host); }
  });
  host.addEventListener('log', (e) => { const l = (e as CustomEvent).detail; if (l.level === 'error') process.stderr.write(`[${l.server}] ${typeof l.data === 'string' ? l.data : JSON.stringify(l.data)}\n`); });
  await host.start(o.agent);
  for (const i of host.items) shown.set(i, i.kind === 'assistant' ? i.text.length : 2); // restored history isn't reprinted
  for (const c of host.conns) if (c.status !== 'ready') out.write(`! ${c.name}: ${c.error ?? c.status}\n`);
  out.write(`${host.config ? agentName(host.config) : 'No agent'} · ${host.usable().length}/${host.conns.length} servers · ${host.context().tools.filter((t) => t.on).length} tools · /exit to quit\n`);

  const onSigint = () => (host.busy ? host.stop() : rl.close());
  process.on('SIGINT', onSigint);
  try {
    for (;;) {
      const line = await rl.question('> ').catch(() => undefined); // closed: Ctrl-D or end of input
      if (line === undefined || line.trim() === '/exit') break;
      await host.send(line);
      out.write('\n');
    }
  } finally {
    process.off('SIGINT', onSigint);
    rl.close();
    host.dispose();
  }
  return host.messages;
}
