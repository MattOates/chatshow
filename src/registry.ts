import { read, write } from './storage.js';
import { parseAgentFiles, type AgentConfig, type FileMap } from './config.js';
import type { McpConnection } from './mcp.js';
import { fileText } from './skills.js';

/** File names that make a folder an agent package (any format `parseAgentFiles` understands). */
const CONFIG_FILE = /(^|\/)(agents\.md|system-prompt\.md|root_agent\.ya?ml|[^/]+\.agf\.ya?ml|\.?mcp\.json|mcp-settings\.json)$|^plugin\.json$/i;
// ponytail: fixed caps so a server can't make us read a huge tree; make configurable if real packages outgrow them.
const LIMIT = { files: 64, bytes: 1_000_000 };
const KEY = 'chatshow:agents';
/** `server` value of agents the user loaded from a folder rather than got from an MCP server. */
export const FOLDER = 'folder';

/** An agent package a server offers. Offers are never applied without the user installing them. */
export interface AgentOffer {
  /** `<server url>#<package root>`: stable across sessions. */
  id: string;
  server: string;
  serverUrl?: string;
  name: string;
  description?: string;
  /** SHA-256 over the package's paths and contents. */
  version: string;
  files: FileMap;
  config: AgentConfig;
}

/** A pinned snapshot: what the user reviewed is what runs, until they review an update. */
export interface InstalledAgent {
  id: string;
  server: string;
  name: string;
  description?: string;
  version: string;
  files: FileMap;
  /** MCP servers from the package the user approved, by name. */
  approvedServers: string[];
  installedAt: string;
}

export type OfferStatus = 'new' | 'installed' | 'update';

/**
 * Finds agent packages a server offers: skills (Skills extension) whose folder also holds an agent config
 * file in any format `parseAgentFiles` reads. This is a host convention, not part of a spec. The skill stays
 * usable as an ordinary skill; recognising it only adds the option to install it as an agent.
 * Files are digest-verified against the skill manifest by the SDK.
 */
export async function discoverOffers(conn: McpConnection): Promise<AgentOffer[]> {
  const pkgs: { root: string; name: string; description?: string; files: FileMap }[] = [];

  for (const sk of conn.skills) {
    if (!Array.isArray(sk.resources)) continue;
    const root = sk.uri.replace(/SKILL\.md$/i, '');
    const rel = (u: string) => u.slice(root.length);
    if (!sk.resources.some((r) => CONFIG_FILE.test(rel(r.uri)))) continue;
    if (sk.resources.length > LIMIT.files || sk.resources.reduce((n, r) => n + r.size, 0) > LIMIT.bytes) continue;
    const files: FileMap = {};
    for (const r of sk.resources) {
      const f = await conn.skillsClient!.read(sk, r.uri, { cacheMode: 'refresh' });
      const text = fileText(f);
      if (text !== undefined) files[rel(r.uri)] = text;
    }
    pkgs.push({ root, name: String(sk.frontmatter.name), description: String(sk.frontmatter.description), files });
  }

  const server = conn.config.url ?? conn.name;
  return Promise.all(pkgs.map(async (p) => {
    const config = parseAgentFiles(p.files);
    return {
      id: `${server}#${p.root}`, server: conn.name, serverUrl: conn.config.url,
      name: config.name || p.name,
      description: config.description ?? p.description, version: await versionOf(p.files), files: p.files, config,
    };
  }));
}

export async function versionOf(files: FileMap): Promise<string> {
  const text = JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

// ── Repository (localStorage) ─────────────────────────────────────────────

export const installedAgents = (): InstalledAgent[] => read(KEY, []);
const save = (a: InstalledAgent[]) => write(KEY, a);

export function installAgent(offer: AgentOffer, approvedServers: string[]): InstalledAgent {
  const a: InstalledAgent = {
    id: offer.id, server: offer.server, name: offer.name, description: offer.description, version: offer.version,
    files: offer.files, approvedServers, installedAt: new Date().toISOString(),
  };
  save([...installedAgents().filter((x) => x.id !== a.id), a]);
  return a;
}

export const uninstallAgent = (id: string) => save(installedAgents().filter((x) => x.id !== id));

export function offerStatus(offer: AgentOffer, installed = installedAgents()): OfferStatus {
  const a = installed.find((x) => x.id === offer.id);
  return !a ? 'new' : a.version === offer.version ? 'installed' : 'update';
}

/** The config an installed agent runs with: only approved URL servers, never stdio or headers. */
export function installedConfig(a: InstalledAgent): AgentConfig {
  return { ...restrict(parseAgentFiles(a.files), a.approvedServers), name: a.name, description: a.description };
}

export function restrict(cfg: AgentConfig, approved: string[]): AgentConfig {
  return {
    ...cfg,
    mcpServers: cfg.mcpServers.filter((s) => s.url && approved.includes(s.name)).map(({ name, url, allowedTools }) => ({ name, url, allowedTools })),
    subAgents: cfg.subAgents.map((s) => restrict(s, approved)),
  };
}

/** Human-readable differences, for reviewing an update. */
export function describeChanges(before: AgentConfig, after: AgentConfig): string[] {
  const out: string[] = [];
  const names = (xs: { name: string }[]) => new Set(xs.map((x) => x.name));
  const diff = (label: string, a: Set<string>, b: Set<string>) => {
    for (const x of b) if (!a.has(x)) out.push(`+ ${label} ${x}`);
    for (const x of a) if (!b.has(x)) out.push(`− ${label} ${x}`);
  };
  if (before.instructions !== after.instructions) out.push('~ instructions changed');
  if (before.model !== after.model) out.push(`~ model ${before.model ?? '(default)'} → ${after.model ?? '(default)'}`);
  diff('MCP server', names(before.mcpServers), names(after.mcpServers));
  for (const s of after.mcpServers) {
    const old = before.mcpServers.find((o) => o.name === s.name);
    if (old && old.url !== s.url) out.push(`~ MCP server ${s.name} URL ${old.url} → ${s.url}`);
  }
  diff('skill', names(before.skills), names(after.skills));
  diff('sub-agent', names(before.subAgents), names(after.subAgents));
  return out;
}
