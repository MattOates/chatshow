import { LitElement, html, nothing, type PropertyValues } from 'lit';
import type { ChatTransport, LanguageModel, ModelMessage, UIMessage } from 'ai';
import type { ContentBlock, FetchLike } from '@modelcontextprotocol/client';
import { readFiles, type AgentConfig, type AgentInput, type McpServerConfig } from './config.js';
import type { McpConnection } from './mcp.js';
import { appUri, mountApp, type BackendApps, type MountedApp } from './apps.js';
import { handleOAuthCallback, type OAuthOptions } from './auth.js';
import { isDark, resolvedTokens } from './theme.js';
import { ACCEPT, copy, md, readAttachment, renderAttachment, renderFile, renderMedia, resultText, type Attachment } from './content.js';
import { renderDialog } from './dialogs.js';
import { elementStyles } from './styles.js';
import { renderContextPanel, renderServersPanel, type ServerActions } from './panels.js';
import { ChatHost, agentName, type ContextView, type Dialog, type Item, type MenuEntry, type TurnUsage } from './host.js';
import type { CodeModeOptions } from './codemode.js';
export type { Attachment } from './content.js';

/**
 * `<chat-show>`: a browser chat host for MCP servers (tools, prompts, resources, elicitation,
 * Tasks, Apps, Skills, Events, Server Cards, file uploads) and agent configs. A view over
 * {@link ChatHost}, which the terminal component (`chatshow/tui`) renders too.
 *
 * @fires chatshow-message - after each completed turn; detail `{ messages }` (AI SDK ModelMessage[])
 * @fires chatshow-error - detail `{ error }`
 * @fires chatshow-log - host diagnostics (connection and event errors, AG-UI custom/raw events); detail `{ server, level, data }`
 * @fires chatshow-data - a custom `data-*` part arrived from your backend; detail `{ type, id, data, transient }`
 * @fires chatshow-state - an AG-UI agent's shared state changed; detail `{ state }`
 * @csspart header, agent-button, agent-menu, servers-button, context-button, sheet - the header and its menus and panels
 * @csspart messages, message, user, assistant, tool, app-frame, progress, edit-button, copy-button, retry-button - the conversation
 * @csspart composer, input, attachment, attach-button, button, dialog - the composer, buttons and dialogs
 * @slot header - replaces the title
 * @slot empty - shown before the first message
 */
export class ChatShow extends LitElement {
  static properties = {
    agent: { attribute: false },
    agentSrc: { attribute: 'agent-src' },
    chatId: { attribute: 'chat-id' },
    initialMessages: { attribute: false },
    renderData: { attribute: false },
    mcpApps: { attribute: false },
    servers: { attribute: false },
    // These forward to the host (own accessors), so they apply even before the first render.
    toolApproval: { attribute: 'tool-approval', noAccessor: true },
    placeholder: {},
    storageKey: { attribute: 'storage-key', noAccessor: true },
    aguiUrl: { attribute: 'agui-url', noAccessor: true },
    codeMode: { attribute: 'code-mode', type: Boolean, noAccessor: true },
    menu: { state: true },
    panel: { state: true },
  };

  /** Agent config (object, file map, FileList) or URL string. */
  declare agent: AgentInput | undefined;
  declare agentSrc: string | undefined;
  /** MCP servers the page provides. They belong to the default agent; an installed agent uses only its own. */
  declare servers: McpServerConfig[];
  /** The conversation's id, sent to your backend (`transport`). Changing it opens that chat, with `initialMessages`. */
  declare chatId: string | undefined;
  /** A conversation to start with, such as one your backend stored. Read at first render and when `chatId` changes. */
  declare initialMessages: UIMessage[] | undefined;
  /**
   * Draws a backend's custom `data-*` parts: return a string, a DOM node or a Lit template, or undefined for the
   * default card. Called again when a part with the same `id` changes.
   */
  declare renderData: ((part: { type: string; id?: string; data: unknown }) => unknown) | undefined;
  /** Where the MCP Apps of your backend's own tools come from. See the "Your own backend" guide. */
  declare mcpApps: BackendApps | undefined;
  declare placeholder: string;
  /** @internal */
  declare menu: { kind: '/' | '@'; entries: MenuEntry[] } | undefined;
  /** @internal */
  declare panel: 'servers' | 'context' | undefined;

