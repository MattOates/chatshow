// AG-UI client (`chatshow/agui`): a remote agent runs the loop; the host shows its events and runs the
// MCP tools it offers as AG-UI frontend tools. Loaded only when an AG-UI agent is set, and needs the
// optional peer `@ag-ui/client`.
import type { AgentSubscriber, Message } from '@ag-ui/client';
import type { Interrupt } from '@ag-ui/core';
import type { ModelMessage } from 'ai';
import type { CallToolResult, FetchLike } from '@modelcontextprotocol/client';
import { errorResult, type HostTool, type LoopEvent } from './loop.js';

export type { Interrupt };
/** An answer to one interrupt (`buildResumeArray`'s input). */
export type ResumeResponse = { status: 'resolved'; payload?: unknown } | { status: 'cancelled' };

export interface AguiAgent {
  url: string;
  headers?: Record<string, string>;
}

/** What the host keeps between turns: the thread, the agent's state, and interrupts still waiting for an answer. */
export interface AguiThread {
  threadId: string;
  state: unknown;
  interrupts: Interrupt[];
}

export interface AguiRunOptions {
  agent: AguiAgent;
  thread: AguiThread;
  messages: ModelMessage[];
  /** Frontend tools: the host's MCP, skill and sub-agent tools. */
  tools: HostTool[];
  /** Sent as AG-UI context (instructions, app context, the skills index). */
  context: { label: string; text: string }[];
  maxSteps?: number;
  signal?: AbortSignal;
  fetch?: FetchLike;
  onEvent: (e: LoopEvent) => void;
  approve: (tool: HostTool, args: Record<string, unknown>) => Promise<boolean>;
  /** Ask the person; return undefined when they dismiss it (sent as `cancelled`). */
  answer: (i: Interrupt, toolCall?: { name: string; args: Record<string, unknown> }) => Promise<ResumeResponse>;
  /** Anything else the agent reports: state, status lines, notices, custom and raw events. */
  onState: (state: unknown) => void;
  onStatus: (text?: string) => void;
  onNotice: (text: string) => void;
  onLog: (data: unknown) => void;
}

/**
 * One turn with a remote AG-UI agent. Runs again while the agent calls frontend tools or waits on
 * interrupts, and returns the conversation (as AI SDK messages) and the thread to keep.
 */
