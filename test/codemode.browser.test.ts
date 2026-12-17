// The browser sandbox, in real Chrome: a sandboxed iframe (opaque origin, CSP with no network) running the
// code in a worker, with tool calls relayed by postMessage.
import { expect, it } from 'vitest';
import { iframeSandbox } from '../src/codemode';

const call = async (ns: string, fn: string, args: any) => {
  if (fn === 'fail') throw new Error('tool broke');
  return { ns, fn, args };
};
const run = (code: string, timeoutMs = 2000, signal?: AbortSignal) => iframeSandbox.run(code, { namespaces: ['mem'], call, timeoutMs, signal });

it('runs code that calls tools (in parallel too), with console output and a JSON result', async () => {
  const r = await run(`const a = await mem.weather({ city: 'Oslo' }); const [b, c] = await Promise.all([mem.x(), mem.y({ n: 1 })]); console.log('got', a.fn, { n: 2 }); return [a.args.city, b.fn, c.args.n];`);
  expect(r).toEqual({ value: ['Oslo', 'x', 1], logs: ['got weather {"n":2}'] });
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
});

it('throws tool errors into the code, and returns uncaught errors and syntax errors', async () => {
  expect((await run(`try { await mem.fail() } catch (e) { return e.message }`)).value).toBe('tool broke');
  expect((await run(`await mem.fail()`)).error).toBe('tool broke');
  expect((await run(`return (`)).error).toMatch(/SyntaxError|Unexpected/);
});

it('has no network, storage, page or eval', async () => {
  const r = await run(`
    const out = {};
    try { await fetch('https://example.com'); out.fetch = 'allowed' } catch (e) { out.fetch = 'blocked' }
    try { await fetch(location.origin); out.self = 'allowed' } catch (e) { out.self = 'blocked' }
    out.document = typeof document; out.storage = typeof localStorage; out.idb = typeof indexedDB === 'undefined' ? 'none' : 'exists';
    try { importScripts('https://example.com/x.js'); out.importScripts = 'allowed' } catch (e) { out.importScripts = 'blocked' }
    try { new Function('return 1')(); out.eval = 'allowed' } catch (e) { out.eval = 'blocked' }
    return out;`);
  expect(r.value).toMatchObject({ fetch: 'blocked', self: 'blocked', document: 'undefined', storage: 'undefined', importScripts: 'blocked', eval: 'blocked' });
});

it('a busy loop times out without freezing the page, and Stop ends a run', async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20);
  const r = await run('while (true) {}', 400);
  clearInterval(timer);
  expect(r.error).toBe('Timed out after 400 ms');
  expect(ticks).toBeGreaterThan(5); // the page kept running
  const stop = new AbortController();
  const p = run('await new Promise(() => {})', 5000, stop.signal);
  setTimeout(() => stop.abort(), 50);
  expect((await p).error).toBe('Stopped');
  expect(document.querySelectorAll('iframe')).toHaveLength(0);
});