  /** The state and logic behind this view: use it to drive the chat from code. */
  readonly host = new ChatHost();
  private apps = new Map<string, MountedApp>();
  /** Follow new output unless the user has scrolled up. */
  private stick = true;

  constructor() {
    super();
    this.servers = [];
    this.placeholder = 'Message…';
    this.host.addEventListener('change', () => this.requestUpdate());
    for (const t of ['message', 'error', 'log', 'state', 'data'] as const) {
      this.host.addEventListener(t, (e) => this.dispatchEvent(new CustomEvent(`chatshow-${t}`, { detail: (e as CustomEvent).detail, bubbles: true, composed: true })));
    }
  }

  /** Any AI SDK LanguageModel. Without one, the user picks a provider and key in a settings dialog. */
  get model(): LanguageModel | undefined { return this.host.model; }
  set model(v: LanguageModel | undefined) { this.host.model = v; }
  /** `always` asks before every tool call, `never` never asks, `auto` asks unless the tool is read-only. */
  get toolApproval() { return this.host.toolApproval; }
  set toolApproval(v: 'auto' | 'always' | 'never') { this.host.toolApproval = v; }
  /**
   * Prefix for what this chat keeps in localStorage: `<key>:conversation`, `<key>:active-agent`, `<key>:servers`.
   * Give each chat on a page its own key; empty keeps none of these. Installed agents, model settings,
   * OAuth tokens and running tasks are shared by every chat on the origin.
   */
  get storageKey() { return this.host.storageKey; }
  set storageKey(v: string) { this.host.storageKey = v; }
  /** Code Mode: the model writes code against a TypeScript API of its tools, run in a sandboxed iframe. `true` or `{ timeoutMs }`. */
  get codeMode() { return this.host.codeMode; }
  set codeMode(v: boolean | CodeModeOptions | undefined) { this.host.codeMode = v; this.requestUpdate(); }
  /** A remote AG-UI agent that runs the loop instead of a model. Needs the optional peer `@ag-ui/client`. */
  get aguiUrl() { return this.host.aguiUrl; }
  set aguiUrl(v: string | undefined) { this.host.aguiUrl = v || undefined; this.requestUpdate(); }
  /**
   * Your backend runs the loop instead of a model, over the AI SDK's chat protocol: any `ChatTransport`, such as
   * `new DefaultChatTransport({ api: '/api/chat' })`. See the "Your own backend" guide.
   */
  get transport(): ChatTransport<UIMessage> | undefined { return this.host.transport; }
  set transport(v: ChatTransport<UIMessage> | undefined) { this.host.transport = v; this.requestUpdate(); }
  /** Fetch used for MCP requests: point it at a CORS proxy, or add a token. */
  get fetch(): FetchLike | undefined { return this.host.fetch; }
  set fetch(v: FetchLike | undefined) { this.host.fetch = v; }
  get oauth(): OAuthOptions | undefined { return this.host.oauth; }
  set oauth(v: OAuthOptions | undefined) { this.host.oauth = v; }

  // The host's state, for code that drives the element.
  /** The embedder's agent (from `agent` / `agent-src`), if the page set one. There is no built-in agent. */
  get pageAgent(): AgentConfig | undefined { return this.host.pageAgent; }
  /** The agent in use, if any. Without one the model gets no system prompt from the host. */
  get config(): AgentConfig | undefined { return this.host.config; }
  get messages(): ModelMessage[] { return this.host.messages; }
  /** Token counts for the last turn. */
  get usage(): TurnUsage | undefined { return this.host.usage; }
  /** `none`, `page` (the embedder's `agent`), or an installed agent id. */
  get activeAgent() { return this.host.activeAgent; }
  get agents() { return this.host.agents; }
  get offers() { return this.host.offers; }
  /** @internal */ get conns(): McpConnection[] { return this.host.conns; }
  /** @internal */ get dialog(): Dialog | undefined { return this.host.dialog; }
  /** @internal */ get busy() { return this.host.busy; }
  /** @internal */ get items(): Item[] { return this.host.items; }