export async function runAgui(o: AguiRunOptions): Promise<{ messages: ModelMessage[]; thread: AguiThread }> {
  const { HttpAgent } = await client();
  const agent = new HttpAgent({
    url: o.agent.url, headers: o.agent.headers, threadId: o.thread.threadId,
    initialMessages: toAgui(o.messages), initialState: o.thread.state as any,
    ...(o.fetch ? { fetch: o.fetch as any } : {}),
  });
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const remote = (name: string): HostTool => ({ name, description: 'Run by the agent', inputSchema: {}, run: async () => errorResult('Runs on the agent') });
  const tools = o.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema }));
  const context = o.context.map((c) => ({ description: c.label, value: c.text }));
  const onAbort = () => agent.abortRun();
  o.signal?.addEventListener('abort', onAbort);

  let interrupts = o.thread.interrupts;
  let pending: string[] = [];
  let failed: string | undefined;
  const subscriber: AgentSubscriber = {
    onTextMessageContentEvent: ({ event }) => o.onEvent({ type: 'text', text: event.delta }),
    onReasoningMessageContentEvent: ({ event }) => o.onEvent({ type: 'reasoning', text: event.delta }),
    onToolCallEndEvent: ({ event, toolCallName, toolCallArgs }) =>
      o.onEvent({ type: 'tool-call', id: event.toolCallId, tool: byName.get(toolCallName) ?? remote(toolCallName), args: toolCallArgs ?? {} }),
    onToolCallResultEvent: ({ event }) =>
      o.onEvent({ type: 'tool-result', id: event.toolCallId, result: { content: [{ type: 'text', text: String(event.content) }] } }),
    onStateChanged: ({ state }) => o.onState(state),
    onStepStartedEvent: ({ event }) => o.onStatus(event.stepName),
    onStepFinishedEvent: () => o.onStatus(),
    onActivitySnapshotEvent: ({ event }) => o.onStatus(`${event.activityType}: ${JSON.stringify(event.content)}`),
    onSubagentStartedEvent: ({ event }) => o.onNotice(`Subagent ${subagent(event)} started`),
    onSubagentFinishedEvent: ({ event }) => o.onNotice(`Subagent ${subagent(event)} finished`),
    onSubagentErrorEvent: ({ event }) => o.onNotice(`Subagent ${subagent(event)} failed${(event as any).message ? `: ${(event as any).message}` : ''}`),
    onCustomEvent: ({ event }) => o.onLog({ custom: event.name, value: event.value }),
    onRawEvent: ({ event }) => o.onLog({ raw: event.event }),
    onRunErrorEvent: ({ event }) => { failed = event.message; },
    onRunFinishedEvent: (p) => {
      interrupts = p.outcome === 'interrupt' ? p.interrupts : [];
      pending = p.outcome === 'success' ? p.pendingToolCallIds : [];
      if (p.outcome === 'cancelled') o.onNotice('The agent cancelled the run');
    },
  };

  try {
    let resume: Awaited<ReturnType<typeof answerAll>> | undefined;
    // An interrupt left open by an earlier turn (or a reload) is answered before anything new runs.
    if (interrupts.length) resume = await answerAll(interrupts, agent.messages, o);
    for (let step = 0; step < (o.maxSteps ?? 20) && !o.signal?.aborted; step++) {
      interrupts = []; pending = []; failed = undefined;
      await agent.runAgent({ tools, context, ...(resume ? { resume } : {}) }, subscriber);
      o.onStatus();
      if (failed !== undefined) throw new Error(`Agent error: ${failed}`);
      if (o.signal?.aborted) break;
      if (interrupts.length) { resume = await answerAll(interrupts, agent.messages, o); continue; }
      resume = undefined;
      // Frontend tools: calls the agent left for the host. Results go back as tool messages, then it runs again.
      const calls = agent.messages.flatMap((m) => (m.role === 'assistant' ? m.toolCalls ?? [] : [])).filter((c) => pending.includes(c.id));
      if (!calls.length) break;
      for (const c of calls) {
        const tool = byName.get(c.function.name);
        const args = parseArgs(c.function.arguments);
        let r: CallToolResult;
        if (o.signal?.aborted) r = errorResult('Stopped');
        else if (!tool) r = errorResult(`Unknown tool ${c.function.name}`);
        else if (!(await o.approve(tool, args))) r = errorResult('The user declined this tool call.');
        else if (o.signal?.aborted) r = errorResult('Stopped');
        else r = await tool.run(args, { signal: o.signal, onProgress: (p) => o.onEvent({ type: 'tool-progress', id: c.id, ...p }), onTask: (task) => o.onEvent({ type: 'tool-task', id: c.id, task }) })
          .catch((e) => errorResult(e instanceof Error ? e.message : String(e)));
        o.onEvent({ type: 'tool-result', id: c.id, result: r });
        agent.messages.push({ id: crypto.randomUUID(), role: 'tool', toolCallId: c.id, content: resultText(r), ...(r.isError ? { error: resultText(r) } : {}) } as Message);
      }
    }
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
  }
  return { messages: fromAgui(agent.messages), thread: { threadId: agent.threadId, state: agent.state, interrupts: o.signal?.aborted ? interrupts : [] } };
}

/** Loaded on use, never imported statically: an app's bundler must build without the optional peer installed. */
async function client() {
  try { return await import('@ag-ui/client'); } catch { throw new Error('AG-UI needs @ag-ui/client: npm i @ag-ui/client'); }
}

/** Each open interrupt as a question, one at a time; expired ones (or ones that expire while asked) are cancelled. */
async function answerAll(interrupts: Interrupt[], messages: Message[], o: AguiRunOptions) {
  const { buildResumeArray, isInterruptExpired } = await client();
  const responses: Record<string, ResumeResponse> = {};
  for (const i of interrupts) {
    if (isInterruptExpired(i)) { o.onNotice(`“${i.message ?? i.reason}” expired before it was answered`); responses[i.id] = { status: 'cancelled' }; continue; }
    const call = i.toolCallId ? messages.flatMap((m) => (m.role === 'assistant' ? m.toolCalls ?? [] : [])).find((c) => c.id === i.toolCallId) : undefined;
    responses[i.id] = await o.answer(i, call && { name: call.function.name, args: parseArgs(call.function.arguments) });
  }
  return buildResumeArray(interrupts, responses);
}

