# Using `<chat-show>`

```html
<script type="module">
  import 'chatshow';
  const chat = document.querySelector('chat-show');
  chat.servers = [{ name: 'docs', url: 'https://example.com/mcp' }];
  // Optional: bring your own model (otherwise the user picks one in ⚙).
  // import { createAnthropic } from '@ai-sdk/anthropic';
  // chat.model = createAnthropic({ apiKey, headers: { 'anthropic-dangerous-direct-browser-access': 'true' } })('claude-opus-5-5');
</script>
<chat-show agent-src="/AGENTS.md" style="height: 600px"></chat-show>
```

## Properties

| Property | |
|---|---|
| `agent` / `agent-src` | Agent config object, `{path: text}` map, `FileList`, or URL. Optional: without it there is no agent until the user picks one. |
| `model` | AI SDK `LanguageModel`. |
| `servers` | The page's MCP servers: `{ name, url, headers?, allowedTools? }`, or `{ name, transport }` for an in-page server. In use unless an installed agent is active. |
| `fetch` | Fetch used for MCP traffic. Use it to route through a CORS proxy, or a server later. |
| `oauth` | `{ clientMetadataUrl?, redirectUrl?, clientName? }`. The default redirect is the current page, which the element handles itself. |
| `tool-approval` | `auto` (the default; asks unless a tool is `readOnlyHint`), `always` or `never`. |
| `code-mode` | The model writes code against a TypeScript API of its tools instead of calling them one by one. See [Code Mode](code-mode.md). |
| `agui-url` | A remote [AG-UI](https://docs.ag-ui.com) agent that runs the loop instead of `model`. See [AG-UI agents](ag-ui.md). |
| `transport` | An AI SDK `ChatTransport`: your backend runs the loop instead of `model`. See [Your own backend](backend.md). |
| `chat-id` / `chatId` | The conversation's id, sent to your backend. Changing it opens that chat. |
| `initialMessages` | A conversation to start with, as AI SDK `UIMessage`s. |
| `renderData` | Draws your backend's custom `data-*` parts: `(part) => string, node or Lit template`. |
| `mcpApps` | `{ loadResource, callTool? }`: where the MCP Apps of your backend's own tools come from. |
| `storage-key` | Prefix for this chat's saved state (default `chatshow`). Give each chat on a page its own; `""` saves nothing. See [Storage](#storage). |
| `placeholder` | Input placeholder text. |

## Methods

`send(text, attachments?)`, `addFiles(files)`, `stop()`, `clear()`, `openChat(id, messages?)`, `switchAgent(id)`, `addServer(cfg)` / `removeServer(key)` (the user's servers), `setServerEnabled(key, on)`, `setToolEnabled(key, on)`, and `context()`, which returns what the next model call receives. Getters: `agents`, `offers`.

## Events

Typed on `HTMLElementEventMap`, so `el.addEventListener('chatshow-message', e => e.detail.messages)` type-checks. All bubble and cross shadow roots, so you can listen on an ancestor:
- `chatshow-message`: a turn finished; `detail.messages` is the whole conversation as AI SDK `ModelMessage`s, `detail.uiMessages` as `UIMessage`s, and `detail.chatId` its id.
- `chatshow-error`: something failed; `detail.error`. It's also shown in the chat.
- `chatshow-log`: host diagnostics (connection and event errors, AG-UI custom and raw events); `detail: { server, level, data }`.
- `chatshow-data`: a custom `data-*` part arrived from your backend; `detail: { type, id, data, transient }`.
- `chatshow-state`: an AG-UI agent's shared state changed; `detail.state`.

## Embedding

Importing the package registers `<chat-show>` (once, even if imported twice). It works inside frameworks that move elements around: it reconnects its servers when re-attached. Links in replies open in a new tab.

The element's `host` is the `ChatHost` behind it: drive the chat from code through it. For headless use, `ChatHost`, `loadAgent`, `McpConnection`, `runAgent`, and Code Mode's `codeApi`, `codeTool`, `schemaToTs` and `iframeSandbox` are exported too; `chatshow/agui` is the AG-UI client.

## Conversation

The conversation is saved on the device (see [Storage](#storage)). Images and files over ~150 KB aren't saved; after a reload they show as "not kept". **New chat** forgets it. After a failed turn, **Retry** resends it. **Edit** on your last message takes it and everything after it back into the composer to change and resend (`part="edit-button"`). The Context panel shows token counts for the last turn, as reported by the provider. Assistant messages and code blocks have **Copy** buttons (`part="copy-button"`), and the log follows new output unless you've scrolled up.

## Attachments

The 📎 button, paste and drag-drop attach local files; `@` attaches an MCP resource. They go to the **model** in the user message: images, PDFs and audio as file parts (base64, 20 MB each), text and code files inline as `<file name="…">`. Which kinds a model accepts depends on the provider, and a rejection shows as an error. MCP tools get an attachment only through the [file uploads extension](../README.md#mcp-extensions), when the tool asks for a file and the person approves sending it.

## Storage

Everything is in localStorage. If storage is blocked or missing (sandboxed iframes, some privacy modes, server rendering), the chat still works and just doesn't remember anything.

| Key | Holds | Scope |
|---|---|---|
| `<storage-key>:conversation` | Messages and the visible log; with an AG-UI agent, its thread, shared state and unanswered interrupts | per chat |
| `<storage-key>:active-agent` | The selected agent | per chat |
| `<storage-key>:servers` | Servers the user added; servers and tools switched off | per chat |
| `chatshow:agents` | Installed agent packages | shared |
| `chatshow:model` | Provider, model and API key, if the user ticks "Remember" | shared |
| `chatshow:oauth:<server url>` | OAuth client and tokens per MCP server | shared |
| `chatshow:tasks` | Background MCP tasks to resume after a reload | shared |

API keys entered in the settings dialog are only stored if the user ticks "Remember". To keep keys out of the browser entirely, set `model` yourself (for example via your own proxy).

## Browser-only limits

- **stdio servers and skill scripts:** these need a server process. They are listed but not run in the browser; [the terminal entry points](terminal.md) run stdio servers.
- **CORS:** MCP servers must allow your origin. Otherwise, pass a proxying `fetch`.
- **API keys:** keys entered in ⚙ stay in the page, and in `localStorage` if the user chooses "remember". For production, pass a `model` that calls your own backend.
- **App sandbox:** apps use a `srcdoc` iframe with an opaque origin and a meta-tag CSP. They do not use the spec's separate-origin sandbox proxy. Code Mode's sandbox works the same way, with a worker inside so busy code can't block the page.
