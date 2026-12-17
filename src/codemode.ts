// Code Mode (after Cloudflare's, and Anthropic's "code execution with MCP"): the model gets one tool,
// `run_code`, whose description is a TypeScript API for the switched-on tools. It writes code that calls
// them; a sandbox runs it with nothing but those calls. Every call still goes through the host (approval,
// files, tasks), so people see and approve each one, and intermediate results stay out of the context.
import type { CallToolResult } from '@modelcontextprotocol/client';
import type { CallOptions } from './mcp.js';
import type { HostTool } from './loop.js';

/** Runs code with only the given namespaces' functions. Implementations: `iframeSandbox` (browser), `quickjsSandbox` (`chatshow/node`). */
export interface Sandbox {
  run(code: string, o: {
    namespaces: string[];
    call: (ns: string, fn: string, args: unknown) => Promise<unknown>;
    signal?: AbortSignal;
    timeoutMs: number;
  }): Promise<{ value?: unknown; error?: string; logs: string[] }>;
}

export interface CodeModeOptions {
  /** Wall-clock limit for one `run_code` call. Default 30 s. */
  timeoutMs?: number;
}

const MAX_OUTPUT = 20_000;
const ident = (s: string) => { const x = s.replace(/[^A-Za-z0-9_$]/g, '_'); return /^[0-9]/.test(x) ? `_${x}` : x; };
const key = (s: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s) ? s : JSON.stringify(s));
const doc = (text: unknown, pad: string) => (typeof text === 'string' && text.trim() ? `${pad}/** ${text.trim().replace(/\*\//g, '*\\/').replace(/\n/g, `\n${pad} * `)} */\n` : '');

/** A property's description plus what TypeScript can't say: ranges, formats, defaults. */
const hints = (v: any) => {
  if (!v || typeof v !== 'object') return '';
  const min = v.minimum ?? v.exclusiveMinimum, max = v.maximum ?? v.exclusiveMaximum;
  const range = min !== undefined && max !== undefined ? `${min}–${max}` : min !== undefined ? `≥ ${min}` : max !== undefined ? `≤ ${max}` : '';
  return [v.description, range && `Range ${range}.`, v.format && `Format ${v.format}.`, v.default !== undefined && `Default ${JSON.stringify(v.default)}.`].filter(Boolean).join(' ');
};

/** JSON Schema → a TypeScript type (objects, required, enums, consts, unions, arrays, records; `$ref` is `unknown`). */
export function schemaToTs(s: any, pad = ''): string {
  if (!s || typeof s !== 'object') return 'unknown';
  if ('const' in s) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map((v: unknown) => JSON.stringify(v)).join(' | ') || 'never';
  const union = s.anyOf ?? s.oneOf;
  if (Array.isArray(union)) return union.map((x: any) => schemaToTs(x, pad)).join(' | ');
  if (Array.isArray(s.type)) return s.type.map((t: string) => schemaToTs({ ...s, type: t }, pad)).join(' | ');
  switch (s.type) {
    case 'string': return 'string';
    case 'number': case 'integer': return 'number';
    case 'boolean': return 'boolean';
    case 'null': return 'null';
    case 'array': { const t = schemaToTs(s.items, pad); return /[|&]/.test(t) && !t.startsWith('{') ? `(${t})[]` : `${t}[]`; }
  }
  if (s.type === 'object' || s.properties) {
    const props = Object.entries<any>(s.properties ?? {});
    const extra = s.additionalProperties && typeof s.additionalProperties === 'object' ? schemaToTs(s.additionalProperties, `${pad}  `) : props.length ? '' : 'unknown';
    if (!props.length) return `Record<string, ${extra}>`;
    const req = new Set<string>(s.required ?? []);
    const inner = `${pad}  `;
    const lines = props.map(([k, v]) => `${doc(hints(v), inner)}${inner}${key(k)}${req.has(k) ? '' : '?'}: ${schemaToTs(v, inner)};`);
    if (extra) lines.push(`${inner}[key: string]: ${extra};`);
    return `{\n${lines.join('\n')}\n${pad}}`;
  }
  return 'unknown';
}

