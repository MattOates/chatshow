import { serverKey } from './servers.js';
import { read, write } from './storage.js';
import type { CallToolResult, ElicitRequestParams } from '@modelcontextprotocol/client';
import type { McpConnection } from './mcp.js';

export const TASKS_EXTENSION_ID = 'io.modelcontextprotocol/tasks';
const STORE = 'chatshow:tasks';

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

/** What the UI shows for a running task. */
export interface TaskView {
  server: string;
  tool: string;
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  cancel(): void;
}

interface WireTask {
  taskId: string; status: TaskStatus; statusMessage?: string; pollIntervalMs?: number;
  inputRequests?: Record<string, { method: string; params?: any }>;
  result?: CallToolResult; error?: { code: number; message: string };
}

interface Stored { server: string; tool: string; taskId: string }
const otherTasks = (server: string, id: string) => load().filter((t) => t.server !== server || t.taskId !== id);
const load = (): Stored[] => read(STORE, []);
const save = (s: Stored[]) => write(STORE, s);

/** Tasks left running when the page was closed, for this server. */
export const pendingTasks = (server: string) => load().filter((t) => t.server === server);

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

/**
 * Drives a Tasks-extension task (SEP-2663) to a terminal state: polls `tasks/get` at the server's
 * `pollIntervalMs`, answers `input_required` through the host's elicitation hook with
 * `tasks/update`, and sends `tasks/cancel` when aborted. The task id is persisted so a reload can resume.
 */
export async function runTask(
  conn: McpConnection, first: WireTask,
  opts: { tool: string; onUpdate?: (t: TaskView) => void; signal?: AbortSignal },
): Promise<CallToolResult> {
  const { taskId } = first;
  const local = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, local.signal]) : local.signal;
  const server = serverKey(conn.config);
  save([...otherTasks(server, taskId), { server, tool: opts.tool, taskId }]);
  const hooks = conn.hooks;
  let t = first;
  try {
    for (;;) {
      opts.onUpdate?.({ server: conn.name, tool: opts.tool, taskId, status: t.status, statusMessage: t.statusMessage, cancel: () => local.abort() });
      if (t.status === 'completed') return t.result ?? { content: [] };
      if (t.status === 'failed') return err(`Task failed: ${t.error?.message ?? 'unknown error'}`);
      if (t.status === 'cancelled') return err('Task was cancelled');
      if (signal.aborted) {
        await conn.request('tasks/cancel', { taskId }).catch(() => {});
        return err('Task was cancelled');
      }
      if (t.status === 'input_required' && t.inputRequests) {
        const inputResponses: Record<string, unknown> = {};
        for (const [key, req] of Object.entries(t.inputRequests)) {
          if (req.method === 'elicitation/create') inputResponses[key] = await hooks.elicit(conn.name, req.params as ElicitRequestParams);
          else if (req.method === 'roots/list') inputResponses[key] = { roots: [] };
        }
        await conn.request('tasks/update', { taskId, inputResponses });
      } else {
        await sleep(t.pollIntervalMs ?? 1000, signal);
      }
      if (!signal.aborted) t = await conn.request('tasks/get', { taskId });
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  } finally {
    if (signal.aborted || ['completed', 'failed', 'cancelled'].includes(t.status)) save(otherTasks(server, taskId));
  }
}

/** Resume polling a task that outlived a page load. */
export async function resumeTask(conn: McpConnection, s: Stored, onUpdate?: (t: TaskView) => void) {
  try {
    const t = await conn.request('tasks/get', { taskId: s.taskId });
    return runTask(conn, t, { tool: s.tool, onUpdate });
  } catch (e) {
    // A failed lookup gives no terminal status. Retry on the next connection.
    return err(e instanceof Error ? e.message : String(e));
  }
}

const err = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });
