import { expect, it } from 'vitest';
import { runTask, pendingTasks } from '../src/tasks';

it('drives a task working → input_required → completed and answers input via tasks/update', async () => {
  const base = { createdAt: '', lastUpdatedAt: '', ttlMs: null, pollIntervalMs: 1 };
  const sent: [string, any][] = [];
  const replies = [
    { ...base, taskId: 't1', status: 'input_required', inputRequests: { ok: { method: 'elicitation/create', params: { message: 'Sure?', requestedSchema: { type: 'object', properties: {} } } } } },
    { ...base, taskId: 't1', status: 'completed', result: { content: [{ type: 'text', text: 'done' }] } },
  ];
  const conn: any = {
    name: 'srv',
    hooks: { elicit: async () => ({ action: 'accept', content: {} }) },
    request: async (method: string, params: any) => { sent.push([method, params]); return method === 'tasks/get' ? replies.shift() : {}; },
  };
  const statuses: string[] = [];
  const r = await runTask(conn, { ...base, taskId: 't1', status: 'working' } as any, { tool: 'slow', onUpdate: (t) => statuses.push(t.status) });
  expect(r.content).toEqual([{ type: 'text', text: 'done' }]);
  expect(statuses).toEqual(['working', 'input_required', 'completed']);
  expect(sent.map((s) => s[0])).toEqual(['tasks/get', 'tasks/update', 'tasks/get']);
  expect(sent[1][1]).toEqual({ taskId: 't1', inputResponses: { ok: { action: 'accept', content: {} } } });
  expect(pendingTasks('srv')).toEqual([]);
});

it('cancels on abort', async () => {
  const sent: string[] = [];
  const conn: any = { name: 'srv', hooks: {}, request: async (m: string) => { sent.push(m); return { taskId: 't2', status: 'working', pollIntervalMs: 5 }; } };
  const ac = new AbortController();
  const p = runTask(conn, { taskId: 't2', status: 'working', pollIntervalMs: 5 } as any, { tool: 'x', signal: ac.signal });
  setTimeout(() => ac.abort(), 12);
  const r = await p;
  expect(r.isError).toBe(true);
  expect(sent).toContain('tasks/cancel');
});