const subagent = (e: any) => e.name ?? e.agentName ?? e.subagentRunId ?? '';
const parseArgs = (s: string): Record<string, unknown> => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const resultText = (r: CallToolResult) =>
  (r.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n') || (r.structuredContent !== undefined ? JSON.stringify(r.structuredContent) : '');

// ── AI SDK ModelMessage ⇄ AG-UI Message ──────────────────────────────────────

const text = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: any) => (p.type === 'text' ? p.text : '')).join('') : '';

/** The host's history as AG-UI messages. Attachments go as AG-UI input parts (images and files as base64). */
export function toAgui(messages: ModelMessage[]): Message[] {
  const out: Message[] = [];
  messages.forEach((m, n) => {
    const id = `m${n}`;
    if (m.role === 'system') out.push({ id, role: 'system', content: m.content });
    else if (m.role === 'user') {
      if (typeof m.content === 'string' || m.content.every((p) => p.type === 'text')) return void out.push({ id, role: 'user', content: text(m.content) });
      const parts = m.content.map((p: any) => p.type === 'text' ? { type: 'text', text: p.text }
        : { type: p.type === 'image' ? 'image' : 'document', source: { type: 'data', value: String(p.image ?? p.data), mimeType: p.mediaType ?? 'application/octet-stream' } });
      out.push({ id, role: 'user', content: parts as any });
    } else if (m.role === 'assistant') {
      const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
      const calls = parts.filter((p: any) => p.type === 'tool-call').map((p: any) => ({ id: p.toolCallId, type: 'function' as const, function: { name: p.toolName, arguments: JSON.stringify(p.input ?? {}) } }));
      out.push({ id, role: 'assistant', content: text(parts) || undefined, ...(calls.length ? { toolCalls: calls } : {}) } as Message);
    } else if (m.role === 'tool') {
      for (const p of m.content as any[]) {
        if (p.type !== 'tool-result') continue;
        const v = p.output;
        const content = v.type === 'content' ? v.value.map((x: any) => x.text ?? '').join('\n') : typeof v.value === 'string' ? v.value : JSON.stringify(v.value);
        out.push({ id: `${id}-${p.toolCallId}`, role: 'tool', toolCallId: p.toolCallId, content, ...(v.type === 'error-text' ? { error: content } : {}) } as Message);
      }
    }
  });
  return out;
}

/** AG-UI messages back to the host's history (reasoning and activity messages aren't kept). */
export function fromAgui(messages: Message[]): ModelMessage[] {
  const names = new Map<string, string>();
  const out: ModelMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') out.push({ role: 'system', content: text(m.content) });
    else if (m.role === 'user') {
      if (typeof m.content === 'string') { out.push({ role: 'user', content: m.content }); continue; }
      out.push({ role: 'user', content: (m.content as any[]).map((p) => p.type === 'text' ? { type: 'text', text: p.text }
        : p.type === 'image' ? { type: 'image', image: p.source?.value ?? p.url ?? '', mediaType: p.source?.mimeType ?? p.mimeType }
        : { type: 'file', data: p.source?.value ?? p.url ?? '', mediaType: p.source?.mimeType ?? p.mimeType ?? 'application/octet-stream' }) as any });
    } else if (m.role === 'assistant') {
      const parts: any[] = m.content ? [{ type: 'text', text: m.content }] : [];
      for (const c of m.toolCalls ?? []) { names.set(c.id, c.function.name); parts.push({ type: 'tool-call', toolCallId: c.id, toolName: c.function.name, input: parseArgs(c.function.arguments) }); }
      if (parts.length) out.push({ role: 'assistant', content: parts });
    } else if (m.role === 'tool') {
      const output = m.error ? { type: 'error-text', value: m.error } : { type: 'text', value: String(m.content) };
      out.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: m.toolCallId, toolName: names.get(m.toolCallId) ?? 'tool', output } as any] });
    }
  }
  return out;
}
