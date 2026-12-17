import { css, html, nothing } from 'lit';
import { STATUS, type ContextView, type ServerRow } from './host.js';
import { cardIcon, type ServerCard } from './cards.js';

export type { ServerRow, ContextView, TurnUsage } from './host.js';

export interface ServerActions {
  add(url: string, name?: string): void;
  remove(key: string): void;
  toggle(key: string, on: boolean): void;
  toggleTool(key: string, on: boolean): void;
  signIn(key: string): void;
  retry(key: string): void;
  /** Open the install/update review for an offered agent. */
  reviewAgent(id: string): void;
  /** Look up a URL's Server Card while the person types it into the add form. */
  preview(url: string): void;
  /** Subscribe (asks the person first) or unsubscribe. */
  toggleEvent(key: string, name: string, on: boolean): void;
  close(): void;
}


const sheet = (title: string, close: () => void, body: unknown) => html`
  <aside class="sheet" part="sheet" role="dialog" aria-label=${title} @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && close()}>
    <header><h2>${title}</h2><button class="icon" aria-label="Close" @click=${close}>✕</button></header>
    <div class="sheet-body">${body}</div>
  </aside>`;

const toolToggle = (t: { key: string; name: string; description?: string; on: boolean }, toggle: (key: string, on: boolean) => void) => html`
  <label class="tool-row"><input type="checkbox" .checked=${t.on} @change=${(e: Event) => toggle(t.key, (e.target as HTMLInputElement).checked)} />
    <span><code>${t.name}</code>${t.description ? html`<small class="muted">${t.description}</small>` : nothing}</span></label>`;

/** A Server Card as a compact block: icon, title, version, description, website. */
export function renderCard(c: ServerCard, dark: boolean) {
  const icon = cardIcon(c, dark);
  return html`<div class="card small">${icon ? html`<img class="card-icon" alt="" src=${icon} />` : nothing}
    <span><b>${c.title ?? c.name}</b> <span class="muted">${c.version}</span><br />${c.description}
      ${c.websiteUrl && /^https?:/.test(c.websiteUrl) ? html`<br /><a href=${c.websiteUrl} target="_blank" rel="noopener noreferrer">${new URL(c.websiteUrl).host}</a>` : nothing}</span></div>`;
}