/** Tools as namespaces of functions: MCP tools under their server's name, the rest (skills, sub-agents) under `host`. */
export function codeApi(tools: HostTool[]) {
  const spaces = new Map<string, Map<string, HostTool>>();
  for (const t of tools) {
    const ns = ident(t.server?.name ?? 'host');
    if (!spaces.has(ns)) spaces.set(ns, new Map());
    spaces.get(ns)!.set(ident(t.mcpTool?.name ?? t.name), t);
  }
  const declarations = [...spaces].map(([ns, fns]) => {
    const body = [...fns].map(([fn, t]) => {
      const out = t.mcpTool?.outputSchema ? schemaToTs(t.mcpTool.outputSchema, '  ') : 'string';
      const params = Object.keys((t.inputSchema as any)?.properties ?? {}).length ? `args: ${schemaToTs(t.inputSchema, '  ')}` : 'args?: {}';
      return `${doc(t.description || t.name, '  ')}  ${fn}(${params}): Promise<${out}>;`;
    });
    return `declare const ${ns}: {\n${body.join('\n')}\n};`;
  }).join('\n\n');
  return { spaces, declarations };
}

/** What a tool call returns to the code: its structured content when it declares an output schema, else its text. Errors throw. */
function toValue(t: HostTool, r: CallToolResult): unknown {
  const text = (r.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  if (r.isError) throw new Error(text || 'Tool error');
  return t.mcpTool?.outputSchema && r.structuredContent !== undefined ? r.structuredContent : text || (r.structuredContent !== undefined ? JSON.stringify(r.structuredContent) : '');
}

/**
 * The `run_code` tool over `tools`. `call` runs one tool from code: the host shows it, asks for approval
 * and returns its result, or throws if it was declined or failed.
 */
export function codeTool(tools: HostTool[], o: CodeModeOptions & {
  sandbox: () => Promise<Sandbox>;
  call: (tool: HostTool, args: Record<string, unknown>, opts: CallOptions) => Promise<CallToolResult>;
}): HostTool {
  const { spaces, declarations } = codeApi(tools);
  return {
    name: 'run_code',
    description: `Run JavaScript that calls the tools below, instead of calling them one by one. Write the body of an async function: use await, and return what you need from the results (keep it small: only that comes back to you). console.log output comes back too. A call throws if the tool fails or the user declines it. There is no network, DOM or other API: only these functions.

\`\`\`ts
${declarations}
\`\`\``,
    inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'The body of an async JavaScript function.' } }, required: ['code'] },
    run: async (args, opts) => {
      const sandbox = await o.sandbox();
      const r = await sandbox.run(String(args.code ?? ''), {
        namespaces: [...spaces.keys()], timeoutMs: o.timeoutMs ?? 30_000, signal: opts.signal,
        call: async (ns, fn, a) => {
          const tool = spaces.get(ns)?.get(fn);
          if (!tool) throw new Error(`${ns}.${fn} is not a function`);
          return toValue(tool, await o.call(tool, (a ?? {}) as Record<string, unknown>, opts));
        },
      });
      const parts = [...(r.logs.length ? [`console:\n${r.logs.join('\n')}`] : []), r.error !== undefined ? `Error: ${r.error}` : `returned: ${r.value === undefined ? 'undefined' : JSON.stringify(r.value, null, 2)}`];
      let text = parts.join('\n\n');
      if (text.length > MAX_OUTPUT) text = `${text.slice(0, MAX_OUTPUT)}\n[… ${text.length - MAX_OUTPUT} more characters cut; return less]`;
      return { content: [{ type: 'text', text }], isError: r.error !== undefined };
    },
  };
}

