import type { McpServerConfig } from './config.js';
import { read, write } from './storage.js';

/** The user's server choices, saved on this device. */
export interface ServerPrefs {
  /** Servers the user added. */
  added: McpServerConfig[];
  /** Server keys the user switched off. */
  off: string[];
  /** `serverKey::toolName` (or `host::toolName` for built-in tools) the user switched off. */
  toolsOff: string[];
  /** Event subscriptions the user turned on: server key, event name and its arguments. */
  events: { key: string; name: string; arguments: Record<string, unknown> }[];
}

export function loadPrefs(key: string): ServerPrefs {
  const p = read<Partial<ServerPrefs>>(key, {});
  return { added: p.added ?? [], off: p.off ?? [], toolsOff: p.toolsOff ?? [], events: p.events ?? [] };
}

export function savePrefs(key: string, p: ServerPrefs) {
  // Transports are live objects and headers may hold secrets: neither is persisted.
  write(key, { ...p, added: p.added.map(({ name, url }) => ({ name, url })) });
}

/** Identity of a server across origins: the same URL from two places is one connection. */
export const serverKey = (s: McpServerConfig) =>
  s.url ?? (s.transport ? `transport:${s.name}` : `stdio:${s.command ?? ''} ${(s.args ?? []).join(' ')}`.trim());

export const toolKey = (server: string | undefined, tool: string) => `${server ?? 'host'}::${tool}`;
