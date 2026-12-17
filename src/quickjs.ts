// The Code Mode sandbox outside the browser: QuickJS compiled to WebAssembly. The code gets the tool
// namespaces and console, nothing else (no network, files, process or timers). Needs the optional peer
// `quickjs-emscripten`; `node:vm` would not be a security boundary.
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { Sandbox } from './codemode.js';

const MEMORY = 64 * 1024 * 1024;

export const quickjsSandbox: Sandbox = {
  async run(code, o) {
    let qjs: typeof import('quickjs-emscripten');
    try { qjs = await import('quickjs-emscripten'); } catch { throw new Error('Code Mode outside the browser needs quickjs-emscripten: npm i quickjs-emscripten'); }
    const QuickJS = await qjs.getQuickJS();
    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(MEMORY);
    const deadline = Date.now() + o.timeoutMs;
    let stopped = false;
    // Interrupts busy code (a loop that never awaits) at the deadline or on Stop.
    runtime.setInterruptHandler(() => stopped || Date.now() > deadline);
    const ctx = runtime.newContext();
    const logs: string[] = [];
    const pending = new Set<Promise<unknown>>();
    let resolve!: (r: { value?: unknown; error?: string }) => void;
    const result = new Promise<{ value?: unknown; error?: string }>((r) => (resolve = r));
    // An interrupt surfaces as an `interrupted` error, possibly caught and rethrown by the code's own promise.
    const settle = (r: { value?: unknown; error?: string }) =>
      resolve(r.error?.endsWith('interrupted') ? { error: o.signal?.aborted ? 'Stopped' : `Timed out after ${o.timeoutMs} ms` } : r);
    const failed = (h: QuickJSHandle) => {
      const text = errorText(ctx, h);
      h.dispose();
      settle({ error: text });
    };
    const pump = () => { const r = runtime.executePendingJobs(); if (r.error) failed(r.error); };

    const log = ctx.newFunction('__log', (h) => { logs.push(ctx.getString(h)); });
    const call = ctx.newFunction('__call', (ns, fn, args) => {
      const d = ctx.newPromise();
      const p = o.call(ctx.getString(ns), ctx.getString(fn), JSON.parse(ctx.getString(args)))
        .then((v) => { if (ctx.alive) { const h = ctx.newString(JSON.stringify(v ?? null)); d.resolve(h); h.dispose(); } },
          (e) => { if (ctx.alive) { const h = ctx.newError(e instanceof Error ? e.message : String(e)); d.reject(h); h.dispose(); } })
        .finally(() => { pending.delete(p); if (ctx.alive) pump(); });
      pending.add(p);
      return d.handle;
    });
    const done = ctx.newFunction('__done', (v, e) => {
      settle(e && ctx.typeof(e) === 'string' ? { error: ctx.getString(e) } : { value: v && ctx.typeof(v) === 'string' ? JSON.parse(ctx.getString(v)) : undefined });
    });
    ctx.setProp(ctx.global, '__log', log);
    ctx.setProp(ctx.global, '__call', call);
    ctx.setProp(ctx.global, '__done', done);
    [log, call, done].forEach((h) => h.dispose());

    const prelude = `
const __fmt = (a) => a.map((x) => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })()).join(' ');
globalThis.console = { log: (...a) => __log(__fmt(a)) }; console.info = console.warn = console.error = console.debug = console.log;
const __ns = (ns) => new Proxy({}, { get: (_, fn) => typeof fn !== 'string' || fn === 'then' ? undefined
  : (args) => __call(ns, fn, JSON.stringify(args ?? {})).then((s) => JSON.parse(s)) });
${o.namespaces.map((ns) => `const ${ns} = __ns(${JSON.stringify(ns)});`).join('\n')}
(async () => {
${code}
})().then((v) => { let s; try { s = v === undefined ? undefined : JSON.stringify(v); } catch (e) { return __done(undefined, 'The return value is not JSON: ' + e.message); } __done(s, undefined); },
  (e) => __done(undefined, e instanceof Error ? e.message : String(e)));`;

    const onAbort = () => { stopped = true; settle({ error: 'Stopped' }); };
    o.signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => settle({ error: `Timed out after ${o.timeoutMs} ms` }), o.timeoutMs);
    try {
      const r = ctx.evalCode(prelude, 'run_code.js');
      if (r.error) failed(r.error);
      else { r.value.dispose(); pump(); }
      return { ...(await result), logs };
    } finally {
      stopped = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      // Defer disposal until pending host calls settle; they may still access QuickJS handles.
      void Promise.allSettled([...pending]).then(() => { try { ctx.dispose(); runtime.dispose(); } catch { /* ponytail: a leaked handle only costs the wasm memory */ } });
    }
  },
};

function errorText(ctx: QuickJSContext, h: QuickJSHandle) {
  const e = ctx.dump(h);
  return e && typeof e === 'object' && 'message' in e ? `${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${e.message}` : String(e);
}