  connectedCallback() {
    super.connectedCallback();
    handleOAuthCallback();
    this.watchTheme();
    if (this.hasUpdated) void this.host.reconnect(); // moved in the DOM (frameworks re-parent): reconnect
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unwatchTheme?.();
    this.apps.forEach((a) => a?.destroy());
    this.apps.clear();
    this.host.dispose();
  }

  private unwatchTheme?: () => void;
  /**
   * CSS re-themes the chat by itself; apps in iframes have to be told. Pages switch themes with a class or
   * attribute on the chat or anything around it (or the system setting changes).
   */
  private watchTheme() {
    const retheme = () => { this.apps.forEach((a) => a?.refresh()); this.requestUpdate(); };
    const seen = new MutationObserver(retheme);
    for (let el: Element | null = this; el; el = el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null) {
      seen.observe(el, { attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
    }
    const system = matchMedia('(prefers-color-scheme: dark)');
    system.addEventListener('change', retheme);
    this.unwatchTheme = () => { seen.disconnect(); system.removeEventListener('change', retheme); };
  }

  protected willUpdate(changed: PropertyValues<this>) {
    const h = this.host;
    if (this.hasUpdated && changed.has('chatId') && this.chatId && this.chatId !== h.chatId) void this.openChat(this.chatId, this.initialMessages);
    if (!this.hasUpdated) {
      if (this.chatId) h.chatId = this.chatId;
      h.initialMessages = this.initialMessages;
      h.servers = this.servers;
      void h.start(this.agent ?? this.agentSrc);
    } else if (changed.has('agent') || changed.has('agentSrc')) void h.setAgent(this.agent ?? this.agentSrc);
    else if (changed.has('servers')) h.servers = this.servers;
  }

  /** Send a user message (as if typed), with optional attachments or MCP content blocks. */
  send(text: string, extra: (Attachment | ContentBlock)[] = []) { this.stick = true; return this.host.send(text, extra); }
  /** Stop the current turn. */
  stop = () => this.host.stop();
  /** Clear the conversation. */
  clear = () => {
    this.apps.forEach((a) => a?.destroy());
    this.apps.clear();
    this.host.clear();
  };
  /** Switch to another conversation, such as one your backend stored. */
  openChat(id: string, messages: UIMessage[] = []) {
    this.clear();
    return this.host.openChat(id, messages);
  }
  /** Run the last turn again (after an error). */
  retry() { return this.host.retry(); }
  /** Take back your last message: it goes back into the composer to change and send again. */
  editLast() {
    const r = this.host.editLast();
    if (!r) return;
    for (const gone of r.removed) if (gone.kind === 'tool') { this.apps.get(gone.id)?.destroy(); this.apps.delete(gone.id); }
    const ta = this.renderRoot.querySelector('textarea');
    if (ta) { ta.value = r.text; ta.focus(); }
  }
  switchAgent(id: string) { return this.host.switchAgent(id); }
  addServer(config: McpServerConfig) { return this.host.addServer(config); }
  removeServer(key: string) { return this.host.removeServer(key); }
  setServerEnabled(key: string, on: boolean) { this.host.setServerEnabled(key, on); }
  setToolEnabled(key: string, on: boolean) { this.host.setToolEnabled(key, on); }
  /** Exactly what the next model call receives. */
  context(): ContextView { return this.host.context(); }

  /** Local files (picker, paste, drop) → attachments. Text-like files go as text; images, PDFs and audio as base64. */
  async addFiles(list: FileList | File[]) {
    const chat = this.host.chatId;
    for (const f of Array.from(list)) {
      if (chat !== this.host.chatId) break;
      await this.host.loadAttachment(readAttachment(f));
    }
  }

  protected updated() {
    const log = this.renderRoot.querySelector<HTMLElement>('.messages');
    if (log && this.stick) log.scrollTop = log.scrollHeight;
    for (const pre of this.renderRoot.querySelectorAll('.msg.assistant pre')) {
      if (!pre.lastElementChild?.classList.contains('copy')) pre.insertAdjacentHTML('beforeend', '<button class="copy" part="copy-button" aria-label="Copy code">Copy</button>');
    }
    // Move focus into a newly opened dialog (keyboard + screen-reader users), and back to the composer after.
    if (this.dialog !== this.shownDialog) {
      this.shownDialog = this.dialog;
      const target = this.dialog
        ? this.renderRoot.querySelector<HTMLElement>('.dialog input, .dialog select, .dialog button.primary')
        : this.renderRoot.querySelector<HTMLElement>('textarea');
      target?.focus();
    }
    this.mountApps();
  }
  private shownDialog?: Dialog;

  // ── MCP Apps (browser only) ─────────────────────────────────────────────

  private mountApps() {
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>('.app[data-id]')) {
      const id = el.dataset.id!;
      const it = this.host.tool(id);
      if (this.apps.has(id) || !it) continue;
      // From a server this page connects to, or through the app's backend.
      const backend = it.tool.app && this.mcpApps;
      const tool = it.tool.mcpTool ?? (it.tool.app && { name: it.tool.name, inputSchema: { type: 'object' as const }, _meta: { ui: it.tool.app } });
      const from = backend || it.tool.server;
      if (!from || !tool) continue;
      this.apps.set(id, undefined as any); // reserve
      mountApp(el, from, tool, it.args, it.resultPromise ?? Promise.resolve(it.result ?? { content: [] }), {
        message: (content) => this.send(content.filter((c) => c.type === 'text').map((c: any) => c.text).join('\n'), content.filter((c) => c.type !== 'text') as ContentBlock[]),
        modelContext: (uri, content, structured) => {
          const text = [...(content ?? []).map((c: any) => c.text ?? ''), structured ? JSON.stringify(structured) : ''].filter(Boolean).join('\n');
          this.host.setAppContext(uri, text || undefined);
        },
        confirm: (title) => this.host.confirm({ title }),
        hostContext: () => ({
          theme: isDark(this) ? 'dark' : 'light',
          styles: { variables: resolvedTokens(this) }, displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'],
          locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, userAgent: navigator.userAgent, platform: 'web',
          containerDimensions: { maxHeight: 640, width: el.clientWidth || 600 },
        }),
      }).then((a) => this.apps.set(id, a), (e) => { el.textContent = `App failed to load: ${e.message}`; });
    }
  }

  // ── Composer ────────────────────────────────────────────────────────────

  private onInput(e: InputEvent) {
    const ta = e.target as HTMLTextAreaElement;
    const menu = this.host.completions(ta.value);
    this.menu = menu && { ...menu, entries: menu.entries.map((m) => ({ ...m, pick: () => { ta.value = m.pick(); this.menu = undefined; return ta.value; } })) };
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`;
  }

  private onDrop(e: DragEvent) {
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.remove('drag');
    if (e.dataTransfer?.files.length) this.addFiles(e.dataTransfer.files);
  }

  private onPaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files;
    if (files?.length) { e.preventDefault(); this.addFiles(files); }
  }

  private onKey(e: KeyboardEvent) {
    const ta = e.target as HTMLTextAreaElement;
    if (this.menu && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); this.menu.entries[0]?.pick(); return; }
    if (e.key === 'Escape') this.menu = undefined;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.submit(ta); }
  }

  private submit(ta = this.renderRoot.querySelector('textarea')!) {
    if (this.busy) return;
    this.stick = true;
    void this.host.submit(ta.value);
    ta.value = '';
    ta.style.height = 'auto';
  }

  private async pickAgent(e: Event) {
    const input = e.target as HTMLInputElement;
    if (!input.files?.length) return;
    const files = await readFiles(input.files);
    input.value = '';
    await this.host.loadFolder(files);
  }

  // ── Render ──────────────────────────────────────────────────────────────

  render() {
    const h = this.host;
    return html`
      <header part="header">
        <slot name="header">${this.renderAgentMenu()}</slot>
        <span class="spacer"></span>
        ${this.renderServersButton()}
        <button class="hbtn" part="context-button" aria-pressed=${this.panel === 'context'} @click=${() => this.togglePanel('context')}>Context</button>
        ${h.transport ? nothing : html`<button class="icon" title="Model settings" @click=${() => h.openSettings()}>⚙</button>`}
        <button class="icon" title="New chat" @click=${this.clear}>＋</button>
      </header>
      <div class="messages" part="messages" role="log" aria-live="polite"
        @scroll=${(e: Event) => { const l = e.currentTarget as HTMLElement; this.stick = l.scrollHeight - l.scrollTop - l.clientHeight < 40; }}
        @click=${(e: Event) => { const b = (e.target as HTMLElement).closest<HTMLElement>('pre > .copy'); if (b) copy(b, b.parentElement!.querySelector('code')?.textContent ?? ''); }}>
        ${h.items.length ? h.items.map((i) => this.renderItem(i)) : html`<slot name="empty"><p class="empty">${h.config?.description ?? ''}</p></slot>`}
        ${h.busy ? html`<div class="typing" aria-label="Working">●●●${h.status ? html` <span class="status" part="status" style="letter-spacing:normal">${h.status}</span>` : nothing}</div>` : nothing}
      </div>
      <div class="composer" part="composer" @drop=${this.onDrop}
        @dragover=${(e: DragEvent) => { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add('drag'); }}
        @dragleave=${(e: DragEvent) => (e.currentTarget as HTMLElement).classList.remove('drag')}>
        ${this.menu ? html`<ul class="menu" role="listbox">${this.menu.entries.map((m) => html`<li role="option" @mousedown=${(e: Event) => { e.preventDefault(); m.pick(); }}><b>${m.label}</b> <span class="muted">${m.detail}</span></li>`)}</ul>` : nothing}
        ${h.attached.length ? html`<div class="attached">${h.attached.map((a, i) => html`<span class="chip att" part="attachment">${renderAttachment(a)}
          <button class="x" aria-label="Remove ${a.name}" @click=${() => h.removeAttachment(i)}>✕</button></span>`)}</div>` : nothing}
        <label class="attach" part="attach-button" title="Attach files"><span aria-hidden="true">📎</span>
          <input type="file" multiple hidden accept=${ACCEPT} aria-label="Attach files"
            @change=${(e: Event) => { const i = e.target as HTMLInputElement; if (i.files?.length) this.addFiles(i.files).then(() => { i.value = ''; }); }} /></label>
        <textarea part="input" rows="1" aria-label="Message" placeholder=${this.placeholder}
          @input=${this.onInput} @keydown=${this.onKey} @paste=${this.onPaste}></textarea>
        ${h.busy
          ? html`<button part="button" class="send" @click=${this.stop} aria-label="Stop">■</button>`
          : html`<button part="button" class="send" aria-label="Send" @click=${() => this.submit()}>↑</button>`}
      </div>
      ${this.panel === 'servers' ? renderServersPanel(h.config && agentName(h.config), h.serverRows(), this.serverActions, isDark(this), h.cardPreview) : nothing}
      ${this.panel === 'context' ? renderContextPanel(h.context(), (k, on) => h.setToolEnabled(k, on), () => this.togglePanel()) : nothing}
      ${h.dialog ? renderDialog(h.dialog, { allowAlways: (t) => h.allowAlways(t), dark: isDark(this) }) : nothing}
    `;
  }

  private togglePanel(p?: 'servers' | 'context') { this.panel = p && this.panel !== p ? p : undefined; }

  /** Shows `used/connected`: servers the model gets tools from now, out of all connections. */
  private renderServersButton() {
    const used = this.host.usable().length;
    const total = this.conns.length;
    const attention = this.host.attention();
    const who = this.config ? `agent “${agentName(this.config)}”` : 'the model (no agent)';
    const title = `${used} of ${total} connected servers in use by ${who}`;
    return html`<button class="hbtn" part="servers-button" title=${title} aria-label="Servers: ${title}" aria-pressed=${this.panel === 'servers'} @click=${() => this.togglePanel('servers')}>
      <span class="dot ${attention ? attention.status : used ? 'ready' : 'off'}"></span>Servers ${used}/${total}</button>`;
  }

  private serverActions: ServerActions = {
    add: (url, name) => void this.host.addServerUrl(url, name),
    preview: (url) => void this.host.previewCard(url),
    remove: (key) => void this.host.removeServer(key),
    toggle: (key, on) => this.host.setServerEnabled(key, on),
    toggleTool: (key, on) => this.host.setToolEnabled(key, on),
    toggleEvent: (key, name, on) => void this.host.toggleEvent(key, name, on),
    signIn: (key) => void this.host.signIn(key),
    reviewAgent: (id) => this.host.reviewAgent(id),
    retry: (key) => void this.host.retryServer(key),
    close: () => this.togglePanel(),
  };

  /** Cache rendered data parts until their data changes, preserving mounted DOM across re-renders. */
  private drawData(i: Extract<Item, { kind: 'data' }>) {
    const key = JSON.stringify(i.data);
    let d = this.drawn.get(i);
    if (d?.key !== key || d.by !== this.renderData) this.drawn.set(i, d = { key, by: this.renderData, out: this.renderData?.({ type: i.type, id: i.id, data: i.data }) });
    return d.out;
  }
  private drawn = new WeakMap<Item, { key: string; by: unknown; out: unknown }>();

  private renderItem(i: Item) {
    const h = this.host;
    switch (i.kind) {
      case 'user': return html`<div class="msg user" part="message user">${i.text}${i.attachments ? html`<div class="files">${i.attachments.map((a) => html`<span class="chip att">${renderAttachment(a)}</span>`)}</div>` : nothing}
        ${h.canEdit && i === h.items.findLast((x) => x.kind === 'user') ? html`<button class="link edit" part="edit-button" aria-label="Edit and resend" @click=${() => this.editLast()}>Edit</button>` : nothing}</div>`;
      case 'assistant': return html`<div class="msg assistant" part="message assistant">
        ${i.reasoning ? html`<details class="reasoning"><summary>Thinking</summary>${i.reasoning}</details>` : nothing}${md(i.text)}${i.files ? html`<div class="media" part="files">${i.files.map(renderFile)}</div>` : nothing}
        ${i.text && !(h.busy && i === h.items.at(-1)) ? html`<button class="link copy-msg" part="copy-button" aria-label="Copy message" @click=${(e: Event) => copy(e.currentTarget as HTMLElement, i.text)}>Copy</button>` : nothing}</div>`;
      case 'error': return html`<div class="msg error" role="alert">${i.text}
        ${i === h.items.at(-1) && h.canRetry ? html` <button class="link" part="retry-button" @click=${() => this.retry()}>Retry</button>` : nothing}</div>`;
      case 'data': return html`<div class="tool" part="data">${this.drawData(i) ?? html`<details>
        <summary>${i.type.slice(5)}</summary><pre class="preview">${JSON.stringify(i.data, null, 2)}</pre></details>`}</div>`;
      case 'notice': return html`<div class="notice" role="status">${i.text}</div>`;
      case 'tool': {
        const uri = appUri(i.tool.mcpTool) ?? (this.mcpApps && i.tool.app?.resourceUri);
        const state = i.result ? (i.result.isError ? 'error' : 'done') : i.task ? i.task.status : 'running';
        const code = i.tool.name === 'run_code' ? String(i.args.code ?? '') : undefined;
        return html`<div class="tool ${i.parent ? 'nested' : ''}" part="tool${code !== undefined ? ' code-run' : ''}">
          <details ?open=${code !== undefined}>
            <summary><span class="dot ${state}"></span>${i.tool.mcpTool?.title ?? i.tool.mcpTool?.name ?? i.tool.name}
              ${i.tool.server ?? i.from ? html`<span class="muted">· ${i.tool.server?.name ?? i.from}</span>` : nothing}
              ${i.task && !i.result ? html`<span class="muted">· task ${i.task.status}${i.task.statusMessage ? `: ${i.task.statusMessage}` : ''}</span>
                <button class="link" @click=${(e: Event) => { e.preventDefault(); i.task!.cancel(); }}>cancel</button>` : nothing}
              ${i.progress && !i.result ? html`<span class="muted">· ${i.progress.message ?? ''} ${i.progress.total ? `${Math.round((i.progress.value / i.progress.total) * 100)}%` : i.progress.value}</span>` : nothing}</summary>
            ${code !== undefined ? html`<pre class="preview" part="code"><code>${code}</code></pre>` : html`<pre class="preview">${JSON.stringify(i.args, null, 2)}</pre>`}
            ${i.result ? html`<pre class="preview">${resultText(i.result)}</pre>` : nothing}
          </details>
          ${i.progress && !i.result ? html`<progress part="progress" value=${i.progress.total ? i.progress.value : nothing} max=${i.progress.total ?? nothing}></progress>` : nothing}
          ${uri ? html`<div class="app" data-id=${i.id}></div>` : i.result ? renderMedia(i.result) : nothing}
        </div>`;
      }
    }
  }

  private renderAgentMenu() {
    const h = this.host;
    const offers = h.offers;
    const updates = new Map(offers.filter((o) => o.status === 'update').map((o) => [o.id, o]));
    const available = offers.filter((o) => o.status === 'new');
    const onToggle = (e: ToggleEvent) => {
      if (e.newState !== 'open') return;
      const r = this.renderRoot.querySelector('.agent-btn')!.getBoundingClientRect();
      Object.assign((e.target as HTMLElement).style, { top: `${r.bottom + 4}px`, left: `${r.left}px` });
      void h.refreshOffers();
    };
    const close = () => this.renderRoot.querySelector<HTMLElement>('#agent-menu')?.hidePopover();
    return html`
      <button class="agent-btn" part="agent-button" popovertarget="agent-menu" aria-haspopup="menu">
        ${h.config ? html`<strong>${agentName(h.config)}</strong>` : html`<span class="muted">Select agent</span>`} ▾${updates.size ? html`<span class="badge" title="Updates available"></span>` : nothing}
      </button>
      <div id="agent-menu" popover part="agent-menu" role="menu" @toggle=${onToggle}>
        <div class="row"><button role="menuitemradio" aria-checked=${!h.config} class="pick" @click=${() => { close(); h.switchAgent('none'); }}>
          <span class="check">${h.config ? '' : '✓'}</span>No agent<small class="muted">Only the servers' own instructions and tools</small></button></div>
        ${h.agents.map((a) => html`<div class="row">
          <button role="menuitemradio" aria-checked=${!!h.config && a.id === h.activeAgent} class="pick" @click=${() => { close(); h.switchAgent(a.id); }}>
            <span class="check">${h.config && a.id === h.activeAgent ? '✓' : ''}</span>${a.name}
            <small class="muted">${a.agui ? html`<span class="tag" part="agui-badge">AG-UI</span> ${a.agui} · ` : ''}from ${a.source}${a.description ? ` · ${a.description}` : ''}</small></button>
          ${updates.has(a.id) ? html`<button class="link" @click=${() => { close(); h.reviewOffer(updates.get(a.id)!); }}>Update</button>` : nothing}
          ${a.id !== 'page' ? html`<button class="link" title="Remove" aria-label="Remove ${a.name}" @click=${() => h.removeAgent(a.id)}>✕</button>` : nothing}
        </div>`)}
        <label class="row load"><span class="pick">Load agent folder…<small class="muted">AGENTS.md, .agents/, ADK, Agent Format, mcp.json</small></span>
          <input type="file" webkitdirectory multiple hidden @change=${(e: Event) => { close(); this.pickAgent(e); }} /></label>
        ${available.length ? html`<h3>Offered by servers</h3>${available.map((o) => html`<div class="row">
          <span class="pick">${o.name}<small class="muted">${o.server}${o.description ? ` · ${o.description}` : ''}</small></span>
          <button class="link" @click=${() => { close(); h.reviewOffer(o); }}>Review & install</button></div>`)}` : nothing}
      </div>`;
  }

  /** @internal */
  static styles = elementStyles;
}

/** Events `<chat-show>` fires. They bubble and cross shadow roots. */
export interface ChatShowEventMap {
  /** A turn finished; `messages` is the whole conversation (AI SDK `ModelMessage`s). */
  'chatshow-message': CustomEvent<{ messages: ModelMessage[]; uiMessages: UIMessage[]; chatId: string }>;
  /** Something failed (model, server, tool, file); it is also shown in the chat. */
  'chatshow-error': CustomEvent<{ error: unknown }>;
  /** A log message from an MCP server. */
  'chatshow-log': CustomEvent<{ server: string; level: string; data: unknown }>;
  'chatshow-state': CustomEvent<{ state: unknown }>;
  /** A custom `data-*` part arrived from your backend. Transient ones aren't kept in the conversation. */
  'chatshow-data': CustomEvent<{ type: string; id?: string; data: unknown; transient: boolean }>;
}

declare global {
  interface HTMLElementTagNameMap { 'chat-show': ChatShow }
  interface HTMLElementEventMap extends ChatShowEventMap {}
}

if (!customElements.get('chat-show')) customElements.define('chat-show', ChatShow);
