// MCP Server Cards (github.com/modelcontextprotocol/ext-server-card): what a server says about itself,
// readable before connecting. Shown to people; never trusted for security decisions (the live connection is).
import type { FetchLike } from '@modelcontextprotocol/client';

export const CARD_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';

export interface ServerCard {
  name: string;
  version: string;
  description: string;
  title?: string;
  websiteUrl?: string;
  icons?: { src: string; mimeType?: string; sizes?: string[]; theme?: 'light' | 'dark' }[];
  repository?: { url: string; source: string };
}

/**
 * Fetches `<endpoint>/server-card`, the location the spec recommends. Anything that isn't a card
 * (missing, not JSON, wrong `$schema`, CORS-blocked, slow) gives undefined: cards are optional.
 */
export async function fetchServerCard(endpoint: string, fetchFn: FetchLike = fetch): Promise<ServerCard | undefined> {
  try {
    const url = new URL(endpoint);
    url.pathname = url.pathname.replace(/\/$/, '') + '/server-card';
    const res = await fetchFn(url, { headers: { Accept: 'application/mcp-server-card+json, application/json' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return undefined;
    const c = await res.json();
    if (c?.$schema !== CARD_SCHEMA || typeof c.name !== 'string' || typeof c.description !== 'string') return undefined;
    return c as ServerCard;
  } catch {
    return undefined;
  }
}

/** An icon safe to put in an `<img>`: http(s) or a raster/SVG data URI, preferring the current colour scheme. */
export function cardIcon(card: ServerCard | undefined, dark = false): string | undefined {
  const ok = (card?.icons ?? []).filter((i) => /^https?:\/\//.test(i.src) || /^data:image\/(png|jpeg|webp|svg\+xml)[;,]/.test(i.src));
  return (ok.find((i) => i.theme === (dark ? 'dark' : 'light')) ?? ok.find((i) => !i.theme) ?? ok[0])?.src;
}
