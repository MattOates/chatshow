// The app's own backend runs the loop, over the AI SDK's chat protocol (what `useChat` speaks): a
// `ChatTransport` sends the conversation as `UIMessage`s and streams the reply back. The host shows the
// backend's tool calls, answers its approval requests, and runs the page's MCP tools when it calls them.
// https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol
import { convertToModelMessages, generateId, getToolName, isToolUIPart, readUIMessageStream, type ChatTransport, type ModelMessage, type ToolSet, type UIMessage, type UIMessageChunk } from 'ai';
import type { CallToolResult } from '@modelcontextprotocol/client';
import type { Item } from './host.js';
import { errorResult, type HostTool, type LoopEvent } from './loop.js';
import { resultText, toModelOutput, type Attachment } from './messages.js';

/** The conversation as `UIMessage`s. `at` is where each starts in the host's `messages`; `covered` is how many of those are in here. */
export interface UiThread {
  id: string;
  entries: { at: number; message: UIMessage }[];
  covered: number;
  /** A turn that isn't finished: what came back so far, where its items start, and whether it was still running when last saved. */
  turn?: { replies: UIMessage[]; from: number; open: boolean };
}

export interface TransportRunOptions {
  transport: ChatTransport<UIMessage>;
  chatId: string;
  messages: UIMessage[];
  /** What an unfinished turn got so far: it goes on from there. */
  replies?: UIMessage[];
  /** The page closed while the reply streamed: pick that stream up instead of sending again. */
  resume?: boolean;
  /** The page's tools (MCP, skills). Sent in the request body as `tools`, only when there are any. */
  tools: HostTool[];
  /** The page's instructions (agent, servers, app context, skills). Sent in the request body as `system`, only when there are any. */
  system?: string;
  maxSteps?: number;
  signal?: AbortSignal;
  /** The assistant messages of this turn, each time they change. */
  onReply: (replies: UIMessage[]) => void;
  /** A point the turn can go on from, after a failure or a reload. */
  onSave: (replies: UIMessage[]) => void;
  /** Progress and results of the page's tools. */
  onEvent: (e: LoopEvent) => void;
  /** The host's usual approval, for the page's tools. `again`: it may have run before the page closed. */
  approve: (tool: HostTool, args: Record<string, unknown>, again: boolean) => Promise<boolean>;
  /** The backend requires an answer before it runs one of its own tools. */
  confirm: (tool: string, args: unknown, reason?: string) => Promise<boolean>;
  /** Custom `data-*` parts, as they arrive. */
  onData: (part: { type: string; id?: string; data: unknown; transient?: boolean }) => void;
  onStatus: (text?: string) => void;
}

type ToolPart = Extract<UIMessage['parts'][number], { toolCallId: string }>;

/**
 * One turn with the backend. Sends again while the reply has page tools to run or approvals to answer, as
 * `useChat` does, and returns the assistant messages (usually one).
 */
export async function runTransport(o: TransportRunOptions): Promise<UIMessage[]> {
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  // The same body fields as assistant-ui's transport, so its backends (and `frontendTools`) work unchanged.
  const body = {
    ...(o.system ? { system: o.system } : {}),
    ...(o.tools.length ? { tools: Object.fromEntries(o.tools.map((t) => [t.name, { description: t.description, parameters: t.inputSchema }])) } : {}),
  };
  const replies = [...(o.replies ?? [])];
  const unnamed = generateId(); // for a backend that doesn't name its messages
  const update = (m: UIMessage) => {
    const named = m.id ? m : { ...m, id: unnamed };
    // A backend that names each response starts another message; otherwise the last one grows.
    if (replies.length && replies.at(-1)!.id !== named.id) replies.push(named); else replies[Math.max(0, replies.length - 1)] = named;
    o.onReply(replies);
  };
  let again = replies.length > 0 && isOpen(replies.at(-1)!); // asked before the page closed: ask again
  let resume = o.resume && !again; // a reply that waits for the person has ended
  if (replies.length) o.onReply(replies);

  for (let step = 0; step < (o.maxSteps ?? 20) && !o.signal?.aborted; step++) {
    if (!again) {
      const from = replies.at(-1);
      const before = [...replies];
      try {
        const stream = resume ? await reconnect(o) : await o.transport.sendMessages({
          trigger: 'submit-message', chatId: o.chatId, messageId: from?.id, messages: [...o.messages, ...replies], abortSignal: o.signal, body,
        });
        if (!stream) throw new Error('The reply was interrupted.');
        resume = false;
        await receive(stream, from, o, update, () => replies.splice(0, replies.length, ...before));
      } catch (e) {
        if (o.signal?.aborted) break;
        const last = replies.pop();
        const kept = last && finishedSteps(last);
        o.onSave(kept ? [...replies, kept] : replies);
        throw e;
      }
      if (o.signal?.aborted) break;
      o.onSave(replies);
    }
    const reply = replies.at(-1);
    if (!reply) break;
    let answered = false;
    for (let i = 0; i < reply.parts.length && !o.signal?.aborted; i++) {
      const p = replies.at(-1)!.parts[i];
      if (!isOpenPart(p)) continue;
      const parts = [...replies.at(-1)!.parts];
      parts[i] = await answer(p, byName, o, again);
      update({ ...reply, parts });
      o.onSave(replies);
      answered = true;
    }
    again = false;
    if (!answered) break;
  }
  return replies.flatMap((m) => settled(m) ?? []);
}

