/// <reference types="node" />
// <chat-show> for the terminal: an OpenTUI renderable over the same ChatHost as the web element, with
// the same parts: agent menu, Servers panel (cards, tools, events, offered agents), Context panel, model
// settings, `/` prompts and `@` resources, attachments, edit and retry, and the same dialogs. Drop it into
// any OpenTUI layout; it fills the box it's given. Keys: F2 agent, F3 servers, F4 context, F5 model,
// Ctrl+O attach, Ctrl+N new chat, ↑ edit last, Ctrl+R retry, Esc stop/close. The header is clickable too.
import {
  BoxRenderable, InputRenderable, InputRenderableEvents, MarkdownRenderable, ScrollBoxRenderable, SelectRenderable, SelectRenderableEvents,
  SyntaxStyle, TextAttributes, TextRenderable, type BoxOptions, type KeyEvent, type RenderContext, type Renderable,
} from '@opentui/core';
import type { ElicitResult } from '@modelcontextprotocol/client';
import type { ModelMessage } from 'ai';
import { nodeHost, readDir, readFileAttachment, type HostOptions } from './node.js';
import { ChatHost, STATUS, agentName, completePromptArg, installReview, type Dialog, type Item, type MenuEntry } from './host.js';
import { loadSettings, saveSettings, type ModelSettings } from './model.js';
import { resultText } from './messages.js';
import type { ServerCard } from './cards.js';

export interface TuiColors { text: string; muted: string; accent: string; user: string; error: string; ok: string; code: string; panel: string }
const COLORS: TuiColors = { text: '#e8ecf2', muted: '#8b95a5', accent: '#9db0ff', user: '#c9d3e3', error: '#ff6a52', ok: '#7bd88f', code: '#c9d3e3', panel: '#151a22' };

/** The element's properties (`model`, `aguiUrl`, `transport`, `chatId`, `initialMessages`, `agent`, `servers`, `fetch`, `toolApproval`, `storageKey`, `placeholder`) plus box layout. */
export interface ChatRenderableOptions extends HostOptions, Omit<BoxOptions, 'id'> {
  id?: string;
  placeholder?: string;
  colors?: Partial<TuiColors>;
}

/** A form field: what the terminal forms (dialogs, add server, paths) are made of. */
interface Field { key: string; label: string; kind: 'text' | 'bool' | 'choice'; value: string | boolean; options?: { value: string; title: string }[]; hint?: string; suggest?: (v: string) => Promise<string[]> }
interface Form {
  title: string;
  body?: string;
  fields: Field[];
  /** Extra keys (`y`, `n`, `a`…) for forms without text fields. */
  keys?: Record<string, () => void>;
  hints: string;
  submit(values: Record<string, string | boolean>): void;
  cancel(): void;
  /** Live text under the fields (the add form's server card). */
  extra?(): string;
}
interface Row { name: string; detail?: string; enter?(): void; space?(): void; keys?: Record<string, () => void> }

const card = (c: ServerCard) => `${c.title ?? c.name} ${c.version ?? ''}\n${c.description ?? ''}${c.websiteUrl ? `\n${c.websiteUrl}` : ''}`;
const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/**
 * The chat as an OpenTUI renderable. Emits `message` (the conversation, after each turn), `error` and `log`,
 * like the element's `chatshow-*` events. `host` is the state and logic behind it.
 */
export class ChatShowRenderable extends BoxRenderable {
  readonly host: ChatHost;
  /** Resolves once the agent is loaded and servers have connected (or failed). */
  readonly ready: Promise<void>;
  private c: TuiColors;
  private md: SyntaxStyle;
  private header: BoxRenderable;
  private agentBtn: TextRenderable;
  private serversBtn: TextRenderable;
  private log: ScrollBoxRenderable;
  private empty: TextRenderable;
  private menu: SelectRenderable;
  private chips: BoxRenderable;
  private input: InputRenderable;
  private status: TextRenderable;
  private overlay?: BoxRenderable;
  private views = new Map<Item, { r: Renderable; update(): void }>();
  private shown: Item[] = [];
  private completions?: { entries: MenuEntry[] };
  private panel?: 'agents' | 'servers' | 'context';
  private list?: { select: SelectRenderable; detail: TextRenderable; rows: Row[]; build(): Row[] };
  private form?: { spec: Form; focus: number; inputs: (InputRenderable | TextRenderable)[]; extra?: TextRenderable; suggest?: TextRenderable };
  /** The dialog the form shows, so a new one replaces it. */
  private formFor?: Dialog;
  private onKey = (k: KeyEvent) => this.key(k);

