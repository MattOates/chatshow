import { parse as parseYaml } from 'yaml';

/** One MCP server. Only `url` servers can run in the browser; `command` ones are kept so the UI can say so. */
export interface McpServerConfig {
  name: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  /** stdio only (Node): environment variables and working directory for `command`. */
  env?: Record<string, string>;
  cwd?: string;
  /** Only expose these tools (AGF `allowed_tools`). */
  allowedTools?: string[];
  disabled?: boolean;
  /** An already-made transport, e.g. an in-page server via `InMemoryTransport` (embedder-only, never from agent files). */
  transport?: import('@modelcontextprotocol/client').Transport;
}

export interface LocalSkill {
  name: string;
  description: string;
  /** Path (relative to the skill folder) → text. Always holds `SKILL.md`. */
  files: Record<string, string>;
}

/** The one shape every agent-config format is normalised into. */
export interface AgentConfig {
  /** From the config itself, else its folder or file name; empty when neither exists. */
  name: string;
  description?: string;
  instructions: string;
  /** `provider:model-id`, or a bare model id. */
  model?: string;
  maxSteps?: number;
  /** A remote AG-UI agent that runs the loop instead of a model (needs the optional `@ag-ui/client`). */
  agui?: { url: string; headers?: Record<string, string> };
  /** Code Mode: the model writes code against a TypeScript API of its tools instead of calling them one by one. */
  codeMode?: boolean | { timeoutMs?: number };
  mcpServers: McpServerConfig[];
  skills: LocalSkill[];
  subAgents: AgentConfig[];
  /** Formats that contributed, e.g. `['agents.md', 'mcp.json']`. */
  sources: string[];
}

/** Relative path → file text. */
export type FileMap = Record<string, string>;

export type AgentInput = string | URL | FileList | File[] | FileMap | Partial<AgentConfig>;

export interface LoadOptions {
  /** Resolves AGF `server_ref` / alias names to URLs. */
  serverRefs?: Record<string, string>;
}

export function emptyAgent(name = ''): AgentConfig {
  return { name, instructions: '', mcpServers: [], skills: [], subAgents: [], sources: [] };
}