/** Reads a reply into a message that goes on from `from`. If the connection drops, picks the stream up again where the backend supports it. */
async function receive(source: ReadableStream<UIMessageChunk>, from: UIMessage | undefined, o: TransportRunOptions, update: (m: UIMessage) => void, restart: () => void) {
  let into = assemble(from, update);
  let resumed = false;
  for (let drops = 0; ; drops++) {
    let lost: unknown;
    const reader = source.pipeThrough(new TransformStream<UIMessageChunk, UIMessageChunk>(), { signal: o.signal }).getReader();
    for (;;) {
      const next = await reader.read().catch((e) => { lost = e ?? new Error('closed'); });
      // An empty resumed stream isn't a reply: some servers answer any GET with a page.
      if (next?.done && resumed) lost = new Error('nothing to resume');
      if (!next || next.done) break;
      const c = next.value;
      // A resumed stream replays the reply from its start, unless the transport says it only continues.
      // https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams
      if (resumed && c.type === 'start' && o.transport.resumeStreamIsReplay !== false) { into.drop(); restart(); into = assemble(from, update); }
      resumed = false;
      if (c.type.startsWith('data-')) o.onData(c as any);
      into.push(c);
    }
    if (!lost || o.signal?.aborted) return into.end();
    const stream = drops < 5 && !(await into.failed()) ? await reconnect(o) : null;
    if (!stream) {
      await into.end();
      if (o.signal?.aborted) return;
      throw new Error('The connection was lost before the reply finished.', { cause: lost });
    }
    source = stream;
    resumed = true;
  }
}

/** The AI SDK's chunk reader, fed by hand so one message can span several connections. */
function assemble(from: UIMessage | undefined, update: (m: UIMessage) => void) {
  let input!: ReadableStreamDefaultController<UIMessageChunk>;
  let live = true;
  let failed = false;
  const stream = new ReadableStream<UIMessageChunk>({ start: (c) => { input = c; } });
  const done = (async () => {
    for await (const m of readUIMessageStream({ message: from, stream, terminateOnError: true })) if (live) update(m);
  })();
  done.catch(() => { failed = true; });
  return {
    push: (c: UIMessageChunk) => { if (!failed) input.enqueue(c); },
    /** Waits for what was pushed; throws what the backend reported. */
    end: () => { if (!failed) input.close(); return done; },
    drop: () => { live = false; },
    failed: async () => { await new Promise((r) => setTimeout(r)); return failed; },
  };
}

