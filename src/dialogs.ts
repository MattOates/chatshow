// The element's modal dialogs (approval, elicitation, prompt arguments, model settings, agent install).
// Each dialog is a plain value with a `resolve`; these functions only render it.
import { html, nothing } from 'lit';
import type { ElicitResult } from '@modelcontextprotocol/client';
import type { McpConnection } from './mcp.js';
import { loadSettings, saveSettings, type ModelSettings } from './model.js';
import { renderCard } from './panels.js';
import { completePromptArg, installReview, type Dialog } from './host.js';

export type { Dialog } from './host.js';

export interface DialogContext {
  /** "Always allow" was chosen for this tool. */
  allowAlways(tool: string): void;
  /** The chat shows in dark mode. */
  dark: boolean;
}

export function renderDialog(d: Dialog, ctx: DialogContext) {
  const body = (() => {
    switch (d.kind) {
      case 'confirm': return html`<h2>${d.title}</h2>${d.text ? html`<p>${d.text}</p>` : nothing}
        ${d.list ? html`<ul>${d.list.map((x) => html`<li>${x}</li>`)}</ul>` : nothing}${d.note ? html`<p class="muted">${d.note}</p>` : nothing}
        ${d.preview ? html`<pre class="preview">${d.preview}</pre>` : nothing}
        <footer>
          <button part="button" @click=${() => d.resolve(false)}>Deny</button>
          ${d.allowAlways ? html`<button part="button" @click=${() => { ctx.allowAlways(d.allowAlways!); d.resolve(true); }}>Always allow</button>` : nothing}
          <button part="button" class="primary" @click=${() => d.resolve(true)} autofocus>Allow</button>
        </footer>`;
      case 'elicit': return renderElicit(d);
      case 'settings': return renderSettings(d);
      case 'install': return renderInstall(d, ctx.dark);
      case 'prompt': return html`<h2>/${d.prompt.name}</h2><p class="muted">${d.prompt.description}</p>
        <form @submit=${(e: SubmitEvent) => { e.preventDefault(); d.resolve(Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>); }}>
          ${d.prompt.arguments!.map((a) => html`<label>${a.name}${a.required ? ' *' : ''}<input name=${a.name} ?required=${a.required} list="c-${a.name}"
            @input=${(e: Event) => complete(d.server, d.prompt.name, a.name, e.target as HTMLInputElement)} />
            <datalist id="c-${a.name}"></datalist><small class="muted">${a.description}</small></label>`)}
          <footer><button type="button" part="button" @click=${() => d.resolve(undefined)}>Cancel</button><button part="button" class="primary">Run</button></footer>
        </form>`;
    }
  })();
  return html`<div class="scrim"><div class="dialog" part="dialog" role="dialog" aria-modal="true">${body}</div></div>`;
}

function renderInstall(d: Extract<Dialog, { kind: 'install' }>, dark: boolean) {
  const { offer, previous } = d;
  const r = installReview(d);
  const cfg = r.config;
  const submit = (e: SubmitEvent) => { e.preventDefault(); d.resolve(new FormData(e.target as HTMLFormElement).getAll('server').map(String)); };
  return html`<h2>${previous ? 'Update' : 'Install'} agent “${offer.name}”</h2>
    <p class="muted">${r.source} Nothing changes until you confirm.</p>
    ${offer.description ? html`<p>${offer.description}</p>` : nothing}
    ${r.changes ? html`<h3>Changes since the installed version</h3>${r.changes.length
      ? html`<ul class="changes">${r.changes.map((c) => html`<li>${c}</li>`)}</ul>` : html`<p class="muted">Only file contents changed.</p>`}` : nothing}
    <form @submit=${submit}>
      <details><summary>Instructions (${cfg.instructions.length} characters)</summary><pre class="preview">${cfg.instructions}</pre></details>
      ${cfg.skills.length ? html`<p>Skills: ${cfg.skills.map((x) => x.name).join(', ')}</p>` : nothing}
      ${cfg.subAgents.length ? html`<p>Sub-agents: ${cfg.subAgents.map((x) => x.name).join(', ')}</p>` : nothing}
      ${cfg.model ? html`<p class="muted">Suggested model: ${cfg.model} (your model setting is kept)</p>` : nothing}
      ${r.servers.length ? html`<fieldset><legend>MCP servers it wants to connect: tick the ones you trust</legend>
        ${r.servers.map((s) => html`<label class="row"><input type="checkbox" name="server" value=${s.name} ?checked=${s.checked} />
          <span><b>${s.name}</b> <code>${s.url}</code>${s.card ? renderCard(s.card, dark) : nothing}</span></label>`)}
        ${r.servers.some((s) => s.card) ? html`<small class="muted">Descriptions come from each server's own server card.</small>` : nothing}</fieldset>` : nothing}
      ${r.ignored.length ? html`<p class="muted">Ignored (needs a local process): ${r.ignored.join(', ')}</p>` : nothing}
      ${r.headers ? html`<p class="muted">Custom headers in the package are never sent.</p>` : nothing}
      <footer><button type="button" part="button" @click=${() => d.resolve(undefined)}>Cancel</button>
        <button part="button" class="primary">${previous ? 'Update' : 'Install'}</button></footer>
    </form>`;
}

