// Message content without any rendering: conversions between MCP content blocks, chat attachments and
// AI SDK message parts. Shared by the web element and the terminal views.
import type { ModelMessage, ToolResultPart } from 'ai';
import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/client';

/** A file, pasted/dropped media, or `@` resource, sent to the model as a message part. Tools never see these. */
export type Attachment = { name: string; mediaType: string; data?: string /* base64 */; text?: string; /** Where it is, for files in a backend's replies. */ url?: string };
// ponytail: whole file goes inline as base64; a provider Files API upload path if 20 MB gets hit.
export const MAX_ATTACHMENT = 20 * 1024 * 1024;

export const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|html?|css|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|sql|log)$/i;

export const ACCEPT = 'image/*,audio/*,application/pdf,text/*,.md,.json,.jsonl,.yaml,.yml,.toml,.csv,.xml,.ts,.tsx,.js,.jsx,.py,.rb,.go,.rs,.java,.c,.h,.cpp,.cs,.php,.sh,.sql,.log';

/** A user message's parts: the text (if any) then the attachments. */
export const userContent = (text: string, files: Attachment[]): any[] => [...(text.trim() ? [{ type: 'text', text }] : []), ...files.map(toPart)];

/** A tool result as attachments, falling back to its structured content as JSON text. */
export function resultAttachments(r: CallToolResult): Attachment[] {
  const files = (r.content ?? []).flatMap(fromBlock);
  if (!files.length && r.structuredContent !== undefined) files.push({ name: '', mediaType: 'application/json', text: JSON.stringify(r.structuredContent) });
  return files;
}

export function resultText(r: CallToolResult) {
  const t = (r.content ?? []).map((c: any) => c.text ?? (c.type === 'resource' ? c.resource.text ?? c.resource.uri : `[${c.type}]`)).join('\n');
  return t || (r.structuredContent !== undefined ? JSON.stringify(r.structuredContent, null, 2) : '');
}

/** MCP content block → attachments (text blocks become unnamed text). */
export function fromBlock(b: ContentBlock): Attachment[] {
  if (b.type === 'text') return [{ name: '', mediaType: 'text/plain', text: b.text }];
  if (b.type === 'image' || b.type === 'audio') return [{ name: b.type, mediaType: b.mimeType, data: b.data }];
  if (b.type === 'resource_link') return [{ name: '', mediaType: 'text/plain', text: `[resource ${b.uri}${b.name ? ` "${b.name}"` : ''}]` }];
  if (b.type === 'resource') {
    const r: any = b.resource;
    return [{ name: r.uri, mediaType: r.mimeType ?? (r.text != null ? 'text/plain' : 'application/octet-stream'), ...(r.text != null ? { text: r.text } : { data: r.blob }) }];
  }
  return [];
}

/** Attachment → AI SDK user message part. */
export function toPart(a: Attachment): any {
  if (a.text != null) return { type: 'text', text: a.name ? `<file name="${a.name}">\n${a.text}\n</file>` : a.text };
  if (a.mediaType.startsWith('image/')) return { type: 'image', image: a.data, mediaType: a.mediaType };
  return { type: 'file', data: a.data, mediaType: a.mediaType, ...(a.name ? { filename: a.name } : {}) };
}

/** History without reasoning parts (and without assistant messages left empty by that). */
export function withoutReasoning(messages: ModelMessage[]): ModelMessage[] {
  return messages.flatMap((m) => {
    if (m.role !== 'assistant' || typeof m.content === 'string') return [m];
    const content = m.content.filter((p) => p.type !== 'reasoning');
    return content.length ? [{ ...m, content }] : [];
  });
}

/** JSON replacer for saved conversations: binary parts over ~150 KB become a text note. */
// ponytail: fixed size cut-off; keep attachments in IndexedDB if people want them back after reload.
export function dropBig(this: unknown, _k: string, v: any) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  const big = Object.values(v).some((x) => typeof x === 'string' && x.length > 200_000);
  if (!big) return v;
  if (['image', 'file', 'audio', 'media', 'image-data', 'file-data'].includes(v.type)) return { type: 'text', text: `[${v.filename ?? v.name ?? v.mediaType ?? v.mimeType ?? v.type} not kept after reload]` };
  if ('mediaType' in v && 'data' in v) return { ...v, data: undefined }; // an Attachment: keep its name chip
  return v;
}

/** Whether a file is read as text (sent inline) rather than as base64 bytes. */
export const isTextFile = (name: string, type: string) => type.startsWith('text/') || /json|xml|yaml|javascript|csv/.test(type) || TEXT_EXT.test(name);
/** The kinds models take as files: images, audio, PDF. */
export const isMediaFile = (type: string) => /^(image|audio)\/|^application\/pdf$/.test(type);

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