/** Load an agent from a URL (single file), a directory picker / dropped files, a path→text map, or a plain object. */
export async function loadAgent(input: AgentInput, opts: LoadOptions = {}): Promise<AgentConfig> {
  if (typeof input === 'string' || input instanceof URL) {
    const url = new URL(input, globalThis.location?.href);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch agent config ${url}: ${res.status}`);
    const file = url.pathname.split('/').pop() || 'agent';
    const cfg = parseAgentFiles({ [file]: await res.text() }, opts);
    cfg.name ||= file.replace(/\.[^.]+$/, '');
    return cfg;
  }
  if (isFileList(input)) return parseAgentFiles(await readFiles(input), opts);
  if ('mcpServers' in input || 'instructions' in input || 'skills' in input || 'agui' in input || 'codeMode' in input) return { ...emptyAgent(), ...(input as Partial<AgentConfig>) };
  return parseAgentFiles(input as FileMap, opts);
}

/** A directory picker / dropped files as a path → text map (paths keep the picked folder's name). */
export async function readFiles(list: FileList | File[]): Promise<FileMap> {
  const files: FileMap = {};
  for (const f of Array.from(list)) files[(f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name] = await f.text();
  return files;
}

function isFileList(x: unknown): x is FileList | File[] {
  return (typeof FileList !== 'undefined' && x instanceof FileList) || (Array.isArray(x) && x.every((f) => typeof f?.text === 'function'));
}

const base = (p: string) => p.split('/').pop()!.toLowerCase();
const dir = (p: string) => p.split('/').slice(0, -1).join('/');

/** Strip the folder that all paths share (what `webkitdirectory` adds). */
function normalise(files: FileMap): FileMap {
  const paths = Object.keys(files).map((p) => p.replace(/\\/g, '/').replace(/^\.\//, ''));
  const first = paths[0]?.split('/')[0];
  const strip = paths.length > 1 && first && first !== '.agents' && paths.every((p) => p.startsWith(first + '/'));
  return Object.fromEntries(Object.entries(files).map(([, t], i) => [strip ? paths[i].slice(first.length + 1) : paths[i], t]));
}

export function frontmatter(text: string): { data: Record<string, any>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  return { data: (parseYaml(m[1]) as Record<string, any>) ?? {}, body: m[2] };
}

/**
 * Detects and merges every config format found in a set of files:
 * AGENTS.md (agents.md / agentsstandard tiers), llms.txt, `.agents/` (dotagents + agentsstandard),
 * `mcp.json` / `.mcp.json` / `mcp-settings.json`, Google ADK YAML, Agent Format `.agf.yaml`, SKILL.md folders,
 * and Agent Plugins 1.0 (`plugin.json`).
 */
export function parseAgentFiles(input: FileMap, opts: LoadOptions = {}): AgentConfig {
  const files = normalise(input);
  const agent = emptyAgent();
  // A picked folder's name is the fallback agent name.
  const paths0 = Object.keys(input).map((p) => p.replace(/\\/g, '/'));
  const folder = paths0.length > 1 && paths0.every((p) => p.split('/')[0] === paths0[0].split('/')[0]) ? paths0[0].split('/')[0] : '';
  const paths = Object.keys(files).sort((a, b) => depth(a) - depth(b));
  const instr: string[] = [];
  const add = (src: string) => agent.sources.includes(src) || agent.sources.push(src);

  // agentsstandard tier order: llms.txt, .agents/AGENTS.md, AGENTS.md, then sub-directory AGENTS.md (concatenated).
  const tier = (p: string) => (base(p) === 'llms.txt' ? 0 : p.startsWith('.agents/') ? 1 : depth(p) === 0 ? 2 : 3);
  const docs = paths.filter((p) => ['agents.md', 'llms.txt', 'system-prompt.md'].includes(base(p)) && !/(^|\/)agents\/[^/]+\//.test(p));
  for (const p of docs.sort((a, b) => tier(a) - tier(b))) {
    const { data, body } = frontmatter(files[p]);
    instr.push(body.trim());
    if (data.name) agent.name = String(data.name);
    agent.description ??= data.description;
    add(base(p) === 'llms.txt' ? 'llms.txt' : base(p) === 'system-prompt.md' ? 'dotagents' : 'agents.md');
  }

  // Agent Plugins 1.0 (agent-plugins.org): a root plugin.json names the package; skills/ and mcp.json load as usual.
  const plugin = agentPlugin(files['plugin.json']);
  if (plugin) {
    agent.name = plugin.name;
    agent.description ??= plugin.description;
    add('agent-plugins');
  }

  for (const p of paths) {
    const name = base(p);
    if (['mcp.json', '.mcp.json', 'mcp-settings.json', 'settings.json'].includes(name)) {
      const json = safeJson(files[p]);
      // A plugin's own mcp.json must declare the same spec version, or its MCP config is disabled.
      if (plugin && p === 'mcp.json' && json?.$schema !== `${PLUGINS_SCHEMA}/mcp.schema.json`) continue;
      const servers = mcpServersFromJson(json);
      if (servers.length) { agent.mcpServers.push(...servers); add(name); }
    } else if (name === 'models.json') {
      const m = safeJson(files[p]);
      agent.model ??= m?.default ?? m?.defaultModel ?? m?.presets?.[0]?.model ?? m?.models?.[0]?.id;
      add('dotagents');
    } else if (name.endsWith('.agf.yaml') || name.endsWith('.agf.yml')) {
      if (agent.sources.includes('agf')) continue; // sub-agents are loaded by reference
      mergeInto(agent, fromAgf(files, p, opts));
      instr.push(agent.instructions); agent.instructions = '';
      add('agf');
    } else if ((name === 'root_agent.yaml' || name === 'root_agent.yml') && !agent.sources.includes('adk')) {
      mergeInto(agent, fromAdk(files, p));
      instr.push(agent.instructions); agent.instructions = '';
      add('adk');
    }
  }

  // Skills: any SKILL.md / skill.md folder.
  for (const p of paths.filter((p) => base(p) === 'skill.md')) {
    const root = dir(p);
    const fm = frontmatter(files[p]).data;
    const skillFiles: Record<string, string> = {};
    for (const q of paths) if (q.startsWith(root + '/')) skillFiles[q === p ? 'SKILL.md' : q.slice(root.length + 1)] = files[q];
    if (fm.enabled === false) continue;
    agent.skills.push({ name: String(fm.name ?? fm.id ?? root.split('/').pop()), description: String(fm.description ?? ''), files: skillFiles });
    add('skills');
  }

  // dotagents sub-agents: agents/<id>/agent.md (+ config.json).
  for (const p of paths.filter((p) => /(^|\/)agents\/[^/]+\/agent\.md$/i.test(p))) {
    const { data, body } = frontmatter(files[p]);
    if (data.enabled === false) continue;
    const cfg = safeJson(files[dir(p) + '/config.json'] ?? '') ?? {};
    const disabled: string[] = cfg.toolConfig?.disabledServers ?? [];
    agent.subAgents.push({
      ...emptyAgent(String(data.name ?? data.id ?? dir(p).split('/').pop())),
      description: data.description, instructions: body.trim(),
      model: cfg.modelConfig?.model ?? cfg.modelConfig?.modelId,
      mcpServers: agent.mcpServers.filter((s) => !disabled.includes(s.name)), sources: ['dotagents'],
    });
    add('dotagents');
  }

  // Nothing recognised: treat a lone markdown/text file as the instructions.
  if (!instr.length && !agent.sources.length) {
    const p = paths.find((p) => /\.(md|txt)$/i.test(p));
    if (p) { const { data, body } = frontmatter(files[p]); instr.push(body.trim()); agent.name = data.name ?? agent.name; agent.description = data.description; add('markdown'); }
  }
  agent.instructions = instr.filter(Boolean).join('\n\n');
  agent.mcpServers = dedupe(agent.mcpServers);
  if (!agent.name && folder !== '.agents') agent.name = folder;
  return agent;
}

const depth = (p: string) => p.split('/').length - 1;

const PLUGINS_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0';

/**
 * Reads an Agent Plugins `plugin.json`. Returns undefined when the file isn't one (no agent-plugins.org
 * `$schema`), and throws when it is one but this host can't accept it, as the spec requires.
 */
function agentPlugin(text: string | undefined): { name: string; description?: string } | undefined {
  const m = text === undefined ? undefined : safeJson(text);
  if (typeof m?.$schema !== 'string' || !m.$schema.startsWith('https://agent-plugins.org/schemas/')) return undefined;
  if (m.$schema !== `${PLUGINS_SCHEMA}/plugin.schema.json`) throw new Error(`Unsupported Agent Plugins version: ${m.$schema}`);
  const name = m.name;
  if (typeof name !== 'string' || !/^[a-z0-9]([a-z0-9.-]{0,62}[a-z0-9])?$/.test(name) || /--|\.\./.test(name)) {
    throw new Error(`Invalid Agent Plugins name: ${JSON.stringify(name)}`);
  }
  return { name, description: typeof m.description === 'string' ? m.description : undefined };
}
function safeJson(t: string): any { try { return JSON.parse(t); } catch { return undefined; } }
function dedupe(s: McpServerConfig[]) { return [...new Map(s.map((x) => [x.name, x])).values()]; }
function mergeInto(a: AgentConfig, b: AgentConfig) {
  a.name = b.name || a.name; a.description ??= b.description; a.instructions = b.instructions;
  a.model ??= b.model; a.maxSteps ??= b.maxSteps;
  a.mcpServers.push(...b.mcpServers); a.subAgents.push(...b.subAgents);
}

/** `{ mcpServers: { name: {url|serverUrl|httpUrl, headers, command, args, disabled} } }` — Claude, Cursor, Gemini, Windsurf, dotagents, agentsstandard. */
export function mcpServersFromJson(json: any): McpServerConfig[] {
  const map = json?.mcpServers ?? json?.servers ?? json?.mcp?.servers;
  if (!map || typeof map !== 'object') return [];
  return Object.entries<any>(map)
    // Legacy HTTP+SSE (MCP 2024-11-05) is unsupported; exclude these servers.
    .filter(([, s]) => s?.type !== 'sse')
    .map(([name, s]) => ({
      name, url: s.url ?? s.serverUrl ?? s.httpUrl, headers: s.headers, command: s.command, args: s.args, env: s.env, cwd: s.cwd,
      disabled: s.disabled === true || s.enabled === false,
    }));
}

/** Google ADK `root_agent.yaml`. */
function fromAdk(files: FileMap, path: string, seen = new Set<string>()): AgentConfig {
  seen.add(path);
  const y = parseYaml(files[path]) ?? {};
  const agent: AgentConfig = { ...emptyAgent(y.name), description: y.description, instructions: y.instruction ?? '', model: y.model, sources: ['adk'] };
  for (const t of y.tools ?? []) {
    // ponytail: ADK support reads connection settings from YAML args only; Python toolset declarations require a separate loader.
    const a = t?.args ?? {};
    const conn = a.connection_params ?? a.streamable_http_connection_params ?? a.sse_connection_params ?? a.server_params ?? a;
    if (/mcp/i.test(t?.name ?? '') && (conn.url || conn.command)) {
      agent.mcpServers.push({ name: a.name ?? t.name, url: conn.url, headers: conn.headers, command: conn.command, args: conn.args, allowedTools: a.tool_filter });
    }
  }
  for (const s of y.sub_agents ?? []) {
    const p = s?.config_path && resolve(dir(path), s.config_path);
    if (p && files[p] && !seen.has(p)) agent.subAgents.push(fromAdk(files, p, seen));
  }
  return agent;
}

/** Agent Format `.agf.yaml` (agf.react policy). */
function fromAgf(files: FileMap, path: string, opts: LoadOptions, seen = new Set<string>()): AgentConfig {
  seen.add(path);
  const y = parseYaml(files[path]) ?? {};
  const cfg = y.execution_policy?.config ?? {};
  const agent: AgentConfig = {
    ...emptyAgent(y.metadata?.name ?? y.metadata?.id), description: y.metadata?.description,
    instructions: cfg.instructions ?? '', model: cfg.provider && cfg.model ? `${cfg.provider}:${cfg.model}` : cfg.model,
    maxSteps: cfg.max_steps, sources: ['agf'],
  };
  for (const s of y.action_space?.mcp_servers ?? []) {
    const ref = s.server_ref ?? s.alias;
    const url = opts.serverRefs?.[ref] ?? opts.serverRefs?.[s.alias] ?? (/^https?:\/\//.test(ref) ? ref : undefined);
    agent.mcpServers.push({ name: s.alias, url, allowedTools: s.allowed_tools?.map((t: any) => (typeof t === 'string' ? t : t.name)) });
  }
  for (const a of y.action_space?.local_agents ?? []) {
    const p = (a.source_type ?? 'file') === 'file' && resolve(dir(path), a.source);
    if (p && files[p] && !seen.has(p)) {
      const sub = fromAgf(files, p, opts, seen);
      agent.subAgents.push({ ...sub, name: a.alias, description: a.description ?? sub.description });
    }
  }
  return agent;
}

function resolve(from: string, rel: string): string {
  const out = from ? from.split('/') : [];
  for (const seg of rel.split('/')) seg === '..' ? out.pop() : seg !== '.' && seg && out.push(seg);
  return out.join('/');
}
