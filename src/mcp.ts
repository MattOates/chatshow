import { VERSION } from './version.js';
import {
  Client, StreamableHTTPClientTransport, UnauthorizedError,
  type CallToolResult, type ClientExtension,
  type ElicitRequestParams, type ElicitResult, type FetchLike, type Prompt, type Resource, type Tool, type Transport,
} from '@modelcontextprotocol/client';
import { SkillsClient, SKILLS_EXTENSION_ID, type Skill } from '@modelcontextprotocol/client/ext/skills';
import { z } from 'zod';
import { PopupOAuthProvider, type OAuthOptions } from './auth.js';
import type { McpServerConfig } from './config.js';
import { TASKS_EXTENSION_ID, runTask, type TaskView } from './tasks.js';
import { discoverOffers, type AgentOffer } from './registry.js';
import { fetchServerCard, type ServerCard } from './cards.js';
import { FILES_EXTENSION_ID, upload, type UploadTarget } from './files.js';
import { EVENTS_EXTENSION_ID, listEventTypes, type EventOccurrence, type EventType } from './events.js';

export const APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const APP_MIME = 'text/html;profile=mcp-app';

/** What the host (the element) does on behalf of servers. */
export interface HostHooks {
  elicit(server: string, params: ElicitRequestParams): Promise<ElicitResult>;
  /** Host diagnostics (connection, discovery and event errors); not MCP logging, which isn't supported. */
  log(server: string, level: 'error' | 'warning' | 'debug', data: unknown): void;
  changed(): void;
  fetch?: FetchLike;
  oauth?: OAuthOptions;
}

interface PushListener { event(e: EventOccurrence & { cursor?: string }): void; gap(): void; cursor(c: string): void; terminated(message: string): void }

export type ConnStatus = 'connecting' | 'ready' | 'needs-auth' | 'unsupported' | 'error' | 'disabled';

export interface CallOptions {
  signal?: AbortSignal;
  onProgress?: (p: { progress: number; total?: number; message?: string }) => void;
  onTask?: (t: TaskView) => void;
  /**
   * When set, a call that becomes a task returns at once instead of blocking the turn; the task keeps
   * running (not tied to `signal`; cancel it from its TaskView) and `done` settles with its final result.
   */
  onBackground?: (done: Promise<CallToolResult>, taskId: string) => void;
}

const ext = (id: string, settings: Record<string, any> = {}, setup?: ClientExtension['setup']): ClientExtension => ({
  id, setup: (ctx) => { ctx.capability(settings); return setup?.(ctx); },
});
const AnyResult = z.looseObject({});

/** One MCP server connection with its tools, prompts, resources and skills cached for the UI and the model. */
export class McpConnection {
  status: ConnStatus = 'connecting';
  error?: string;
  client?: Client;
  tools: Tool[] = [];
  private discoveredTools: Tool[] = [];

  /** Apply a new allowlist without reconnecting a single-use transport. */
  setAllowedTools(allowed?: string[]) {
    this.config.allowedTools = allowed?.slice();
    this.tools = allowed ? this.discoveredTools.filter((t) => allowed.includes(t.name)) : this.discoveredTools;
  }
  prompts: Prompt[] = [];
  resources: Resource[] = [];
  skills: Skill[] = [];
  /** Agent packages this server offers to install. */
  offers: AgentOffer[] = [];
  skillsClient?: SkillsClient;
  auth?: PopupOAuthProvider;
  instructions?: string;
  /** The server's self-description (Server Cards), if it publishes one. Informational only. */
  card?: ServerCard;
  private cardFetched = false;
  /** Event types the server publishes (Events extension). */
  eventTypes: EventType[] = [];
  private eventListeners = new Map<string, PushListener>();
  private subscriptionNames = new Map<unknown, string>();