  constructor(ctx: RenderContext, o: ChatRenderableOptions) {
    const { model, aguiUrl, transport, chatId, initialMessages, codeMode, agent, servers, fetch, toolApproval, storageKey, placeholder, colors, ...box } = o;
    super(ctx, { flexDirection: 'column', width: '100%', height: '100%', ...box });
    const c = (this.c = { ...COLORS, ...colors });
    this.host = nodeHost({ model, aguiUrl, transport, chatId, initialMessages, codeMode, servers, fetch, toolApproval, storageKey });
    this.md = SyntaxStyle.fromStyles({
      default: { fg: c.text }, 'markup.heading': { fg: c.accent, bold: true }, 'markup.strong': { bold: true }, 'markup.italic': { italic: true },
      'markup.raw': { fg: c.code }, 'markup.raw.block': { fg: c.code }, 'markup.link.label': { fg: c.accent, underline: true }, 'markup.link.url': { fg: c.muted },
      'markup.list': { fg: c.muted }, 'markup.quote': { fg: c.muted, italic: true }, 'markup.strikethrough': { strikethrough: true },
    }, ctx.nativeScene);

    // Header: agent ▾ · Servers u/t · Context · ⚙ · ＋, like the element's.
    this.header = new BoxRenderable(ctx, { flexDirection: 'row', height: 1, flexShrink: 0, gap: 2 });
    this.agentBtn = this.button('Select agent ▾', () => this.open('agents'));
    this.serversBtn = this.button('Servers', () => this.open('servers'));
    this.header.add(this.agentBtn);
    this.header.add(new BoxRenderable(ctx, { flexGrow: 1 }));
    this.header.add(this.serversBtn);
    this.header.add(this.button('Context', () => this.open('context')));
    if (!transport) this.header.add(this.button('⚙', () => void this.host.openSettings()));
    this.header.add(this.button('＋', () => this.host.clear()));

    this.log = new ScrollBoxRenderable(ctx, { flexGrow: 1, flexBasis: 0, minHeight: 0, stickyScroll: true, stickyStart: 'bottom', contentOptions: { gap: 1, paddingTop: 1 } });
    this.empty = new TextRenderable(ctx, { content: '', fg: c.muted });
    this.log.add(this.empty);
    this.menu = new SelectRenderable(ctx, { height: 0, flexShrink: 0, visible: false, showDescription: false, backgroundColor: c.panel, textColor: c.text, selectedBackgroundColor: c.accent, selectedTextColor: '#000000', focusedBackgroundColor: c.panel });
    this.chips = new BoxRenderable(ctx, { flexDirection: 'row', gap: 2, height: 0, flexShrink: 0, visible: false });
    this.input = new InputRenderable(ctx, { placeholder: placeholder ?? 'Message…', width: '100%', flexShrink: 0, textColor: c.text, placeholderColor: c.muted });
    this.status = new TextRenderable(ctx, { content: '', fg: c.muted, flexShrink: 0, height: 1 });
    for (const r of [this.header, this.log, this.menu, this.chips, this.input, this.status]) this.add(r);

    this.input.on(InputRenderableEvents.INPUT, (v: string) => this.typed(v));
    this.input.on(InputRenderableEvents.ENTER, (v: string) => this.submit(v));
    this.input.focus();
    ctx.keyInput.on('keypress', this.onKey);
    this.host.addEventListener('change', () => this.sync());
    this.host.addEventListener('message', (e) => this.emit('message', (e as CustomEvent).detail.messages));
    this.host.addEventListener('error', (e) => this.emit('error', (e as CustomEvent).detail.error));
    this.host.addEventListener('log', (e) => this.emit('log', (e as CustomEvent).detail));
    this.ready = this.host.start(agent);
    this.sync();
  }

  // The element's methods.
  /** Send a message as if typed, with optional attachments. Resolves when the turn ends. */
  send(text: string, extra?: Parameters<ChatHost['send']>[1]) { return this.host.send(text, extra); }
  stop() { this.host.stop(); }
  clear() { this.host.clear(); }
  retry() { return this.host.retry(); }
  switchAgent(id: string) { return this.host.switchAgent(id); }
  get messages(): ModelMessage[] { return this.host.messages; }

  /** Attach a file from disk (Ctrl+O asks for a path). */
  async attachFile(path: string) {
    try { this.host.addAttachment(await readFileAttachment(path)); } catch (e) { this.host.fail(e); }
  }

  private button(label: string, onClick: () => void) {
    return new TextRenderable(this.ctx, { content: label, fg: this.c.accent, flexShrink: 0, onMouseDown: (e) => { e.stopPropagation(); onClick(); } });
  }

  // ── Render ──────────────────────────────────────────────────────────────

  private sync() {
    const h = this.host;
    const c = this.c;
    const updates = h.offers.some((o) => o.status === 'update');
    this.agentBtn.content = `${h.config ? agentName(h.config) : 'Select agent'} ▾${updates ? ' •' : ''}`;
    this.agentBtn.attributes = h.config ? TextAttributes.BOLD : TextAttributes.NONE;
    const used = h.usable().length;
    const attention = h.attention();
    this.serversBtn.content = `● Servers ${used}/${h.conns.length}`;
    this.serversBtn.fg = attention ? c.error : used ? c.ok : c.muted;
    this.empty.content = h.items.length ? '' : (h.config?.description ?? '');

    // Conversation: keep views for items that stayed; rebuild from the first change (clear, edit).
    let i = 0;
    while (i < this.shown.length && this.shown[i] === h.items[i]) i++;
    for (const gone of this.shown.slice(i)) { this.views.get(gone)?.r.destroyRecursively(); this.views.delete(gone); }
    for (const it of h.items.slice(i)) { const v = this.view(it); this.views.set(it, v); this.log.add(v.r); }
    this.shown = [...h.items];
    for (const v of this.views.values()) v.update();

    // Composer.
    this.chips.getChildren().forEach((x) => x.destroyRecursively());
    h.attached.forEach((a, j) => this.chips.add(new TextRenderable(this.ctx, { content: `📎 ${a.name} ✕`, fg: c.accent, onMouseDown: () => h.removeAttachment(j) })));
    this.chips.visible = h.attached.length > 0;
    this.chips.height = h.attached.length ? 1 : 0;
    this.status.content = h.busy ? `●●● ${h.status ?? 'Working'} · Esc stops`
      : 'F2 agent · F3 servers · F4 context · F5 model · ^O attach · ^N new chat' + (h.canEdit ? ' · ↑ edit' : '') + (h.canRetry ? ' · ^R retry' : '');

    // Overlays: a dialog wins over panels and forms.
    if (h.dialog && h.dialog !== this.formFor) this.showDialog(h.dialog);
    else if (!h.dialog && this.formFor) this.close();
    else if (this.list) this.refreshList();
    if (this.form?.extra) this.form.extra.content = this.form.spec.extra?.() ?? '';
    this.requestRender();
  }

