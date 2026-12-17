import { expect, it } from 'vitest';
import { runTask, pendingTasks, resumeTask } from '../src/tasks';

it('drives a task working → input_required → completed and answers input via tasks/update', async () => {
  const base = { createdAt: '', lastUpdatedAt: '', ttlMs: null, pollIntervalMs: 1 };
  const sent: [string, any][] = [];
  const replies = [
    { ...base, taskId: 't1', status: 'input_required', inputRequests: { ok: { method: 'elicitation/create', params: { message: 'Sure?', requestedSchema: { type: 'object', properties: {} } } } } },
    { ...base, taskId: 't1', status: 'completed', result: { content: [{ type: 'text', text: 'done' }] } },
  ];
  const conn: any = {
    name: 'srv', config: { url: 'https://srv.test' },
    hooks: { elicit: async () => ({ action: 'accept', content: {} }) },
    request: async (method: string, params: any) => { sent.push([method, params]); return method === 'tasks/get' ? replies.shift() : {}; },
  };
  const statuses: string[] = [];
  const r = await runTask(conn, { ...base, taskId: 't1', status: 'working' } as any, { tool: 'slow', onUpdate: (t) => statuses.push(t.status) });
  expect(r.content).toEqual([{ type: 'text', text: 'done' }]);
  expect(statuses).toEqual(['working', 'input_required', 'completed']);
  expect(sent.map((s) => s[0])).toEqual(['tasks/get', 'tasks/update', 'tasks/get']);
  expect(sent[1][1]).toEqual({ taskId: 't1', inputResponses: { ok: { action: 'accept', content: {} } } });
  expect(pendingTasks('https://srv.test')).toEqual([]);
});

it('cancels on abort', async () => {
  const sent: string[] = [];
  const conn: any = { name: 'srv', config: { url: 'https://srv.test' }, hooks: {}, request: async (m: string) => { sent.push(m); return { taskId: 't2', status: 'working', pollIntervalMs: 5 }; } };
  const ac = new AbortController();
  const p = runTask(conn, { taskId: 't2', status: 'working', pollIntervalMs: 5 } as any, { tool: 'x', signal: ac.signal });
  setTimeout(() => ac.abort(), 12);
  const r = await p;
  expect(r.isError).toBe(true);
  expect(sent).toContain('tasks/cancel');
});

it('keeps the other server’s task when IDs and display names match', async () => {
  const a = { name: 'demo', config: { url: 'https://a.test' }, request: async () => ({ status: 'completed' }) } as any;
  const b = { ...a, config: { url: 'https://b.test' } };
  const pending = runTask(a, { taskId: '1', status: 'working', pollIntervalMs: 1 }, { tool: 'one' });
  await runTask(b, { taskId: '1', status: 'completed' }, { tool: 'two' });
  expect(pendingTasks(a.config.url)).toHaveLength(1);
  expect(pendingTasks(b.config.url)).toHaveLength(0);
  await pending;
  expect(pendingTasks(a.config.url)).toHaveLength(0);
});

it('retains a task across failed polls and resume attempts until completion', async () => {
  const url = 'https://retry.test';
  const conn: any = { name: 'demo', config: { url }, request: async () => { throw Error('offline'); } };
  const failed = await runTask(conn, { taskId: 'one', status: 'working', pollIntervalMs: 1 }, { tool: 'slow' });
  expect(failed.isError).toBe(true);
  const [saved] = pendingTasks(url);
  expect((await resumeTask(conn, saved, () => {})).isError).toBe(true);
  expect(pendingTasks(url)).toEqual([saved]);
  conn.request = async () => ({ taskId: 'one', status: 'completed', result: { content: [] } });
  expect(await resumeTask(conn, saved, () => {})).toEqual({ content: [] });
  expect(pendingTasks(url)).toEqual([]);
});
