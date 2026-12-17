/**
 * localStorage as JSON that never throws: storage can be blocked (sandboxed iframes, some privacy modes)
 * or full. Then reads give the fallback and writes do nothing.
 */
// Node only has localStorage with --localstorage-file (touching it otherwise prints a warning); without it,
// state lasts as long as the process.
const memory = new Map<string, string>();
const inMemory = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
const store = () =>
  'document' in globalThis || (globalThis as any).process?.execArgv?.some((a: string) => a.startsWith('--localstorage-file')) ? globalThis.localStorage : inMemory;

export function read<T>(key: string, fallback: T): T {
  try { const v = store()?.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}

export function write(key: string, value: unknown, replacer?: (this: unknown, k: string, v: any) => any) {
  try { value === undefined ? store()?.removeItem(key) : store()?.setItem(key, JSON.stringify(value, replacer)); } catch { /* not kept */ }
}