  private view(i: Item): { r: Renderable; update(): void } {
    const c = this.c;
    const text = (content: string, fg: string, attributes = TextAttributes.NONE) => new TextRenderable(this.ctx, { content, fg, attributes });
    switch (i.kind) {
      case 'user': {
        const r = text(`› ${i.text}${i.attachments?.length ? `\n  ${i.attachments.map((a) => `📎 ${a.name}`).join('  ')}` : ''}`, c.user, TextAttributes.BOLD);
        return { r, update: () => {} };
      }
      case 'assistant': {
        const box = new BoxRenderable(this.ctx, { flexDirection: 'column' });
        const thinking = text('', c.muted, TextAttributes.DIM | TextAttributes.ITALIC);
        const md = new MarkdownRenderable(this.ctx, { content: '', syntaxStyle: this.md, fg: c.text, streaming: true });
        box.add(thinking);
        box.add(md);
        return {
          r: box, update: () => {
            const reasoning = i.reasoning ? `Thinking: ${i.reasoning.length > 400 ? `…${i.reasoning.slice(-400)}` : i.reasoning}` : '';
            if (thinking.plainText !== reasoning) thinking.content = reasoning;
            thinking.visible = !!reasoning;
            const content = [i.text, ...(i.files ?? []).map((f) => `📎 ${f.name}${f.url ? ` ${f.url}` : ''}`)].filter(Boolean).join('\n\n');
            if (md.content !== content) md.content = content;
            const live = this.host.busy && i === this.host.items.at(-1);
            if (md.streaming !== live) md.streaming = live;
          },
        };
      }
      case 'tool': {
        let open = false;
        const r = new TextRenderable(this.ctx, { content: '', fg: c.muted, onMouseDown: () => { open = !open; this.sync(); } });
        return {
          r, update: () => {
            const state = i.result ? (i.result.isError ? 'error' : 'done') : i.task ? i.task.status : 'running';
            const dot = state === 'done' ? '⏺' : state === 'error' || state === 'failed' ? '✗' : '◌';
            const name = i.tool.mcpTool?.title ?? i.tool.mcpTool?.name ?? i.tool.name;
            const from = i.tool.server?.name ?? i.from;
            const task = i.task && !i.result ? ` · task ${i.task.status}${i.task.statusMessage ? `: ${i.task.statusMessage}` : ''}` : '';
            const p = i.progress && !i.result ? ` · ${i.progress.message ?? ''} ${i.progress.total ? `${Math.round((i.progress.value / i.progress.total) * 100)}%` : i.progress.value}` : '';
            const out = i.result ? resultText(i.result) : '';
            const code = i.tool.name === 'run_code' ? String(i.args.code ?? '') : undefined;
            const args = code ?? JSON.stringify(i.args, null, 2);
            const body = open ? `\n  ${args.replace(/\n/g, '\n  ')}${out ? `\n  ${out.replace(/\n/g, '\n  ')}` : ''}`
              : out ? `\n  ${out.split('\n').slice(0, 3).join('\n  ')}${out.split('\n').length > 3 ? ' …' : ''}` : '';
            const lines = code?.split('\n').length ?? 0;
            r.content = `${i.parent ? '  ↳ ' : ''}${dot} ${name}${from ? ` · ${from}` : ''}${code !== undefined && !open ? ` · ${lines} line${lines === 1 ? '' : 's'} of code (click to show)` : ''}${task}${p}${body.replace(/\n/g, i.parent ? '\n    ' : '\n')}`;
            r.fg = state === 'error' || state === 'failed' ? c.error : c.muted;
          },
        };
      }
      case 'error': {
        const r = text('', c.error);
        return { r, update: () => { r.content = `! ${i.text}${i === this.host.items.at(-1) && this.host.canRetry ? '  (Ctrl+R retries)' : ''}`; } };
      }
      case 'data': {
        const r = text('', c.muted);
        return { r, update: () => { r.content = `${i.type.slice(5)}: ${JSON.stringify(i.data)}`; } };
      }
      case 'notice': return { r: text(`— ${i.text} —`, c.muted, TextAttributes.ITALIC), update: () => {} };
    }
  }

  // ── Composer ────────────────────────────────────────────────────────────

