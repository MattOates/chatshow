// MCP file uploads extension (io.modelcontextprotocol/files, experimental). A tool marks an argument
// `x-mcp-file`; the model names one of the person's attachments, the person approves sending it, and the
// host passes the bytes: inline when small enough, else to the upload target the server returns.
import type { FetchLike } from '@modelcontextprotocol/client';
import type { Attachment } from './content.js';

export const FILES_EXTENSION_ID = 'io.modelcontextprotocol/files';

/** What the host needs from the page: the conversation's attachments, and the person's say-so. */
export interface FileBinder {
  attachments(): Attachment[];
  approve(server: string, tool: string, files: Attachment[]): Promise<boolean>;
}

export interface FileInput {
  id: string; name?: string; mimeType: string; size: number;
  digest?: { algorithm: 'sha-256'; value: string };
  data?: string;
}

export interface UploadTarget {
  fileId: string; url?: string; path?: string; method?: 'PUT' | 'POST';
  form?: Record<string, string>; headers?: Record<string, string>; expiresAt?: string;
}

const isFile = (s: any) => !!s && typeof s === 'object' && 'x-mcp-file' in s;

/** Top-level arguments that take a file (`x-mcp-file`), or a list of files. */
export function fileParams(schema: any): { name: string; many: boolean; accept?: string[]; maxSize?: number }[] {
  return Object.entries<any>(schema?.properties ?? {}).flatMap(([name, s]) => {
    const f = isFile(s) ? s : s?.type === 'array' && isFile(s.items) ? s.items : undefined;
    return f ? [{ name, many: f !== s, accept: f['x-mcp-file']?.accept, maxSize: f['x-mcp-file']?.maxSize }] : [];
  });
}

/** The schema the model sees: each file argument becomes the name of an attached file, never its bytes. */
export function modelSchema(schema: any, params: ReturnType<typeof fileParams>) {
  const properties = { ...schema.properties };
  for (const p of params) {
    const handle = { type: 'string', description: `The name of a file the user attached to this conversation${p.accept ? ` (${p.accept.join(', ')})` : ''}.` };
    properties[p.name] = p.many ? { type: 'array', items: handle } : handle;
  }
  return { ...schema, properties };
}

// Native base64 (Baseline 2025) decodes in C++, not a JS loop; the fallback is for older browsers.
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => (Uint8Array as any).fromBase64?.(s) ?? Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const bytesOf = (a: Attachment) => a.data !== undefined ? fromB64(a.data) : new TextEncoder().encode(a.text ?? '');
const b64 = (a: Attachment, b: Uint8Array): string => a.data ?? (b as any).toBase64?.()
  ?? btoa(Array.from({ length: Math.ceil(b.length / 0x8000) }, (_, i) => String.fromCharCode(...b.subarray(i * 0x8000, (i + 1) * 0x8000))).join(''));
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); // 32-byte digests only
const accepts = (accept: string[] | undefined, type: string) =>
  !accept?.length || accept.some((a) => a === type || (a.endsWith('/*') && type.startsWith(a.slice(0, -1))));

/**
 * Swaps the model's file names for `FileInput`s. Returns the new arguments and the bytes by file id, or
 * throws with a message the model can act on (unknown name, wrong type, too big).
 */
export async function bindFiles(args: Record<string, unknown>, params: ReturnType<typeof fileParams>, all: Attachment[], maxInline = 0) {
  const out = { ...args };
  const bytes = new Map<string, Uint8Array>();
  const picked: { input: FileInput; data: Uint8Array; att: Attachment }[] = [];
  for (const p of params) {
    if (out[p.name] === undefined) continue;
    const names = p.many ? (out[p.name] as unknown[]) : [out[p.name]];
    const inputs: FileInput[] = [];
    for (const n of names) {
      const a = all.findLast((x) => x.name === n);
      if (!a) throw new Error(`No attached file named ${JSON.stringify(n)}. Attached: ${all.map((x) => x.name).join(', ') || 'none'}`);
      if (!accepts(p.accept, a.mediaType)) throw new Error(`${a.name} is ${a.mediaType}; ${p.name} takes ${p.accept!.join(', ')}`);
      const data = bytesOf(a);
      if (p.maxSize !== undefined && data.length > p.maxSize) throw new Error(`${a.name} is ${data.length} bytes; ${p.name} takes at most ${p.maxSize}`);
      const id = crypto.randomUUID();
      const digest = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
      const input: FileInput = { id, name: a.name, mimeType: a.mediaType, size: data.length, digest: { algorithm: 'sha-256', value: digest } };
      inputs.push(input);
      picked.push({ input, data, att: a });
      bytes.set(id, data);
    }
    out[p.name] = p.many ? inputs : inputs[0];
  }
  // Inline only when everything fits the server's budget (absent means 0: always out of band).
  if (picked.length && picked.reduce((n, f) => n + f.data.length, 0) <= maxInline) {
    for (const f of picked) f.input.data = b64(f.att, f.data); // attachments are already base64: no re-encode
  }
  return { args: out, bytes };
}

const FORBIDDEN = /^(cookie2?|host|origin|referer|connection|content-length|transfer-encoding|proxy-.*|sec-.*)$/i;

/**
 * Sends each file to its upload target. Targets must be https (http only on loopback), redirects are
 * refused, cookies are never sent, and any non-2xx (401/403 included) fails the call.
 */
export async function upload(targets: UploadTarget[], bytes: Map<string, Uint8Array>, base: string | undefined, fetchFn: FetchLike = fetch) {
  for (const t of targets) {
    const data = bytes.get(t.fileId);
    if (!data) throw new Error(`Server asked for an upload of unknown file ${t.fileId}`);
    const url = new URL(t.url ?? t.path ?? '', base);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error(`Refusing upload to non-https ${url.origin}`);
    if (Object.keys(t.headers ?? {}).some((h) => FORBIDDEN.test(h))) throw new Error('Refusing upload with forbidden headers');
    const blob = new Blob([data as BlobPart]);
    let body: BodyInit = blob;
    if (t.method === 'POST') {
      const fd = new FormData();
      for (const [k, v] of Object.entries(t.form ?? {})) fd.append(k, v);
      fd.append('file', blob);
      body = fd;
    }
    const res = await fetchFn(url, { method: t.method ?? 'PUT', headers: t.headers, body, redirect: 'error', credentials: 'omit' });
    if (!res.ok) throw new Error(`Upload failed: HTTP ${res.status}`);
  }
}