  constructor(public config: McpServerConfig, readonly hooks: HostHooks) {}
  get name() { return this.config.name; }
  get supportsEvents() { return !!this.client?.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION_ID]; }
  get supportsTasks() { return !!this.client?.getServerCapabilities()?.extensions?.[TASKS_EXTENSION_ID]; }

  async connect(transport?: Transport): Promise<this> {
    const { config, hooks } = this;
    transport ??= config.transport;
    if (config.disabled) return this.set('disabled');
    if (!transport && !config.url) return this.set('unsupported', `stdio server "${config.command}" needs server mode`);
    this.set('connecting');
    if (config.url && !this.cardFetched) {
      this.cardFetched = true;
      fetchServerCard(config.url, hooks.fetch).then((c) => { this.card = c; if (c) hooks.changed(); });
    }
    const client = new Client({ name: 'chatshow', version: VERSION }, {
      versionNegotiation: { mode: 'auto' },
      capabilities: { elicitation: { form: {}, url: {} } },
      extensions: [
        ext(TASKS_EXTENSION_ID, {}, (ctx) => ctx.acceptResultType('tools/call', 'task')),
        ext(SKILLS_EXTENSION_ID),
        ext(APPS_EXTENSION_ID, { mimeTypes: [APP_MIME] }),
        ext(EVENTS_EXTENSION_ID),
        ext(FILES_EXTENSION_ID, { upload: {} }),
      ],
      listChanged: {
        tools: { onChanged: () => this.refresh() },
        prompts: { onChanged: () => this.refresh() },
        resources: { onChanged: () => this.refresh() },
      },
    });
    client.setRequestHandler('elicitation/create', (req) => hooks.elicit(this.name, req.params));
    // Events pushed on an events/stream response. Event notifications name their event; the others are
    // matched to it through the subscription id learned from the first event.
    const anyParams = { params: z.looseObject({}) };
    const subName = (p: any) => {
      const id = p?._meta?.['io.modelcontextprotocol/subscriptionId'];
      if (!this.subscriptionNames.has(id)) {
        // Before its first event a stream is known only by its request id; claim it when only one stream is unclaimed.
        const claimed = new Set(this.subscriptionNames.values());
        const open = [...this.eventListeners.keys()].filter((n) => !claimed.has(n));
        if (open.length === 1) this.subscriptionNames.set(id, open[0]);
      }
      return this.subscriptionNames.get(id);
    };
    client.setNotificationHandler('notifications/events/event', anyParams, (p: any) => {
      this.subscriptionNames.set(p._meta?.['io.modelcontextprotocol/subscriptionId'], p.name);
      this.eventListeners.get(p.name)?.event(p);
    });
    client.setNotificationHandler('notifications/events/active', anyParams, (p: any) => {
      const l = this.eventListeners.get(subName(p) ?? '');
      if (p.truncated) l?.gap();
      if (p.cursor) l?.cursor(p.cursor);
    });
    client.setNotificationHandler('notifications/events/heartbeat', anyParams, (p: any) => { if (p.cursor) this.eventListeners.get(subName(p) ?? '')?.cursor(p.cursor); });
    client.setNotificationHandler('notifications/events/terminated', anyParams, (p: any) => this.eventListeners.get(subName(p) ?? '')?.terminated(p.error?.message ?? 'Subscription ended'));
    client.onerror = (e) => hooks.log(this.name, 'error', String(e));
    this.client = client;

    try {
      if (transport) await client.connect(transport);
      else {
        this.auth ??= new PopupOAuthProvider(config.url!, hooks.oauth);
        const make = () => new StreamableHTTPClientTransport(new URL(config.url!), {
          authProvider: this.auth, fetch: hooks.fetch, requestInit: config.headers ? { headers: config.headers } : undefined,
        });
        await client.connect(make());
      }
      this.instructions = client.getInstructions();
      this.skillsClient = new SkillsClient(client);
      await this.refresh(false);
      return this.set('ready');
    } catch (e) {
      if (e instanceof UnauthorizedError || this.auth?.pendingUrl) return this.set('needs-auth');
      return this.set('error', e instanceof Error ? e.message : String(e));
    }
  }

  /** Call from a click: runs the OAuth popup, then reconnects. */
  async authorize() {
    const params = await this.auth!.authorize();
    const t = new StreamableHTTPClientTransport(new URL(this.config.url!), { authProvider: this.auth, fetch: this.hooks.fetch });
    await t.finishAuth(params);
    return this.connect();
  }

  async refresh(notify = true) {
    const c = this.client!;
    const caps = c.getServerCapabilities() ?? {};
    const [tools, prompts, resources] = await Promise.all([
      caps.tools ? c.listTools().then((r) => r.tools) : [],
      caps.prompts ? c.listPrompts().then((r) => r.prompts) : [],
      caps.resources ? c.listResources().then((r) => r.resources) : [],
    ]);
    this.discoveredTools = tools;
    this.setAllowedTools(this.config.allowedTools);
    this.prompts = prompts;
    this.resources = resources;
    this.skills = this.skillsClient?.supported ? (await this.skillsClient.list({}).catch(() => ({ skills: [] }))).skills : [];
    this.eventTypes = this.supportsEvents ? await listEventTypes(this).catch(() => []) : [];
    await this.refreshOffers();
    if (notify) this.hooks.changed();
  }

  /** Re-reads offered agent packages (called on list changes and when the agent menu opens). */
  async refreshOffers() {
    this.offers = await discoverOffers(this).catch((e) => (this.hooks.log(this.name, 'error', `agent discovery: ${e}`), []));
  }

  /** Calls a tool, following a Tasks-extension task to completion when the server returns one. */
  async callTool(name: string, args: Record<string, unknown>, opts: CallOptions = {}): Promise<CallToolResult> {
    const c = this.client!;
    const ro = { signal: opts.signal, onprogress: opts.onProgress, resetTimeoutOnProgress: true };
    if (!this.supportsTasks) return c.callTool({ name, arguments: args }, ro) as Promise<CallToolResult>;
    const r: any = await c.request({ method: 'tools/call', params: { name, arguments: args } }, AnyResult, ro);
    if (r.resultType !== 'task') return r as CallToolResult;
    if (!opts.onBackground || r.status === 'completed') return runTask(this, r, { tool: name, onUpdate: opts.onTask, signal: opts.signal });
    opts.onBackground(runTask(this, r, { tool: name, onUpdate: opts.onTask }), r.taskId);
    return { content: [{ type: 'text', text: `Started background task ${r.taskId} (${r.status}). It keeps running after this turn and its result will be posted to the conversation when it finishes; do not wait or poll for it.` }] };
  }

  /** The server's inline-file budget in bytes (Files extension); 0 means every file goes out of band. */
  get maxInlineBytes(): number { return Number((this.client?.getServerCapabilities()?.extensions?.[FILES_EXTENSION_ID] as any)?.maxInlineBytes) || 0; }

  /**
   * Calls a tool whose arguments carry `FileInput`s: when the server answers `input_required` with upload
   * targets, sends the bytes there and retries with its `requestState`, without going back to the model.
   * ponytail: no Tasks or elicitation inside this flow; add if a server needs both.
   */
  async callToolWithFiles(name: string, args: Record<string, unknown>, bytes: Map<string, Uint8Array>, opts: CallOptions = {}): Promise<CallToolResult> {
    const ro = { signal: opts.signal, onprogress: opts.onProgress, resetTimeoutOnProgress: true, allowInputRequired: true };
    let params: Record<string, unknown> = { name, arguments: args };
    for (let round = 0; round < 3; round++) {
      const r: any = await this.client!.request({ method: 'tools/call', params }, AnyResult, ro);
      // The SDK hands input_required back without its resultType; requestState marks it.
      if (r.resultType !== 'input_required' && r.requestState === undefined) return r as CallToolResult;
      const targets: UploadTarget[] | undefined = r._meta?.[FILES_EXTENSION_ID]?.uploads;
      if (!targets?.length) throw new Error('Server asked for input this host cannot give during a file upload');
      await upload(targets, bytes, this.config.url, this.hooks.fetch);
      params = { name, arguments: args, requestState: r.requestState };
    }
    throw new Error('File upload did not complete after 3 rounds');
  }

  /** Raw extension request (tasks/*, skills/*, events/*). */
  request(method: string, params: Record<string, unknown>, signal?: AbortSignal, timeout?: number): Promise<any> {
    return this.client!.request({ method, params }, AnyResult, { signal, timeout });
  }

  /** @internal Receive pushed events for one event name (one push subscription per name). Returns a remover. */
  onEvents(name: string, l: PushListener) {
    this.eventListeners.set(name, l);
    return () => { if (this.eventListeners.get(name) === l) this.eventListeners.delete(name); };
  }

  async close() { await this.client?.close().catch(() => {}); }

  private set(s: ConnStatus, error?: string) { this.status = s; this.error = error; this.hooks.changed(); return this; }
}