  private typed(v: string) {
    this.completions = this.host.completions(v);
    const n = this.completions?.entries.length ?? 0;
    this.menu.options = (this.completions?.entries ?? []).map((m) => ({ name: `${m.label}  ${m.detail ?? ''}`, description: '' }));
    this.menu.visible = n > 0;
    this.menu.height = Math.min(n, 6);
    if (n) this.menu.setSelectedIndex(0);
  }

  private pick() {
    const m = this.completions?.entries[this.menu.getSelectedIndex()];
    if (!m) return;
    this.input.value = m.pick();
    this.typed(this.input.value);
  }

  private submit(v: string) {
    if (this.host.busy) return;
    this.input.value = '';
    this.typed('');
    void this.host.submit(v);
  }

  // ── Keys ────────────────────────────────────────────────────────────────

  private key(k: KeyEvent) {
    const h = this.host;
    const take = (fn: () => void) => { k.preventDefault(); fn(); };
    if (this.form) return this.formKey(k, take);
    if (this.list) {
      const row = this.list.rows[this.list.select.getSelectedIndex()];
      if (k.name === 'escape') return take(() => this.close());
      if (k.name === 'space' && row?.space) return take(row.space);
      if (row?.keys?.[k.name]) return take(row.keys[k.name]);
      return; // arrows and Enter go to the focused list
    }
    if (this.completions && ['up', 'down', 'tab', 'return', 'enter', 'escape'].includes(k.name)) {
      return take(() => {
        if (k.name === 'up') this.menu.moveUp();
        else if (k.name === 'down') this.menu.moveDown();
        else if (k.name === 'escape') this.typed('');
        else this.pick();
      });
    }
    if (k.name === 'f2') return take(() => this.open('agents'));
    if (k.name === 'f3') return take(() => this.open('servers'));
    if (k.name === 'f4') return take(() => this.open('context'));
    if (k.name === 'f5' && !h.transport) return take(() => void h.openSettings());
    if (k.ctrl && k.name === 'n') return take(() => h.clear());
    if (k.ctrl && k.name === 'r' && h.canRetry) return take(() => void h.retry());
    if (k.ctrl && k.name === 'o') return take(() => this.showForm(this.pathForm('Attach a file', (p) => this.attachFile(p))));
    if (k.name === 'escape' && h.busy) return take(() => h.stop());
    if (k.name === 'up' && !this.input.value && h.canEdit) return take(() => { const r = h.editLast(); if (r) this.input.value = r.text; });
    if (k.name === 'backspace' && !this.input.value && h.attached.length) return take(() => h.removeAttachment(h.attached.length - 1));
  }

  private formKey(k: KeyEvent, take: (fn: () => void) => void) {
    const f = this.form!;
    const field = f.spec.fields[f.focus];
    if (k.name === 'escape') return take(() => f.spec.cancel());
    if (k.name === 'return' || k.name === 'enter') return take(() => f.spec.submit(this.values()));
    if (k.name === 'down' || (k.name === 'tab' && !k.shift && !f.suggest?.plainText)) return take(() => this.focusField(f.focus + 1));
    if (k.name === 'up' || (k.name === 'tab' && k.shift)) return take(() => this.focusField(f.focus - 1));
    if (k.name === 'tab' && field?.suggest) return take(() => { (f.inputs[f.focus] as InputRenderable).value = f.suggest!.plainText.split('  ')[0].replace(/^Suggestions: /, ''); });
    if (field?.kind === 'bool' && k.name === 'space') return take(() => { field.value = !field.value; this.drawField(f.focus); });
    if (field?.kind === 'choice' && (k.name === 'left' || k.name === 'right')) return take(() => {
      const o = field.options!;
      field.value = o[(o.findIndex((x) => x.value === field.value) + (k.name === 'left' ? o.length - 1 : 1)) % o.length].value;
      this.drawField(f.focus);
    });
    if (!f.spec.fields.some((x) => x.kind === 'text') && f.spec.keys?.[k.name]) return take(f.spec.keys[k.name]);
    if (field?.kind !== 'text') k.preventDefault(); // keep keystrokes out of the composer behind the form
  }

  // ── Overlays ────────────────────────────────────────────────────────────

  private frame(title: string) {
    this.close(false);
    this.overlay = new BoxRenderable(this.ctx, {
      position: 'absolute', top: 1, left: 2, right: 2, bottom: 2, zIndex: 100, border: true, borderStyle: 'rounded', borderColor: this.c.accent,
      title: ` ${title} `, backgroundColor: this.c.panel, flexDirection: 'column', padding: 1, gap: 1, shouldFill: true,
    });
    this.add(this.overlay);
    return this.overlay;
  }

  private close(refocus = true) {
    this.overlay?.destroyRecursively();
    this.overlay = this.list = this.form = this.panel = undefined;
    this.formFor = undefined;
    if (refocus) { this.input.focus(); this.requestRender(); }
  }

