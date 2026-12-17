import { generateId, type ModelMessage, type UIMessage } from 'ai';
import type { CallToolResult } from '@modelcontextprotocol/client';
import type { AguiThread } from './agui.js';
import type { Item, TurnUsage } from './host.js';
import { dropBig, userContent, type Attachment } from './messages.js';
import { read, write } from './storage.js';
import { isOpen, settled, shownFiles, shownParts, toModelMessages, toUiMessages, type UiThread } from './transport.js';

/** One open conversation. Reopening the same chat ID starts a new lifetime. */
export class Conversation {
  private lifetime = new AbortController();
  get signal() { return this.lifetime.signal; }
  close() { this.lifetime.abort(); }

  items: Item[] = [];
  messages: ModelMessage[] = [];
  attached: Attachment[] = [];
  usage?: TurnUsage;
  thread?: AguiThread;
  promptKey?: string;
  readonly appContext = new Map<string, string>();
  readonly notes: { label: string; result: CallToolResult }[] = [];
  /** The conversation as `UIMessage`s, whose ids a backend may store. */
  ui: UiThread = { id: generateId(), entries: [], covered: 0 };
  get uiMessages(): UIMessage[] {
    const ui = this.ui;
    if (ui.covered < this.messages.length) {
      ui.entries.push(...toUiMessages(this.messages, ui.covered));
      ui.covered = this.messages.length;
    }
    return ui.entries.map((e) => e.message);
  }

  async load(messages: UIMessage[]) {
    const ui: UiThread = { id: this.ui.id, entries: [], covered: 0 };
    const history: ModelMessage[] = [];
    const items: Item[] = [];
    for (const message of messages) {
      const at = history.length;
      if (message === messages.at(-1)) {
        // Resume saved turns that were streaming or waiting for user input.
        const waiting = message.role === 'assistant' && isOpen(message);
        if (waiting || message.role === 'user') ui.turn = { replies: waiting ? [message] : [], from: items.length + (waiting ? 0 : 1), open: true };
        if (waiting) { items.push(...shownParts(message).map((p) => p.item)); break; }
      }
      ui.entries.push({ at, message });
      history.push(...await toModelMessages(message));
      if (message.role === 'assistant') items.push(...shownParts(message).map((p) => p.item));
      else if (message.role === 'user') {
        const files = shownFiles(message);
        items.push({ kind: 'user', text: message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''), attachments: files.length ? files : undefined, at });
      }
    }
    if (this.signal.aborted || this.ui.id !== ui.id) return; // another chat was opened meanwhile
    ui.covered = history.length;
    [this.ui, this.messages, this.items] = [ui, history, items];
  }

  /** Retain completed replies when a new message supersedes a failed turn. */
  async keepTurn() {
    const ui = this.ui;
    const replies = ui.turn?.replies.flatMap((m) => settled(m) ?? []) ?? [];
    ui.turn = undefined;
    await this.append(ui, replies);
  }

  async append(ui: UiThread, replies: UIMessage[]) {
    for (const message of replies) {
      const added = await toModelMessages(message);
      if (this.signal.aborted || this.ui !== ui) return;
      ui.entries.push({ at: this.messages.length, message });
      this.messages = [...this.messages, ...added];
      ui.covered = this.messages.length;
    }
  }

  /** Invalidate cached `UIMessage`s after a non-append change to history. */
  resetUi() { this.ui = { id: this.ui.id, entries: [], covered: 0 }; }

  /** Add a user message to the log and the history (shown as `shown`, sent as text + attachments). */
  pushUser(text: string, files: Attachment[], shown = text) {
    this.items = [...this.items, { kind: 'user', text: shown, attachments: files.length ? files : undefined, at: this.messages.length }];
    this.messages = [...this.messages, { role: 'user', content: userContent(text, files) }];
  }

  editLast() {
    const idx = this.items.findLastIndex((i) => i.kind === 'user');
    const it = this.items[idx] as Extract<Item, { kind: 'user' }> | undefined;
    if (!it || it.at == null) return;
    const removed = this.items.slice(idx);
    const at = it.at;
    this.messages = this.messages.slice(0, at);
    this.ui = { ...this.ui, entries: this.ui.entries.filter((e) => e.at < at), covered: Math.min(this.ui.covered, at), turn: undefined };
    this.items = this.items.slice(0, idx);
    this.attached = [...(it.attachments ?? [])];
    return { text: it.text, removed };
  }

  /** Keep the conversation on this device. Big binary parts (images, files) are dropped, not saved. */
  save(storageKey: string) {
    if (!storageKey) return;
    const items = this.items.map((i) => i.kind !== 'tool' ? i
      : { kind: 'tool', id: i.id, tool: { name: i.tool.mcpTool?.title ?? i.tool.mcpTool?.name ?? i.tool.name, app: i.tool.app }, from: i.tool.server?.name ?? i.from, args: i.args, parent: i.parent,
          result: i.result ?? { content: [{ type: 'text', text: 'Interrupted' }], isError: true } });
    // ponytail: if quota runs out the conversation just isn't saved; IndexedDB if conversations outgrow localStorage.
    write(`${storageKey}:conversation`, { messages: this.messages, items, promptKey: this.promptKey, usage: this.usage, thread: this.thread, ui: this.ui }, dropBig);
  }

  restore(storageKey: string, ownId: boolean) {
    const saved = read<Pick<Conversation, 'messages' | 'items' | 'promptKey' | 'usage' | 'thread' | 'ui'> | undefined>(`${storageKey}:conversation`, undefined);
    if (!saved || (ownId && saved.ui?.id !== this.ui.id)) return;
    ({ messages: this.messages, items: this.items, promptKey: this.promptKey, usage: this.usage, thread: this.thread, ui: this.ui = this.ui } = saved);
  }
}
