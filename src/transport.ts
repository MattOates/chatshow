// The app's own backend runs the loop, over the AI SDK's chat protocol (what `useChat` speaks): a
// `ChatTransport` sends the conversation as `UIMessage`s and streams the reply back. The host shows the
// backend's tool calls, answers its approval requests, and runs the page's MCP tools when it calls them.
// https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol
import { convertToModelMessages, generateId, getToolName, isToolUIPart, readUIMessageStream, type ChatTransport, type ModelMessage, type UIMessage, type UIMessageChunk } from 'ai';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { errorResult, toModelOutput, type HostTool, type LoopEvent } from './loop.js';
import { resultText, type Attachment } from './messages.js';

/** The conversation as `UIMessage`s. `at` is where each starts in the host's `messages`; `covered` is how many of those are in here. */
export interface UiThread {
  id: string;
  entries: { at: number; message: UIMessage }[];
  covered: number;
}

export interface TransportRunOptions {
  transport: ChatTransport<UIMessage>;
  chatId: string;
  messages: UIMessage[];
  /** The page's tools (MCP, skills, sub-agents). Sent in the request body as `tools`, only when there are any. */
  tools: HostTool[];
  /** The page's instructions (agent, servers, app context, skills). Sent in the request body as `system`, only when there are any. */
  system?: string;
  maxSteps?: number;
  signal?: AbortSignal;
  onEvent: (e: LoopEvent) => void;
  /** The host's usual approval, for the page's tools. */
  approve: (tool: HostTool, args: Record<string, unknown>) => Promise<boolean>;
  /** The backend requires an answer before it runs one of its own tools. */
  confirm: (tool: string, args: unknown, reason?: string) => Promise<boolean>;
  /** Custom `data-*` parts. */
  onData: (part: { type: string; id?: string; data: unknown }) => void;
  onNotice: (text: string) => void;
}

type ToolPart = Extract<UIMessage['parts'][number], { toolCallId: string }>;

/**
 * One turn with the backend. Sends again while the reply has page tools to run or approvals to answer, as
 * `useChat` does, and returns the assistant message (undefined if nothing came back).
 */
export async function runTransport(o: TransportRunOptions): Promise<UIMessage | undefined> {
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  // The same body fields as assistant-ui's transport, so its backends (and `frontendTools`) work unchanged.
  const body = {
    ...(o.system ? { system: o.system } : {}),
    ...(o.tools.length ? { tools: Object.fromEntries(o.tools.map((t) => [t.name, { description: t.description, parameters: t.inputSchema }])) } : {}),
  };
  let reply: UIMessage | undefined;
  for (let step = 0; step < (o.maxSteps ?? 20) && !o.signal?.aborted; step++) {
    try {
      const stream = await o.transport.sendMessages({
        trigger: 'submit-message', chatId: o.chatId, messageId: reply?.id, messages: reply ? [...o.messages, reply] : o.messages, abortSignal: o.signal, body,
      });
      const shown = stream.pipeThrough(new TransformStream({ transform(c, out) { show(c, byName, o); out.enqueue(c); } }), { signal: o.signal });
      for await (const m of readUIMessageStream({ message: reply, stream: shown, terminateOnError: true })) reply = m;
    } catch (e) {
      if (!o.signal?.aborted) throw e;
    }
    if (!reply) break;
    if (!reply.id) reply = { ...reply, id: generateId() }; // the backend didn't name it
    if (o.signal?.aborted) break;

    let answered = false;
    const parts: UIMessage['parts'] = [];
    for (const p of reply.parts) {
      const next = isToolUIPart(p) && !o.signal?.aborted ? await answer(p, byName, o) : p;
      answered ||= next !== p;
      parts.push(next);
    }
    reply = { ...reply, parts };
    if (!answered) break;
  }
  return reply && settled(reply);
}

/** Runs a page tool the backend called, or asks about one of the backend's own; other parts come back as they are. */
async function answer(p: ToolPart, byName: Map<string, HostTool>, o: TransportRunOptions): Promise<ToolPart> {
  const id = p.toolCallId;
  if (p.state === 'approval-requested' && !p.approval.isAutomatic) {
    // Always asked, whatever `toolApproval` says: the backend wants a person's answer.
    const approved = await o.confirm(p.title ?? getToolName(p), p.input, p.approval.requestReason);
    if (!approved) o.onEvent({ type: 'tool-result', id, result: errorResult('The user declined this tool call.') });
    return { ...p, state: 'approval-responded', approval: { ...p.approval, approved } } as ToolPart;
  }
  if (p.state !== 'input-available' || p.providerExecuted) return p;
  // No result and the reply is over: the backend left this call to the page.
  const tool = byName.get(getToolName(p));
  const args = (p.input ?? {}) as Record<string, unknown>;
  let r: CallToolResult;
  if (!tool) r = errorResult(`This page has no tool ${getToolName(p)}`);
  else if (!(await o.approve(tool, args))) r = errorResult('The user declined this tool call.');
  else r = await tool.run(args, { signal: o.signal, onProgress: (x) => o.onEvent({ type: 'tool-progress', id, ...x }), onTask: (task) => o.onEvent({ type: 'tool-task', id, task }) })
    .catch((e) => errorResult(e instanceof Error ? e.message : String(e)));
  o.onEvent({ type: 'tool-result', id, result: r });
  const out = toModelOutput(r);
  // ponytail: results go back as text, since a backend without the tool's `toModelOutput` would hand the model images as JSON.
  return (out.type === 'error-text' ? { ...p, state: 'output-error', errorText: out.value } : { ...p, state: 'output-available', output: resultText(r) }) as ToolPart;
}