  /** Agent menu, Servers panel or Context panel, as a list with a detail pane; again to close. */
  private open(p: 'agents' | 'servers' | 'context') {
    if (this.host.dialog) return;
    if (this.panel === p) return this.close();
    const titles = { agents: 'Agent', servers: 'MCP servers', context: 'Context' };
    const box = this.frame(titles[p]);
    this.panel = p;
    const select = new SelectRenderable(this.ctx, { flexGrow: 1, minHeight: 3, showDescription: false, wrapSelection: true, backgroundColor: this.c.panel, focusedBackgroundColor: this.c.panel, textColor: this.c.text, selectedBackgroundColor: this.c.accent, selectedTextColor: '#000000' });
    const detail = new TextRenderable(this.ctx, { content: '', fg: this.c.muted, flexShrink: 0, maxHeight: 12 });
    const hints = new TextRenderable(this.ctx, { content: { agents: 'Enter choose · u update · x remove · Esc close', servers: 'Enter open/add · Space on/off · x remove · r retry · Esc close', context: 'Space tool on/off · Esc close' }[p], fg: this.c.muted, flexShrink: 0 });
    box.add(select);
    box.add(detail);
    box.add(hints);
    const build = { agents: () => this.agentRows(), servers: () => this.serverRows(), context: () => this.contextRows() }[p];
    this.list = { select, detail, rows: [], build };
    select.on(SelectRenderableEvents.SELECTION_CHANGED, () => this.showDetail());
    select.on(SelectRenderableEvents.ITEM_SELECTED, () => this.list?.rows[select.getSelectedIndex()]?.enter?.());
    select.focus();
    this.refreshList();
    if (p === 'agents') void this.host.refreshOffers();
  }

  private refreshList() {
    const l = this.list!;
    const at = l.select.getSelectedIndex();
    l.rows = l.build();
    l.select.options = l.rows.map((r) => ({ name: r.name, description: '' }));
    l.select.setSelectedIndex(Math.max(0, Math.min(at, l.rows.length - 1)));
    this.showDetail();
  }

  private showDetail() {
    const l = this.list;
    if (l) l.detail.content = l.rows[l.select.getSelectedIndex()]?.detail ?? '';
  }

  private agentRows(): Row[] {
    const h = this.host;
    const updates = new Map(h.offers.filter((o) => o.status === 'update').map((o) => [o.id, o]));
    const tick = (on: boolean) => (on ? '✓ ' : '  ');
    const done = (fn: () => unknown) => () => { this.close(); void fn(); };
    return [
      { name: `${tick(!h.config)}No agent`, detail: "Only the servers' own instructions and tools", enter: done(() => h.switchAgent('none')) },
      ...h.agents.map((a) => ({
        name: `${tick(!!h.config && a.id === h.activeAgent)}${a.name}${updates.has(a.id) ? '  • update' : ''}`,
        detail: `${a.agui ? `AG-UI ${a.agui} · ` : ''}from ${a.source}${a.description ? ` · ${a.description}` : ''}`,
        enter: done(() => h.switchAgent(a.id)),
        keys: {
          ...(updates.has(a.id) ? { u: done(() => h.reviewOffer(updates.get(a.id)!)) } : {}),
          ...(a.id !== 'page' ? { x: () => void h.removeAgent(a.id) } : {}),
        },
      })),
      { name: '  Load agent folder…', detail: 'AGENTS.md, .agents/, plugin.json, ADK, Agent Format, mcp.json', enter: () => this.showForm(this.pathForm('Load agent folder', async (p) => h.loadFolder(await readDir(p)))) },
      ...h.offers.filter((o) => o.status === 'new').map((o) => ({
        name: `  ${o.name}  (offered by ${o.server})`, detail: `${o.description ?? ''}\nEnter reviews and installs.`, enter: done(() => h.reviewOffer(o)),
      })),
    ];
  }

  private serverRows(): Row[] {
    const h = this.host;
    const agent = h.config ? `Agent “${agentName(h.config)}”` : 'With no agent selected, the model';
    const rows: Row[] = [{
      name: '+ Add server…', detail: `${agent} gets tools, prompts, resources and skills from servers in use that are switched on.`,
      enter: () => this.showForm(this.addServerForm()),
    }];
    if (!h.conns.length) rows.push({ name: '  No servers yet.' });
    for (const r of h.serverRows()) {
      const keys: Record<string, () => void> = {};
      if (r.removable) keys.x = () => void h.removeServer(r.key);
      if (r.status === 'error') keys.r = () => void h.retryServer(r.key);
      const counts = r.status === 'ready' ? `\n${r.tools.length} tools · ${r.prompts.length} prompts · ${r.resources.length} resources · ${r.skills.length} skills · ${r.agents.length} agents${r.events.length ? ` · ${r.events.length} events` : ''}${r.extensions.length ? ` · ${r.extensions.join(', ')}` : ''}` : '';
      rows.push({
        name: `${r.enabled ? '●' : '○'} ${r.name}  [${r.enabled ? 'on' : 'off'}] ${r.inUse ? 'in use' : 'not used by this agent'} · ${r.origins.join(', ')}${r.status === 'ready' ? '' : ` · ${STATUS[r.status]}`}`,
        detail: `${r.card ? `${card(r.card)}\n` : ''}${r.url ?? 'in-process transport'} · ${STATUS[r.status]}${r.error && r.status !== 'ready' ? `\n${r.error}` : ''}${r.status === 'needs-auth' ? '\nSign-in opens a browser: use the web component for this server.' : ''}${counts}${r.instructions ? `\nInstructions: ${r.instructions}` : ''}`,
        space: () => h.setServerEnabled(r.key, !r.enabled),
        keys,
      });
      for (const t of r.tools) rows.push({ name: `    [${t.on ? 'x' : ' '}] ${t.title ?? t.name}`, detail: t.description, space: () => h.setToolEnabled(t.key, !t.on) });
      if (r.prompts.length) rows.push({ name: `    Prompts: ${r.prompts.map((p) => `/${p}`).join(' ')}` });
      if (r.resources.length) rows.push({ name: `    Resources: ${r.resources.length}`, detail: r.resources.join('\n') });
      if (r.skills.length) rows.push({ name: `    Skills: ${r.skills.join(', ')}` });
      for (const a of r.agents) rows.push({
        name: `    Agent ${a.name}  ${a.status === 'installed' ? '(installed)' : a.status === 'update' ? '· Enter reviews update' : '· Enter reviews & installs'}`,
        detail: a.description, enter: a.status === 'installed' ? undefined : () => { this.close(); h.reviewAgent(a.id); },
      });
      for (const e of r.events) rows.push({
        name: `    [${e.on ? 'x' : ' '}] event ${e.title ?? e.name}${e.webhookOnly ? ' (webhook only)' : ''}`,
        detail: `${e.description ?? ''}\nEach one starts a turn for the agent.${e.webhookOnly ? ' Webhook only: needs a backend.' : ''}`,
        space: e.webhookOnly ? undefined : () => void h.toggleEvent(r.key, e.name, !e.on),
      });
    }
    return rows;
  }