/** The stream of a reply that's still being made, if the backend keeps it. */
async function reconnect(o: TransportRunOptions): Promise<ReadableStream<UIMessageChunk> | null> {
  o.onStatus('Reconnecting');
  try {
    for (const wait of [0, 1000, 3000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (o.signal?.aborted) return null;
      try {
        return await o.transport.reconnectToStream({ chatId: o.chatId, abortSignal: o.signal });
      } catch (e) {
        if ((e as { statusCode?: number })?.statusCode) return null; // it answered: no such route, or no such stream
      }
    }
    return null;
  } finally { o.onStatus(); }
}

/** Waiting for the page: an approval to give, or a page tool to run (no result, and the reply is over). */
const isOpenPart = (p: UIMessage['parts'][number]): p is ToolPart =>
  isToolUIPart(p) && ((p.state === 'approval-requested' && !p.approval.isAutomatic) || (p.state === 'input-available' && !p.providerExecuted));
export const isOpen = (m: UIMessage) => m.parts.some(isOpenPart);
const hasResult = (p: ToolPart) => p.state === 'output-available' || p.state === 'output-error' || p.state === 'output-denied';

/** Runs a page tool the backend called, or asks about one of the backend's own. */
async function answer(p: ToolPart, byName: Map<string, HostTool>, o: TransportRunOptions, again: boolean): Promise<ToolPart> {
  const id = p.toolCallId;
  if (p.state === 'approval-requested') {
    // Always asked, whatever `toolApproval` says: the backend wants a person's answer.
    const approved = await o.confirm(p.title ?? getToolName(p), p.input, p.approval.requestReason);
    return { ...p, state: 'approval-responded', approval: { ...p.approval, approved } } as ToolPart;
  }
  const tool = byName.get(getToolName(p));
  const args = (p.input ?? {}) as Record<string, unknown>;
  let r: CallToolResult;
  if (!tool) r = errorResult(`This page has no tool ${getToolName(p)}`);
  else {
    o.onEvent({ type: 'tool-call', id, tool, args });
    if (!(await o.approve(tool, args, again))) r = errorResult('The user declined this tool call.');
    else {
      r = await tool.run(args, {
        signal: o.signal,
        onProgress: (x) => o.onEvent({ type: 'tool-progress', id, ...x }),
        onTask: (task) => o.onEvent({ type: 'tool-task', id, task }),
        onBackground: (done, taskId) => o.onEvent({ type: 'tool-background', id, taskId, done }),
      }).catch((e) => errorResult(e instanceof Error ? e.message : String(e)));
    }
  }
  o.onEvent({ type: 'tool-result', id, result: r });
  if (r.isError) return { ...p, state: 'output-error', errorText: resultText(r) || 'Tool error' } as ToolPart;
  // Images only go to a backend that can hand them to the model (`pageTools`); any other would send base64 as text.
  return { ...p, state: 'output-available', output: takesMcpResults(p) ? r : resultText(r) } as ToolPart;
}
const takesMcpResults = (p: ToolPart) => (p.toolMetadata?.chatshow as any)?.results === 'mcp';

/** The steps whose tool calls all have results: what a failed turn can go on from without running those tools again. */
function finishedSteps(m: UIMessage): UIMessage | undefined {
  const starts = [...m.parts.keys()].filter((i) => m.parts[i].type === 'step-start');
  let end = 0;
  for (const [k, start] of starts.entries()) {
    const next = starts[k + 1] ?? m.parts.length;
    const calls = m.parts.slice(start, next).filter(isToolUIPart);
    if (!calls.length || !calls.every(hasResult)) break;
    end = next;
  }
  return end ? { ...m, parts: m.parts.slice(0, end) } : undefined;
}

/** A finished reply: tool calls left open (by Stop) go, since a model rejects a call without its result. */
export function settled(m: UIMessage): UIMessage | undefined {
  const parts = m.parts.flatMap((p): UIMessage['parts'] => {
    if (isToolUIPart(p)) return hasResult(p) ? [p] : p.state === 'approval-responded' && !p.approval.approved ? [{ ...p, state: 'output-denied' } as ToolPart] : [];
    return [(p.type === 'text' || p.type === 'reasoning') && p.state === 'streaming' ? { ...p, state: 'done' as const } : p];
  });
  return parts.some((p) => p.type !== 'step-start') ? { ...m, parts } : undefined;
}

/** A tool that runs on the backend, for its card. */
function backendTool(p: ToolPart): HostTool {
  // https://ai-sdk.dev/docs/ai-sdk-core/mcp-apps: the AI SDK's MCP client marks tools that have an app.
  const app = p.toolMetadata?.app as any;
  const name = p.title ?? (typeof p.toolMetadata?.title === 'string' ? p.toolMetadata.title : getToolName(p));
  return {
    name, description: 'Run by the backend', inputSchema: {}, run: async () => errorResult('Runs on the backend'),
    ...(typeof app?.resourceUri === 'string' && app.resourceUri.startsWith('ui://') ? { app: { resourceUri: app.resourceUri } } : {}),
  };
}

/** A backend tool's output as a result to show. Backends using MCP tools send MCP results as they are. */
function toResult(output: any): CallToolResult {
  if (Array.isArray(output?.content) && output.content.every((c: any) => typeof c?.type === 'string')) return output;
  return { content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output, null, 2) ?? '' }] };
}

function partResult(p: ToolPart): CallToolResult | undefined {
  if (p.state === 'output-available') return p.preliminary ? undefined : toResult(p.output);
  if (p.state === 'output-error') return errorResult(p.errorText);
  if (p.state === 'output-denied' || (p.state === 'approval-responded' && !p.approval.approved)) return errorResult('The user declined this tool call.');
}

// ── UIMessage ⇄ the host's history ───────────────────────────────────────────

/** A `UIMessage` as the host's `ModelMessage`s. */
export function toModelMessages(m: UIMessage): Promise<ModelMessage[]> {
  const mcp = m.parts.filter(isToolUIPart).filter(takesMcpResults).map((p) => [getToolName(p), { toModelOutput: ({ output }: any) => toModelOutput(toResult(output)) }]);
  return convertToModelMessages([m], { ignoreIncompleteToolCalls: true, tools: Object.fromEntries(mcp) as ToolSet });
}