/** A finished reply: tool calls left open (by Stop) go, since a model rejects a call without its result. */
function settled(m: UIMessage): UIMessage | undefined {
  const parts = m.parts.filter((p) => !isToolUIPart(p) || p.state === 'output-available' || p.state === 'output-error' || p.state === 'output-denied' || (p.state === 'approval-responded' && !p.approval.approved))
    .map((p) => (isToolUIPart(p) && p.state === 'approval-responded' ? { ...p, state: 'output-denied' } as ToolPart : (p.type === 'text' || p.type === 'reasoning') && p.state === 'streaming' ? { ...p, state: 'done' as const } : p));
  return parts.some((p) => p.type !== 'step-start') ? { ...m, parts } : undefined;
}

/** A tool that runs on the backend, for its card. */
const backendTool = (name: string): HostTool => ({ name, description: 'Run by the backend', inputSchema: {}, run: async () => errorResult('Runs on the backend') });

/** A backend tool's output as a result to show. Backends using MCP tools send MCP results as they are. */
function toResult(output: any): CallToolResult {
  if (Array.isArray(output?.content) && output.content.every((c: any) => typeof c?.type === 'string')) return output;
  return { content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output, null, 2) ?? '' }] };
}

// ponytail: `reset-step` (a backend retrying a step) leaves the discarded text on screen; the saved message is right.
function show(c: UIMessageChunk, byName: Map<string, HostTool>, o: TransportRunOptions) {
  switch (c.type) {
    case 'text-delta': return o.onEvent({ type: 'text', text: c.delta });
    case 'reasoning-delta': return o.onEvent({ type: 'reasoning', text: c.delta });
    case 'tool-input-available': return o.onEvent({ type: 'tool-call', id: c.toolCallId, tool: byName.get(c.toolName) ?? backendTool(c.title ?? c.toolName), args: (c.input ?? {}) as Record<string, unknown> });
    case 'tool-input-error':
      o.onEvent({ type: 'tool-call', id: c.toolCallId, tool: byName.get(c.toolName) ?? backendTool(c.title ?? c.toolName), args: (c.input ?? {}) as Record<string, unknown> });
      return o.onEvent({ type: 'tool-result', id: c.toolCallId, result: errorResult(c.errorText) });
    case 'tool-output-available': return c.preliminary ? undefined : o.onEvent({ type: 'tool-result', id: c.toolCallId, result: toResult(c.output) });
    case 'tool-output-error': return o.onEvent({ type: 'tool-result', id: c.toolCallId, result: errorResult(c.errorText) });
    case 'tool-output-denied': return o.onEvent({ type: 'tool-result', id: c.toolCallId, result: errorResult('The user declined this tool call.') });
    case 'source-url': return o.onNotice(`Source: ${c.title ? `${c.title} · ` : ''}${c.url}`);
    case 'source-document': return o.onNotice(`Source: ${c.title}`);
    case 'file': return o.onNotice(`The backend sent a file (${c.mediaType}); showing files in replies isn't supported yet`);
    default: if (c.type.startsWith('data-')) o.onData(c as any);
  }
}

// ── UIMessage ⇄ the host's history ───────────────────────────────────────────

/** A `UIMessage` as the host's `ModelMessage`s. */
export const toModelMessages = (m: UIMessage): Promise<ModelMessage[]> => convertToModelMessages([m], { ignoreIncompleteToolCalls: true });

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

/** What a message from the backend's history shows in the conversation, in order. */
export function shownParts(m: UIMessage): ({ text: string; reasoning: string } | { id: string; tool: HostTool; args: Record<string, unknown>; result: CallToolResult })[] {
  const out: ReturnType<typeof shownParts> = [];
  for (const p of m.parts) {
    if (p.type === 'text' || p.type === 'reasoning') {
      let last = out.at(-1);
      if (!last || 'id' in last) out.push(last = { text: '', reasoning: '' });
      last[p.type] += p.text;
    } else if (isToolUIPart(p)) {
      const result = p.state === 'output-available' ? toResult(p.output) : errorResult(p.state === 'output-error' ? p.errorText : p.state === 'output-denied' || p.state === 'approval-responded' ? 'The user declined this tool call.' : 'Interrupted');
      out.push({ id: p.toolCallId, tool: backendTool(p.title ?? getToolName(p)), args: (p.input ?? {}) as Record<string, unknown>, result });
    }
  }
  return out;
}

/** The files of a message from the backend's history. Remote ones keep their name and type only. */
export const shownFiles = (m: UIMessage): Attachment[] => m.parts.flatMap((p) => {
  if (p.type !== 'file') return [];
  const base64 = /^data:[^,]*;base64,(.*)$/s.exec(p.url)?.[1];
  return [{ name: p.filename ?? p.mediaType, mediaType: p.mediaType, ...(base64 ? { data: base64 } : {}) }];
});