  private contextRows(): Row[] {
    const v = this.host.context();
    const on = v.tools.filter((t) => t.on).length;
    const usage = v.usage ? `Conversation now about ${tokens(v.usage.context)} tokens. Last turn: ${tokens(v.usage.input)} in${v.usage.cached ? ` (${tokens(v.usage.cached)} cached)` : ''} · ${tokens(v.usage.output)} out · ${v.usage.calls} model call${v.usage.calls === 1 ? '' : 's'}` : 'Token counts are shown after the first reply.';
    return [
      ...(v.code ? [{ name: `Code Mode · the model gets run_code and this API (${v.code.length} chars)`, detail: v.code }] : []),
      ...(v.agui ? [{ name: `AG-UI agent ${v.agui.url} · shared state`, detail: JSON.stringify(v.agui.state ?? {}, null, 2) }] : []),
      ...(v.backend ? [{ name: 'Your backend runs the chat', detail: `Its own instructions and tools are not shown here. Below is what this app sends it. Chat id ${v.backend.chatId}` }] : []),
      { name: `What the next model call receives ${v.agent ? `for agent “${v.agent}”` : 'with no agent selected'} · ${v.messages} messages`, detail: usage },
      { name: `System prompt · ${v.system.length} characters`, detail: v.sections.length ? undefined : 'None: no agent instructions, server instructions or skills.' },
      ...v.sections.map((s) => ({ name: `    ${s.label} · ${s.text.length} chars`, detail: s.text })),
      { name: `Tools · ${on} of ${v.tools.length} on` },
      ...v.tools.map((t) => ({ name: `    [${t.on ? 'x' : ' '}] ${t.tool.name}  ${t.server ?? 'built-in'}`, detail: t.tool.description, space: () => this.host.setToolEnabled(t.key, !t.on) })),
      ...(v.skills.length ? [{ name: 'Skills · names and descriptions only, until loaded' }, ...v.skills.map((s) => ({ name: `    ${s.name} · ${s.source}`, detail: s.description }))] : []),
    ];
  }

  // ── Forms ───────────────────────────────────────────────────────────────

  private showForm(spec: Form) {
    const box = this.frame(spec.title);
    const c = this.c;
    if (spec.body) box.add(new TextRenderable(this.ctx, { content: spec.body, fg: c.text, flexShrink: 1 }));
    const inputs = spec.fields.map((f) => {
      const row = new BoxRenderable(this.ctx, { flexDirection: 'column', flexShrink: 0 });
      row.add(new TextRenderable(this.ctx, { content: f.label, fg: c.muted }));
      const control = f.kind === 'text'
        ? new InputRenderable(this.ctx, { value: String(f.value ?? ''), width: '100%', textColor: c.text, backgroundColor: '#222a36', focusedBackgroundColor: '#2c3646' })
        : new TextRenderable(this.ctx, { content: '', fg: c.text });
      row.add(control);
      if (f.hint) row.add(new TextRenderable(this.ctx, { content: f.hint, fg: c.muted, attributes: TextAttributes.DIM }));
      box.add(row);
      return control;
    });
    const extra = spec.extra ? new TextRenderable(this.ctx, { content: spec.extra(), fg: c.muted }) : undefined;
    if (extra) box.add(extra);
    const suggest = spec.fields.some((f) => f.suggest) ? new TextRenderable(this.ctx, { content: '', fg: c.accent }) : undefined;
    if (suggest) box.add(suggest);
    box.add(new TextRenderable(this.ctx, { content: spec.hints, fg: c.muted, flexShrink: 0 }));
    this.form = { spec, focus: 0, inputs, extra, suggest };
    spec.fields.forEach((f, i) => {
      this.drawField(i);
      const input = inputs[i];
      if (input instanceof InputRenderable) input.on(InputRenderableEvents.INPUT, async (v: string) => {
        f.value = v;
        if (f.suggest && suggest) { const s = await f.suggest(v); suggest.content = s.length ? `Suggestions: ${s.slice(0, 5).join('  ')}` : ''; }
        if (spec.extra && extra) extra.content = spec.extra();
      });
    });
    this.input.blur();
    this.focusField(0);
  }