const dataUrl = (p: any): string => {
  const raw = p.image ?? p.data;
  const v = raw?.type === 'url' ? String(raw.url) : raw?.type === 'data' ? raw.data : raw;
  return v instanceof URL || /^(data|https?):/.test(String(v)) ? String(v) : `data:${p.mediaType ?? 'application/octet-stream'};base64,${v}`;
};

/** The host's history as `UIMessage`s, with where each starts. An assistant's tool rounds become one message, as the AI SDK has it. */
export function toUiMessages(messages: ModelMessage[], from = 0): UiThread['entries'] {
  const out: UiThread['entries'] = [];
  const add = (at: number, role: UIMessage['role'], parts: any[]) => void out.push({ at, message: { id: generateId(), role, parts } });
  messages.slice(from).forEach((m, i) => {
    const at = from + i;
    const content: any[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (m.role === 'user' || m.role === 'system') {
      return add(at, m.role, content.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'file', mediaType: p.mediaType ?? 'application/octet-stream', url: dataUrl(p), ...(p.filename ? { filename: p.filename } : {}) })));
    }
    if (out.at(-1)?.message.role !== 'assistant') add(at, 'assistant', []);
    const parts = out.at(-1)!.message.parts as any[];
    if (m.role === 'assistant') parts.push({ type: 'step-start' });
    for (const p of content) {
      if (p.type === 'text' || p.type === 'reasoning') parts.push({ type: p.type, text: p.text, state: 'done', ...(p.providerOptions ? { providerMetadata: p.providerOptions } : {}) });
      else if (p.type === 'tool-call') parts.push({ type: 'dynamic-tool', toolName: p.toolName, toolCallId: p.toolCallId, state: 'input-available', input: p.input });
      else if (p.type === 'tool-result') {
        const call = parts.find((x) => x.toolCallId === p.toolCallId);
        const { type, value } = p.output;
        if (call) Object.assign(call, type.startsWith('error') ? { state: 'output-error', errorText: typeof value === 'string' ? value : JSON.stringify(value) }
          : { state: 'output-available', output: type === 'content' ? value.map((v: any) => v.text ?? `[${v.mediaType ?? v.type}]`).join('\n') : value });
      }
    }
  });
  return out;
}

/** What an assistant message shows, in order. `key` stays the same for a part while the message grows. */
export function shownParts(m: UIMessage, tools: HostTool[] = []): { key: string; item: Item }[] {
  const out: { key: string; item: Item }[] = [];
  let text: Extract<Item, { kind: 'assistant' }> | undefined;
  const bubble = () => {
    if (!text) out.push({ key: `text${out.length}`, item: text = { kind: 'assistant', text: '', reasoning: '' } });
    return text;
  };
  m.parts.forEach((p, i) => {
    if (p.type === 'text' || p.type === 'reasoning') { if (p.text) bubble()[p.type] += p.text; }
    else if (p.type === 'file') { const b = bubble(); b.files = [...(b.files ?? []), fileOf(p)]; }
    else if (p.type === 'source-url') out.push({ key: `source${i}`, item: { kind: 'notice', text: `Source: ${p.title ? `${p.title} · ` : ''}${p.url}` } });
    else if (p.type === 'source-document') out.push({ key: `source${i}`, item: { kind: 'notice', text: `Source: ${p.title}` } });
    else if (isToolUIPart(p)) {
      if (p.state === 'input-streaming') return;
      text = undefined;
      const tool = tools.find((t) => t.name === getToolName(p)) ?? backendTool(p);
      out.push({ key: p.toolCallId, item: { kind: 'tool', id: p.toolCallId, tool, args: (p.input ?? {}) as Record<string, unknown>, result: partResult(p) } });
    } else if (p.type.startsWith('data-')) {
      text = undefined;
      const d = p as { type: string; id?: string; data: unknown };
      out.push({ key: `data${i}`, item: { kind: 'data', type: d.type, id: d.id, data: d.data } });
    }
  });
  return out;
}

function fileOf(p: { mediaType: string; filename?: string; url: string }): Attachment {
  const base64 = /^data:[^,]*;base64,(.*)$/s.exec(p.url)?.[1];
  return { name: p.filename ?? p.mediaType, mediaType: p.mediaType, ...(base64 ? { data: base64 } : { url: p.url }) };
}
/** The files of a message. */
export const shownFiles = (m: UIMessage): Attachment[] => m.parts.flatMap((p) => (p.type === 'file' ? [fileOf(p)] : []));
