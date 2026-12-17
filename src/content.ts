// Message content: conversions between MCP content blocks, chat attachments and AI SDK message parts,
// plus rendering helpers for them. No element state lives here.
import { html, nothing } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/client';
import { MAX_ATTACHMENT, isMediaFile, isTextFile, type Attachment } from './messages.js';
export * from './messages.js';

/** Read a local file as an attachment: text-like files as text, images/PDFs/audio as base64. Throws a user-facing error otherwise. */
export async function readAttachment(f: File): Promise<Attachment> {
  const text = isTextFile(f.name, f.type);
  if (!text && !isMediaFile(f.type)) throw new Error(`Can't attach ${f.name}: ${f.type || 'unknown type'} isn't supported (images, PDFs, audio and text files are).`);
  if (f.size > MAX_ATTACHMENT) throw new Error(`Can't attach ${f.name}: ${(f.size / 1048576).toFixed(1)} MB is over the 20 MB limit.`);
  const mediaType = f.type || 'text/plain';
  return text ? { name: f.name, mediaType, text: await f.text() } : { name: f.name, mediaType, data: (await dataUrl(f)).split(',')[1] };
}

// Our own DOMPurify instance, so the hook below never touches the host page's.
let purify: ReturnType<typeof DOMPurify> | undefined;
export const md = (s: string) => {
  if (!purify) {
    purify = DOMPurify(window);
    // Links from the model open in a new tab instead of navigating the host page away.
    purify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer'); } });
  }
  return unsafeHTML(purify.sanitize(marked.parse(s, { async: false }) as string));
};

export function renderMedia(r: CallToolResult) {
  const imgs = (r.content ?? []).filter((c): c is Extract<ContentBlock, { type: 'image' }> => c.type === 'image');
  return imgs.length ? html`<div class="media">${imgs.map((i) => html`<img alt="" src="data:${i.mimeType};base64,${i.data}" />`)}</div>` : nothing;
}

export function renderAttachment(a: Attachment) {
  return a.data && a.mediaType.startsWith('image/')
    ? html`<img class="thumb" alt=${a.name} src="data:${a.mediaType};base64,${a.data}" />`
    : html`<span>${a.name || a.mediaType}</span>`;
}

/** A file in a reply: images and audio in place, anything else as a download. */
export function renderFile(a: Attachment) {
  // Only these schemes: a `javascript:` URL from a reply must never become a link.
  const url = a.data ? `data:${a.mediaType};base64,${a.data}` : a.url && /^(https?:|blob:)/i.test(a.url) ? a.url : undefined;
  if (!url) return html`<span class="chip att" part="attachment">${a.name} <span class="muted">not kept</span></span>`;
  if (a.mediaType.startsWith('image/')) return html`<a href=${url} download=${a.name} target="_blank" rel="noopener noreferrer"><img alt=${a.name} src=${url} /></a>`;
  if (a.mediaType.startsWith('audio/')) return html`<audio controls src=${url} aria-label=${a.name}></audio>`;
  return html`<a class="chip att" part="attachment" href=${url} download=${a.name} target="_blank" rel="noopener noreferrer">${a.name}</a>`;
}

export function copy(btn: HTMLElement, text: string) {
  navigator.clipboard?.writeText(text).then(() => {
    const was = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = was), 1500);
  });
}

export function dataUrl(f: Blob): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
}