  private focusField(i: number) {
    const f = this.form!;
    if (!f.inputs.length) return;
    f.focus = (i + f.inputs.length) % f.inputs.length;
    f.inputs.forEach((x, j) => (x instanceof InputRenderable ? (j === f.focus ? x.focus() : x.blur()) : this.drawField(j)));
    if (f.suggest) f.suggest.content = '';
  }

  private drawField(i: number) {
    const f = this.form!;
    const field = f.spec.fields[i];
    const ctl = f.inputs[i];
    if (!(ctl instanceof TextRenderable)) return;
    const mark = i === f.focus ? '› ' : '  ';
    ctl.content = field.kind === 'bool' ? `${mark}[${field.value ? 'x' : ' '}]  (Space toggles)`
      : `${mark}‹ ${field.options!.find((o) => o.value === field.value)?.title ?? '—'} ›  (←/→ change)`;
    ctl.fg = i === f.focus ? this.c.accent : this.c.text;
  }

  private values() {
    const f = this.form!;
    return Object.fromEntries(f.spec.fields.map((x, i) => [x.key, x.kind === 'text' ? (f.inputs[i] as InputRenderable).value : x.value]));
  }

  private pathForm(title: string, run: (path: string) => unknown): Form {
    return {
      title, fields: [{ key: 'path', label: 'Path', kind: 'text', value: '' }], hints: 'Enter ok · Esc cancel',
      submit: (v) => { this.close(); if (String(v.path).trim()) void Promise.resolve(run(String(v.path).trim())).catch((e) => this.host.fail(e)); },
      cancel: () => this.close(),
    };
  }

  private addServerForm(): Form {
    const h = this.host;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = '';
    return {
      title: 'Add a server',
      fields: [
        { key: 'url', label: 'Server URL', kind: 'text', value: '', hint: 'https://example.com/mcp' },
        { key: 'name', label: 'Name (optional)', kind: 'text', value: '' },
      ],
      hints: 'Enter add · ↑/↓ field · Esc cancel',
      extra: () => {
        const url = String(this.form?.spec.fields[0].value ?? '').trim();
        if (url !== last) { last = url; clearTimeout(timer); timer = setTimeout(() => void h.previewCard(url), 400); }
        const p = h.cardPreview;
        return p === 'loading' ? 'Looking for a server card…' : p ? `${card(p)}\nThe server's own description, from its server card.` : p === null ? "This server doesn't publish a server card." : '';
      },
      submit: (v) => { clearTimeout(timer); this.close(); if (String(v.url).trim()) void h.addServerUrl(String(v.url).trim(), String(v.name).trim() || undefined); },
      cancel: () => { clearTimeout(timer); h.cardPreview = undefined; this.close(); },
    };
  }