/** `preview`: the add form's URL lookup: undefined (nothing typed), 'loading', null (no card), or the card. */
export function renderServersPanel(agent: string | undefined, rows: ServerRow[], a: ServerActions, dark: boolean, preview?: ServerCard | null | 'loading') {
  const add = (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const f = new FormData(form);
    a.add(String(f.get('url')).trim(), String(f.get('name') ?? '').trim() || undefined);
    form.reset();
  };
  return sheet('MCP servers', a.close, html`
    <p class="muted">${agent ? `Agent “${agent}”` : 'With no agent selected, the model'} gets tools, prompts, resources and skills from servers marked <b>in use</b> that are switched on.</p>
    <form class="add" @submit=${add} aria-label="Add a server">
      <input name="url" type="url" required placeholder="https://example.com/mcp" aria-label="Server URL"
        @change=${(e: Event) => a.preview((e.target as HTMLInputElement).value.trim())} />
      <input name="name" placeholder="Name (optional)" aria-label="Server name" />
      <button part="button" class="primary">Add</button>
    </form>
    ${preview === 'loading' ? html`<p class="muted small">Looking for a server card…</p>`
      : preview ? html`<div class="preview-card">${renderCard(preview, dark)}<p class="muted small">The server's own description, from its server card.</p></div>`
      : preview === null ? html`<p class="muted small">This server doesn't publish a server card.</p>` : nothing}
    ${rows.length ? nothing : html`<p class="muted">No servers yet.</p>`}
    ${rows.map((r) => html`
      <section class="server" data-key=${r.key}>
        <div class="srv-head">
          <span class="dot ${r.enabled ? r.status : 'off'}"></span><b>${r.name}</b>
          ${r.origins.map((o) => html`<span class="badge-label">${o}</span>`)}
          <span class="badge-label ${r.inUse ? 'in-use' : ''}">${r.inUse ? 'in use' : 'not used by this agent'}</span>
          <label class="switch"><input type="checkbox" .checked=${r.enabled} aria-label="Server on"
            @change=${(e: Event) => a.toggle(r.key, (e.target as HTMLInputElement).checked)} /> On</label>
        </div>
        ${r.card ? renderCard(r.card, dark) : nothing}
        <div class="muted small">${r.url ?? 'in-page transport'} · ${STATUS[r.status]}</div>
        ${r.error && r.status !== 'ready' ? html`<div class="error small">${r.error}</div>` : nothing}
        <div class="srv-actions">
          ${r.status === 'needs-auth' ? html`<button class="link" @click=${() => a.signIn(r.key)}>Sign in</button>` : nothing}
          ${r.status === 'error' ? html`<button class="link" @click=${() => a.retry(r.key)}>Retry</button>` : nothing}
          ${r.removable ? html`<button class="link" @click=${() => a.remove(r.key)}>Remove</button>` : nothing}
        </div>
        ${r.status === 'ready' ? html`<details>
          <summary>${r.tools.length} tools · ${r.prompts.length} prompts · ${r.resources.length} resources · ${r.skills.length} skills · ${r.agents.length} agents${r.events.length ? ` · ${r.events.length} events` : ''}
            ${r.extensions.length ? html`<span class="muted">· ${r.extensions.join(', ')}</span>` : nothing}</summary>
          ${r.tools.length ? html`<h3>Tools</h3>${r.tools.map((t) => toolToggle({ ...t, name: t.title ?? t.name }, a.toggleTool))}` : nothing}
          ${r.prompts.length ? html`<h3>Prompts</h3><p class="small">${r.prompts.map((p) => html`<code>/${p}</code> `)}</p>` : nothing}
          ${r.resources.length ? html`<h3>Resources</h3><ul class="small">${r.resources.map((u) => html`<li><code>${u}</code></li>`)}</ul>` : nothing}
          ${r.skills.length ? html`<h3>Skills</h3><p class="small">${r.skills.join(', ')}</p>` : nothing}
          ${r.agents.length ? html`<h3>Agents <span class="muted">offered as skills with an agent config</span></h3>
            ${r.agents.map((ag) => html`<div class="agent-row small"><span><b>${ag.name}</b>${ag.description ? html` <span class="muted">· ${ag.description}</span>` : nothing}</span>
              ${ag.status === 'installed' ? html`<span class="muted">installed</span>`
                : html`<button class="link" @click=${() => a.reviewAgent(ag.id)}>${ag.status === 'update' ? 'Review update' : 'Review & install'}</button>`}</div>`)}` : nothing}
          ${r.events.length ? html`<h3>Events <span class="muted">each one starts a turn for the agent</span></h3>
            ${r.events.map((ev) => html`<label class="tool-row event-row"><input type="checkbox" .checked=${ev.on} ?disabled=${ev.webhookOnly}
                @click=${(e: Event) => { e.preventDefault(); a.toggleEvent(r.key, ev.name, !ev.on); }} />
              <span><code>${ev.title ?? ev.name}</code>${ev.description ? html`<small class="muted">${ev.description}</small>` : nothing}
                ${ev.webhookOnly ? html`<small class="muted">Webhook only: needs a backend</small>` : nothing}</span></label>`)}` : nothing}
          ${r.instructions ? html`<h3>Instructions</h3><pre class="preview">${r.instructions}</pre>` : nothing}
        </details>` : nothing}
      </section>`)}
  `);
}

export function renderContextPanel(v: ContextView, toggleTool: (key: string, on: boolean) => void, close: () => void) {
  const groups = new Map<string, ContextView['tools']>();
  for (const t of v.tools) groups.set(t.server ?? 'Built-in', [...(groups.get(t.server ?? 'Built-in') ?? []), t]);
  const on = v.tools.filter((t) => t.on).length;
  return sheet('Context', close, html`
    <p class="muted">What the next model call receives ${v.agent ? `for agent “${v.agent}”` : 'with no agent selected'}, plus the conversation so far (${v.messages} messages).</p>
    ${v.agui ? html`<h3>AG-UI agent</h3><p class="small">${v.agui.url} runs the loop. Instructions, app context and skills go to it as context; switched-on tools as frontend tools.</p>
      <details class="section" open><summary>Shared state</summary><pre class="preview">${JSON.stringify(v.agui.state ?? {}, null, 2)}</pre></details>` : nothing}
    ${v.backend ? html`<h3>Backend</h3><p class="small" part="backend">This app's backend runs the chat. Its own instructions and tools aren't shown here; below is what this page sends it. Chat id <code>${v.backend.chatId}</code></p>` : nothing}
    <h3>Tokens</h3>
    ${v.usage ? html`<p class="small usage">Conversation now about <b>${n(v.usage.context)}</b> tokens.<br />
      Last turn: ${n(v.usage.input)} in${v.usage.cached ? ` (${n(v.usage.cached)} cached)` : ''} · ${n(v.usage.output)} out · ${v.usage.calls} model call${v.usage.calls === 1 ? '' : 's'}</p>`
      : html`<p class="muted">Shown after the first reply.</p>`}
    ${v.code ? html`<h3>Code Mode</h3><p class="small">The model gets one tool, <code>run_code</code>, and writes code against this API of the switched-on tools. Each call still asks as usual.</p>
      <details class="section"><summary>API <span class="muted">${v.code.length} chars</span></summary><pre class="preview" part="code-api">${v.code}</pre></details>` : nothing}
    <h3>System prompt <span class="muted">${v.system.length} characters</span></h3>
    ${v.sections.length ? nothing : html`<p class="muted">None: no agent instructions, server instructions or skills.</p>`}
    ${v.sections.map((s) => html`<details class="section" open><summary>${s.label} <span class="muted">${s.text.length} chars</span></summary><pre class="preview">${s.text}</pre></details>`)}
    <h3>Tools <span class="muted">${on} of ${v.tools.length} on</span></h3>
    ${v.tools.length ? nothing : html`<p class="muted">No tools.</p>`}
    ${[...groups].map(([server, tools]) => html`<h4>${server}</h4>${tools.map((t) => toolToggle({ key: t.key, name: t.tool.name, description: t.tool.description, on: t.on }, toggleTool))}`)}
    ${v.skills.length ? html`<h3>Skills <span class="muted">names and descriptions only, until loaded</span></h3>
      <ul class="small">${v.skills.map((s) => html`<li><b>${s.name}</b> <span class="muted">· ${s.source}</span> ${s.description}</li>`)}</ul>` : nothing}
  `);
}

export const panelStyles = css`
  .card { display: flex; gap: 8px; align-items: flex-start; margin: 4px 0; }
  .card-icon { width: 24px; height: 24px; border-radius: var(--border-radius-sm); object-fit: contain; flex: none; }
  .preview-card { margin: -4px 0 12px; }

  .sheet { position: absolute; inset: 0 0 0 auto; width: min(440px, 100%); z-index: 8; display: flex; flex-direction: column;
    background: var(--color-background-primary); border-left: var(--border-width-regular) solid var(--color-border-primary); box-shadow: var(--shadow-md); }
  .sheet > header { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: var(--border-width-regular) solid var(--color-border-secondary); }
  .sheet h2 { margin: 0; font-size: 1rem; }
  .sheet-body { overflow-y: auto; scrollbar-gutter: stable; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
  .sheet h3 { font-size: var(--font-text-sm-size); margin: 8px 0 2px; } .sheet h4 { font-size: var(--font-text-sm-size); margin: 6px 0 0; color: var(--color-text-secondary); }
  .sheet p, .sheet ul { margin: 0; } .sheet ul { padding-left: 18px; }
  .small { font-size: var(--font-text-sm-size); }
  /* Fixed grid: URL on its own row, then name + Add. It never reflows as content above or below changes. */
  .add { display: grid; grid-template-columns: 1fr auto; gap: 6px; }
  .add input[name='url'] { grid-column: 1 / -1; }
  .add input { min-width: 0; font: inherit; color: inherit; padding: 6px 10px; border-radius: var(--border-radius-sm);
    background: var(--color-background-secondary); border: var(--border-width-regular) solid var(--color-border-primary); }
  .server { border: var(--border-width-regular) solid var(--color-border-secondary); border-radius: var(--border-radius-md); padding: 10px; display: flex; flex-direction: column; gap: 4px; }
  .srv-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .srv-actions { display: flex; gap: 12px; } .srv-actions:empty { display: none; }
  .badge-label { font-size: 0.72rem; padding: 1px 7px; border-radius: var(--border-radius-full); background: var(--color-background-secondary); color: var(--color-text-secondary); }
  .badge-label.in-use { background: var(--color-background-success); color: var(--color-text-success); }
  .switch { margin-left: auto; display: inline-flex; gap: 4px; align-items: center; font-size: var(--font-text-sm-size); }
  .dot.off { background: var(--color-border-primary); }
  .agent-row { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
  .tool-row { display: flex; gap: 8px; align-items: flex-start; padding: 3px 0; }
  .tool-row span { display: flex; flex-direction: column; } .tool-row code { font-size: var(--font-text-sm-size); }
  .section summary { cursor: pointer; }
`;

const n = (x: number) => x.toLocaleString();
