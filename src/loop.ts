import { jsonSchema, streamText, type LanguageModel, type LanguageModelUsage, type ModelMessage, type ToolResultPart } from 'ai';
import type { CallToolResult, Tool } from '@modelcontextprotocol/client';
import type { CallOptions, McpConnection } from './mcp.js';
import { bindFiles, fileParams, modelSchema, type FileBinder } from './files.js';

/** Anything the model can call: an MCP tool, a skill loader, a sub-agent. */
export interface HostTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, opts: CallOptions): Promise<CallToolResult>;
  /** Set for MCP tools: used to render MCP App UIs. */
  server?: McpConnection;
  mcpTool?: Tool;
}

export type LoopEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool-call'; id: string; tool: HostTool; args: Record<string, unknown> }
  | { type: 'tool-progress'; id: string; progress: number; total?: number; message?: string }
  | { type: 'tool-task'; id: string; task: import('./tasks.js').TaskView }
  | { type: 'tool-background'; id: string; taskId: string; done: Promise<CallToolResult> }
  | { type: 'tool-result'; id: string; result: CallToolResult }
  | { type: 'step'; usage: LanguageModelUsage };

export interface RunOptions {
  model: LanguageModel;
  system?: string;
  messages: ModelMessage[];
  tools: HostTool[];
  maxSteps?: number;
  signal?: AbortSignal;
  onEvent?: (e: LoopEvent) => void;
  /** Called before each tool call; return false to deny. */
  approve?: (tool: HostTool, args: Record<string, unknown>) => Promise<boolean>;
}

/** Tool names must match `^[a-zA-Z0-9_-]{1,64}$` for most providers. */
export const toolName = (...parts: string[]) => parts.join('__').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

/**
 * The agent loop. The AI SDK only streams the model's turn (tools have no `execute`), so this
 * loop owns tool dispatch: MCP calls, tasks, elicitation pauses and App results all happen here.
 * Returns the messages added to the conversation.
 */
export async function runAgent(o: RunOptions): Promise<ModelMessage[]> {
  const added: ModelMessage[] = [];
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const tools = Object.fromEntries(o.tools.map((t) => [t.name, { description: t.description, inputSchema: jsonSchema(t.inputSchema as any) }]));

  for (let step = 0; step < (o.maxSteps ?? 20); step++) {
    const result = streamText({
      model: o.model, system: o.system, messages: [...o.messages, ...added],
      tools: o.tools.length ? tools : undefined, abortSignal: o.signal,
    });
    const calls: { toolCallId: string; toolName: string; input: unknown }[] = [];
    for await (const part of result.stream) {
      if (part.type === 'text-delta') o.onEvent?.({ type: 'text', text: part.text });
      else if (part.type === 'reasoning-delta') o.onEvent?.({ type: 'reasoning', text: part.text });
      else if (part.type === 'tool-call') calls.push(part);
      else if (part.type === 'error') throw part.error;
    }
    added.push(...await result.responseMessages);
    o.onEvent?.({ type: 'step', usage: await result.usage });
    if (!calls.length || o.signal?.aborted) break;

    // ponytail: tool calls run one at a time so elicitation/approval dialogs never stack; parallelise if it matters.
    const results: ToolResultPart[] = [];
    for (const c of calls) {
      const tool = byName.get(c.toolName);
      const args = (c.input ?? {}) as Record<string, unknown>;
      const id = c.toolCallId;
      let r: CallToolResult;
      if (!tool) r = errorResult(`Unknown tool ${c.toolName}`);
      else {
        o.onEvent?.({ type: 'tool-call', id, tool, args });
        if (o.approve && !(await o.approve(tool, args))) r = errorResult('The user declined this tool call.');
        else {
          r = await tool.run(args, {
            signal: o.signal,
            onProgress: (p) => o.onEvent?.({ type: 'tool-progress', id, ...p }),
            onTask: (task) => o.onEvent?.({ type: 'tool-task', id, task }),
            // Without a listener (e.g. sub-agents) tasks block, since the caller needs the result.
            onBackground: o.onEvent && ((done, taskId) => o.onEvent!({ type: 'tool-background', id, taskId, done })),
          }).catch((e) => errorResult(e instanceof Error ? e.message : String(e)));
        }
      }
      o.onEvent?.({ type: 'tool-result', id, result: r });
      results.push({ type: 'tool-result', toolCallId: id, toolName: c.toolName, output: toModelOutput(r) });
    }
    added.push({ role: 'tool', content: results });
    if (o.signal?.aborted) break; // stopped during a tool call: don't ask the model again
  }
  return added;
}

export const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** MCP tool result → AI SDK tool output (text, images, embedded text resources, structured content). */
export function toModelOutput(r: CallToolResult): ToolResultPart['output'] {
  const value: any[] = [];
  for (const c of r.content ?? []) {
    if (c.type === 'text') value.push({ type: 'text', text: c.text });
    else if (c.type === 'image' || c.type === 'audio') value.push({ type: 'file', data: { type: 'data', data: c.data }, mediaType: c.mimeType });
    else if (c.type === 'resource') value.push({ type: 'text', text: 'text' in c.resource ? String(c.resource.text) : `[binary resource ${c.resource.uri}]` });
    else if (c.type === 'resource_link') value.push({ type: 'text', text: `[resource ${c.uri}${c.name ? ` "${c.name}"` : ''}]` });
  }
  if (r.structuredContent !== undefined && !value.length) value.push({ type: 'text', text: JSON.stringify(r.structuredContent) });
  if (r.isError) return { type: 'error-text', value: value.map((v) => v.text ?? '').join('\n') || 'Tool error' };
  return { type: 'content', value };
}

/** MCP tools of a connection as host tools. Tools marked app-only (`_meta.ui.visibility: ['app']`) are hidden from the model. */
export function mcpHostTools(conn: McpConnection, files?: FileBinder): HostTool[] {
  return conn.tools
    .filter((t) => { const v = (t._meta as any)?.ui?.visibility; return !Array.isArray(v) || v.includes('model'); })
    .map((t) => {
      const fp = fileParams(t.inputSchema);
      const tool = {
        name: toolName(conn.name, t.name),
        description: [t.title, t.description].filter(Boolean).join(': ') || t.name,
        inputSchema: t.inputSchema as Record<string, unknown>,
        server: conn, mcpTool: t,
        run: (args: Record<string, unknown>, opts: CallOptions) => conn.callTool(t.name, args, opts),
      };
      if (!fp.length || !files) return tool;
      // File arguments: the model names an attachment; the person approves; the bytes never reach the model.
      return {
        ...tool, inputSchema: modelSchema(t.inputSchema, fp),
        run: async (args: Record<string, unknown>, opts: CallOptions): Promise<CallToolResult> => {
          let bound;
          try { bound = await bindFiles(args, fp, files.attachments(), conn.maxInlineBytes); }
          catch (e) { return { content: [{ type: 'text', text: (e as Error).message }], isError: true }; }
          const names = fp.flatMap((p) => [args[p.name]].flat()).filter((n) => n !== undefined).map(String);
          const sending = files.attachments().filter((a) => names.includes(a.name));
          if (sending.length && !(await files.approve(conn.name, t.title ?? t.name, sending))) {
            return { content: [{ type: 'text', text: 'The user declined to send the file.' }], isError: true };
          }
          return conn.callToolWithFiles(t.name, bound.args, bound.bytes, opts);
        },
      };
    });
}