async function complete(c: McpConnection, prompt: string, arg: string, input: HTMLInputElement) {
  const values = await completePromptArg(c, prompt, arg, input.value);
  input.list?.replaceChildren(...values.map((v) => Object.assign(document.createElement('option'), { value: v })));
}

function renderElicit(d: Extract<Dialog, { kind: 'elicit' }>) {
  const p = d.params as any;
  if (p.mode === 'url') {
    const url = new URL(p.url);
    return html`<h2>${d.server} asks you to open a page</h2><p>${p.message}</p>
      <p class="url"><b>${url.hostname}</b><br /><code>${url.href}</code></p>
      <footer>
        <button part="button" @click=${() => d.resolve({ action: 'decline' })}>Decline</button>
        <button part="button" class="primary" @click=${() => { window.open(url.href, '_blank', 'noopener,noreferrer'); d.resolve({ action: 'accept' }); }}>Open</button>
      </footer>`;
  }
  const schema = p.requestedSchema ?? { properties: {} };
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    const content: Record<string, unknown> = {};
    for (const [k, s] of Object.entries<any>(schema.properties)) {
      const vals = fd.getAll(k).map(String);
      if (s.type === 'boolean') content[k] = vals.includes('on');
      else if (s.type === 'array') content[k] = vals;
      else if (vals[0] === '' || vals[0] === undefined) continue;
      else content[k] = s.type === 'number' || s.type === 'integer' ? Number(vals[0]) : vals[0];
    }
    d.resolve({ action: 'accept', content: content as ElicitResult['content'] });
  };
  return html`<h2>${d.server} needs input</h2><p>${p.message}</p>
    <form @submit=${submit}>
      ${Object.entries<any>(schema.properties).map(([k, s]) => html`<label>${s.title ?? k}${schema.required?.includes(k) ? ' *' : ''}
        ${field(k, s, schema.required?.includes(k))}${s.description ? html`<small class="muted">${s.description}</small>` : nothing}</label>`)}
      <footer>
        <button type="button" part="button" @click=${() => d.resolve({ action: 'cancel' })}>Cancel</button>
        <button type="button" part="button" @click=${() => d.resolve({ action: 'decline' })}>Decline</button>
        <button part="button" class="primary">Submit</button>
      </footer>
    </form>`;
}

function renderSettings(d: Extract<Dialog, { kind: 'settings' }>) {
  const cur = loadSettings();
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>;
    const s: ModelSettings = { provider: f.provider as ModelSettings['provider'], model: f.model, apiKey: f.apiKey || undefined, baseURL: f.baseURL || undefined };
    saveSettings(f.remember ? s : undefined);
    d.resolve(s);
  };
  return html`<h2>Model</h2>
    <form @submit=${submit}>
      <label>Provider<select name="provider">
        <option value="anthropic" ?selected=${cur?.provider !== 'openai-compatible'}>Anthropic</option>
        <option value="openai-compatible" ?selected=${cur?.provider === 'openai-compatible'}>OpenAI-compatible</option></select></label>
      <label>Model<input name="model" required value=${cur?.model ?? d.suggestedModel?.replace(/^[^:]+:/, '') ?? 'claude-opus-5-5'} /></label>
      <label>Base URL<input name="baseURL" type="url" value=${cur?.baseURL ?? ''} placeholder="https://api.openai.com/v1" /></label>
      <label>API key<input name="apiKey" type="password" autocomplete="off" value=${cur?.apiKey ?? ''} /></label>
      <label class="row"><input type="checkbox" name="remember" ?checked=${!!cur} /> Remember on this device (stored in localStorage)</label>
      <footer><button type="button" part="button" @click=${() => d.resolve(undefined)}>Cancel</button><button part="button" class="primary">Save</button></footer>
    </form>`;
}


/** One form control for an elicitation schema property (string/number/integer/boolean/enum/multi-select). */
function field(name: string, s: any, required = false) {
  const options: { value: string; title: string }[] | undefined =
    s.oneOf?.map((o: any) => ({ value: o.const, title: o.title ?? o.const })) ??
    s.enum?.map((v: string, i: number) => ({ value: v, title: s.enumNames?.[i] ?? v }));
  const items = s.items?.anyOf?.map((o: any) => ({ value: o.const, title: o.title ?? o.const })) ?? s.items?.enum?.map((v: string) => ({ value: v, title: v }));
  if (s.type === 'boolean') return html`<input type="checkbox" name=${name} ?checked=${s.default === true} />`;
  if (s.type === 'array' && items) return html`<div>${items.map((o: any) => html`<label class="row"><input type="checkbox" name=${name} value=${o.value} ?checked=${s.default?.includes(o.value)} /> ${o.title}</label>`)}</div>`;
  if (options) return html`<select name=${name} ?required=${required}>${required ? nothing : html`<option value=""></option>`}${options.map((o) => html`<option value=${o.value} ?selected=${s.default === o.value}>${o.title}</option>`)}</select>`;
  if (s.type === 'number' || s.type === 'integer') return html`<input type="number" name=${name} ?required=${required} step=${s.type === 'integer' ? 1 : 'any'} min=${s.minimum ?? nothing} max=${s.maximum ?? nothing} value=${s.default ?? nothing} />`;
  const type = { email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local' }[s.format as string] ?? 'text';
  return html`<input type=${type} name=${name} ?required=${required} minlength=${s.minLength ?? nothing} maxlength=${s.maxLength ?? nothing} value=${s.default ?? nothing} />`;
}