// ── Browser sandbox ─────────────────────────────────────────────────────────
// A sandboxed iframe (opaque origin: no cookies, storage or access to the page) whose CSP allows no network,
// running the code in a Worker inside it, so a busy loop can't freeze the page. Tool calls are relayed
// page ⇄ iframe ⇄ worker by postMessage. Removing the iframe ends everything.

/** Runs in the worker: namespaces as proxies whose functions post a call and await the answer. */
const WORKER = `
const post = (m) => postMessage(m);
const fmt = (a) => a.map((x) => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })()).join(' ');
console.log = console.info = console.warn = console.error = console.debug = (...a) => post({ t: 'log', text: fmt(a) });
let n = 0; const waiting = new Map();
onmessage = (e) => { const w = waiting.get(e.data.id); if (!w) return; waiting.delete(e.data.id); e.data.error !== undefined ? w.reject(new Error(e.data.error)) : w.resolve(e.data.value); };
const __ns = (ns) => new Proxy({}, { get: (_, fn) => typeof fn !== 'string' || fn === 'then' ? undefined
  : (args) => new Promise((resolve, reject) => { const id = ++n; waiting.set(id, { resolve, reject }); post({ t: 'call', id, ns, fn, args: args ?? {} }); }) });
const __done = (r) => { try { post({ t: 'done', ...r, value: r.value === undefined ? undefined : JSON.parse(JSON.stringify(r.value)) }); } catch (e) { post({ t: 'done', error: 'The return value is not JSON: ' + e.message }); } };
`;

/** Runs in the iframe: builds the worker from the code and relays messages both ways. */
const FRAME = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:">
<script>
addEventListener('message', (e) => {
  if (e.source !== parent) return;
  if (e.data.t !== 'init') return window.__w?.postMessage(e.data);
  const src = ${JSON.stringify(WORKER)} + e.data.namespaces.map((ns) => 'const ' + ns + ' = __ns(' + JSON.stringify(ns) + ');').join('\\n')
    + '\\n(async () => {\\n' + e.data.code + '\\n})().then((value) => __done({ value }), (e) => __done({ error: e instanceof Error ? e.message : String(e) }));';
  const w = window.__w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  w.onmessage = (m) => parent.postMessage(m.data, '*');
  w.onerror = (ev) => { ev.preventDefault(); parent.postMessage({ t: 'done', error: ev.message || 'The code could not run' }, '*'); };
});
parent.postMessage({ t: 'ready' }, '*');
</script>`;

export const iframeSandbox: Sandbox = {
  run: (code, o) => new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.display = 'none';
    const logs: string[] = [];
    const post = (m: unknown) => frame.contentWindow?.postMessage(m, '*');
    let done = false;
    const finish = (r: { value?: unknown; error?: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      removeEventListener('message', onMessage);
      o.signal?.removeEventListener('abort', onAbort);
      frame.remove();
      resolve({ ...r, logs });
    };
    const onAbort = () => finish({ error: 'Stopped' });
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || done) return;
      const m = e.data;
      if (m?.t === 'ready') post({ t: 'init', code, namespaces: o.namespaces });
      else if (m?.t === 'log') logs.push(String(m.text));
      else if (m?.t === 'done') finish(m.error !== undefined ? { error: String(m.error) } : { value: m.value });
      else if (m?.t === 'call') {
        try { post({ id: m.id, value: await o.call(String(m.ns), String(m.fn), m.args) }); }
        catch (err) { post({ id: m.id, error: err instanceof Error ? err.message : String(err) }); }
      }
    };
    const timer = setTimeout(() => finish({ error: `Timed out after ${o.timeoutMs} ms` }), o.timeoutMs);
    addEventListener('message', onMessage);
    o.signal?.addEventListener('abort', onAbort);
    if (o.signal?.aborted) return onAbort();
    frame.srcdoc = FRAME;
    document.body.append(frame);
  }),
};