  /** Each host dialog as a form; answering resolves it and the host moves on to the next one. */
  private showDialog(d: Dialog) {
    const h = this.host;
    const form = ((): Form => {
      switch (d.kind) {
        case 'confirm': {
          const always = d.allowAlways ? () => { h.allowAlways(d.allowAlways!); d.resolve(true); } : undefined;
          return {
            title: d.title, body: [d.text, ...(d.list ?? []).map((x) => `  · ${x}`), d.note, d.preview].filter(Boolean).join('\n'),
            fields: [], hints: `y / Enter allow · n / Esc deny${always ? ' · a always allow' : ''}`,
            keys: { y: () => d.resolve(true), n: () => d.resolve(false), ...(always ? { a: always } : {}) },
            submit: () => d.resolve(true), cancel: () => d.resolve(false),
          };
        }
        case 'elicit': {
          const p = d.params as any;
          if (p.mode === 'url') return {
            title: `${d.server} asks you to open a page`, body: `${p.message}\n\n${p.url}\n\nOpen it in your browser, then confirm.`, fields: [],
            hints: 'y / Enter opened it · n / Esc decline', keys: { y: () => d.resolve({ action: 'accept' }), n: () => d.resolve({ action: 'decline' }) },
            submit: () => d.resolve({ action: 'accept' }), cancel: () => d.resolve({ action: 'decline' }),
          };
          const schema = p.requestedSchema ?? { properties: {} };
          const fields = Object.entries<any>(schema.properties).flatMap(([k, s]): Field[] => {
            const label = `${s.title ?? k}${schema.required?.includes(k) ? ' *' : ''}`;
            const options = s.oneOf?.map((o: any) => ({ value: o.const, title: o.title ?? o.const })) ?? s.enum?.map((v: string, i: number) => ({ value: v, title: s.enumNames?.[i] ?? v }));
            const items = s.items?.anyOf?.map((o: any) => ({ value: o.const, title: o.title ?? o.const })) ?? s.items?.enum?.map((v: string) => ({ value: v, title: v }));
            if (s.type === 'boolean') return [{ key: k, label, kind: 'bool', value: s.default === true, hint: s.description }];
            if (s.type === 'array' && items) return items.map((o: any) => ({ key: `${k}\0${o.value}`, label: `${label}: ${o.title}`, kind: 'bool', value: !!s.default?.includes(o.value) }));
            if (options) return [{ key: k, label, kind: 'choice', value: s.default ?? (schema.required?.includes(k) ? options[0].value : ''), options: schema.required?.includes(k) ? options : [{ value: '', title: '—' }, ...options], hint: s.description }];
            return [{ key: k, label, kind: 'text', value: s.default != null ? String(s.default) : '', hint: s.description }];
          });
          return {
            title: `${d.server} needs input`, body: p.message, fields, hints: 'Enter submit · ↑/↓ field · Esc decline',
            submit: (v) => {
              const content: Record<string, unknown> = {};
              for (const [k, s] of Object.entries<any>(schema.properties)) {
                if (s.type === 'array') content[k] = Object.keys(v).filter((x) => x.startsWith(`${k}\0`) && v[x]).map((x) => x.split('\0')[1]);
                else if (s.type === 'boolean') content[k] = v[k];
                else if (v[k] === '' || v[k] === undefined) continue;
                else content[k] = s.type === 'number' || s.type === 'integer' ? Number(v[k]) : v[k];
              }
              d.resolve({ action: 'accept', content: content as ElicitResult['content'] });
            },
            cancel: () => d.resolve({ action: 'decline' }),
          };
        }
        case 'prompt': return {
          title: `/${d.prompt.name}`, body: d.prompt.description,
          fields: d.prompt.arguments!.map((a) => ({ key: a.name, label: `${a.name}${a.required ? ' *' : ''}`, kind: 'text', value: '', hint: a.description,
            suggest: (v: string) => completePromptArg(d.server, d.prompt.name, a.name, v) })),
          hints: 'Enter run · Tab completes · ↑/↓ field · Esc cancel',
          submit: (v) => d.resolve(v as Record<string, string>), cancel: () => d.resolve(undefined),
        };
        case 'settings': {
          const cur = loadSettings();
          return {
            title: 'Model', fields: [
              { key: 'provider', label: 'Provider', kind: 'choice', value: cur?.provider ?? 'anthropic', options: [{ value: 'anthropic', title: 'Anthropic' }, { value: 'openai-compatible', title: 'OpenAI-compatible' }] },
              { key: 'model', label: 'Model', kind: 'text', value: cur?.model ?? d.suggestedModel?.replace(/^[^:]+:/, '') ?? 'claude-opus-5-5' },
              { key: 'baseURL', label: 'Base URL', kind: 'text', value: cur?.baseURL ?? '', hint: 'https://api.openai.com/v1 (OpenAI-compatible only)' },
              { key: 'apiKey', label: 'API key', kind: 'text', value: '', hint: 'Blank uses ANTHROPIC_API_KEY or OPENAI_API_KEY from the environment' },
              { key: 'remember', label: 'Remember on this device (needs --localstorage-file)', kind: 'bool', value: !!cur },
            ],
            hints: 'Enter save · ↑/↓ field · Esc cancel',
            submit: (v) => {
              const provider = v.provider as ModelSettings['provider'];
              const s: ModelSettings = { provider, model: String(v.model), baseURL: String(v.baseURL) || undefined,
                apiKey: String(v.apiKey) || cur?.apiKey || process.env[provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'] };
              saveSettings(v.remember ? s : undefined);
              d.resolve(s);
            },
            cancel: () => d.resolve(undefined),
          };
        }
        case 'install': {
          const r = installReview(d);
          const cfg = r.config;
          const body = [
            `${r.source} Nothing changes until you confirm.`, d.offer.description,
            r.changes && (r.changes.length ? `Changes since the installed version:\n${r.changes.map((x) => `  · ${x}`).join('\n')}` : 'Only file contents changed.'),
            `Instructions: ${cfg.instructions.length} characters`,
            cfg.skills.length && `Skills: ${cfg.skills.map((x) => x.name).join(', ')}`,
            cfg.subAgents.length && `Sub-agents: ${cfg.subAgents.map((x) => x.name).join(', ')}`,
            cfg.model && `Suggested model: ${cfg.model} (your model setting is kept)`,
            r.servers.length && 'MCP servers it wants to connect: tick the ones you trust',
          ].filter(Boolean).join('\n');
          return {
            title: `${d.previous ? 'Update' : 'Install'} agent “${d.offer.name}”`, body,
            fields: r.servers.map((s) => ({ key: s.name, label: `${s.name}  ${s.url}`, kind: 'bool', value: s.checked, hint: s.card ? card(s.card) : undefined })),
            extra: () => [r.ignored.length && `Ignored (needs a local process): ${r.ignored.join(', ')}`, r.headers && 'Custom headers in the package are never sent.'].filter(Boolean).join('\n'),
            hints: `Enter ${d.previous ? 'update' : 'install'} · Space tick · ↑/↓ server · Esc cancel`,
            submit: (v) => d.resolve(r.servers.filter((s) => v[s.name]).map((s) => s.name)), cancel: () => d.resolve(undefined),
          };
        }
      }
    })();
    this.showForm(form);
    this.formFor = d;
  }

  protected destroySelf() {
    this.ctx.keyInput.off('keypress', this.onKey);
    this.host.dispose();
    super.destroySelf();
  }
}
