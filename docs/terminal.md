# In the terminal

The element is a view over `ChatHost` (from the main entry): agents, servers, the conversation, dialogs as plain data, and what's kept on the device. The terminal views render the same host, so they have the same features.

```sh
npx chatshow ./my-agent --model anthropic:claude-opus-5-5          # ANTHROPIC_API_KEY
npx chatshow --model openai-compatible:llama3.2 --base-url http://localhost:11434/v1 --server https://example.com/mcp
npx chatshow ./my-agent --model anthropic:claude-opus-5-5 --plain      # line-by-line chat
npx chatshow ./my-agent --model anthropic:claude-opus-5-5 --code-mode  # Code Mode, in QuickJS (npm i quickjs-emscripten)
npx chatshow --agui http://localhost:8000/ --server https://example.com/mcp   # an AG-UI agent runs the loop (npm i @ag-ui/client)
```

`npx chatshow` opens the full-screen UI below (with Bun, or Node 26.4+, which it starts with `--experimental-ffi`); piped, or with `--plain`, it's a line-by-line chat. State lasts for the session. Run Node with `--localstorage-file=<path>` to keep it between runs, like the browser's localStorage (`make terminal` and `make plain` do).

`--chat <url>` uses [your own backend](backend.md), a `useChat` route, instead of a model.

**`chatshow/tui`** is `<chat-show>` as an [OpenTUI](https://opentui.com) renderable, to drop into any OpenTUI layout. It takes the element's properties (`model`, `aguiUrl`, `codeMode`, `agent`, `servers`, `fetch`, `toolApproval`, `storageKey`, `placeholder`) and has its methods (`send`, `stop`, `clear`, `retry`, `switchAgent`). It emits `message`, `error` and `log`. Its `host` is the `ChatHost` behind it.

- The header has the agent menu, Servers, Context, model settings and new chat. You can click it or use F2–F5 and Ctrl+N.
- Replies are streamed markdown, with thinking and tool calls (task status, progress, results; click to expand). Code Mode's `run_code` shows its code collapsed, with the calls it made marked `↳` under it; an AG-UI agent's current step shows in the status line.
- The agent menu covers installed, page and offered agents, Load agent folder…, updates and removal.
- The Servers panel shows Server Cards, on/off, tools, events, offered agents, retry and remove. Add server… previews the card.
- The Context panel shows system prompt sections, tool toggles and token counts.
- The composer has `/` prompts and `@` resources. Ctrl+O attaches a file. ↑ edits your last message and Ctrl+R retries.
- Dialogs are the element's: approvals with always-allow, elicitation forms and URLs, AG-UI interrupts, prompt arguments with completions, model settings, and the agent install review.

It needs `@opentui/core` (an optional peer dependency) and Bun, or Node 26.4+ with `--experimental-ffi`.

```ts
import { createCliRenderer } from '@opentui/core';
import { ChatShowRenderable } from 'chatshow/tui';
const renderer = await createCliRenderer({ exitOnCtrlC: true });
const chat = new ChatShowRenderable(renderer, { model, agent: './my-agent/AGENTS.md', servers, colors: { accent: '#ffb86c' } });
renderer.root.add(chat);
chat.on('message', (messages) => save(messages));
```

**`chatshow/node`** has the pieces under it:
- `nodeHost()` is a `ChatHost` that starts stdio servers from `mcp.json` with their `env` and `cwd`. It takes the same options (`aguiUrl`, `codeMode`, …).
- `quickjsSandbox` is Code Mode's sandbox outside the browser, the default there.
- `loadAgentDir` and `readDir` read agent folders from disk.
- `readFileAttachment` turns a file into an attachment.
- `repl` is a line-by-line chat that asks dialogs as questions.

For any other UI, render `host.items` and `host.dialog` on `change`, and call the host's methods.

```ts
import { loadAgentDir, repl, createModel } from 'chatshow/node';
await repl({ model: await createModel({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: process.env.ANTHROPIC_API_KEY }), agent: await loadAgentDir('./my-agent') });
```

In the terminal, stdio servers run. MCP Apps (they need a browser) and OAuth sign-in (pass `headers` or a `fetch`) are browser-only.
