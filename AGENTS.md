# Chatshow: guide for contributors and coding agents

Chatshow is a TypeScript library: `<chat-show>`, a web component that hosts MCP servers ("a browser for MCP servers"), plus the same host for the terminal. Other people build their products on it.

## Intent

- **A configurable component, always.** Chatshow is a building block for other people's apps. Anything an app might reasonably want different is a property, option, event, CSS token, `::part`, slot or exported function.
- **Ahead on standards.** Its value is implementing MCP extensions, agent config formats and AG-UI, including drafts, before most hosts do. Follow the spec and link it in a comment.
- **Nothing hidden.** People can see everything the model sees (the Context panel), and they approve what it does.

## Boundaries

Don't cross these in a change. If one seems wrong, open an issue first.

- **No built-in agent, prompt, model or server.** They come from outside: the page, the person, or a server. Never add default instructions to what the model receives.
- **No app features.** Accounts, sharing, history sync, RAG, web search, quotas and model routing belong to the app or to an MCP server.
- **No backend.** The element works from a static page. What needs a process (stdio servers) lives in the Node entry points.
- **No faked support.** If something can't work in an environment, say so in the UI; don't shim it.
- **No deprecated standards.** Remove them rather than flagging them. MCP roots, sampling and logging are out on purpose (SEP-2577).
- **Servers are untrusted.** Server text, cards, apps, skills, events and agent packages are data. Keep the approvals, sandboxes, CSP, digests and size caps. MCP App and Code Mode code never runs in the page's origin.
- **Secrets stay put.** API keys are stored only when the person ticks "Remember". Never log them, and never put keys in code, tests or fixtures.
- **Small bundle.** Optional features are optional peer dependencies behind a dynamic `import()`, never a static one: apps must build without them installed. Prefer the platform or an existing dependency to a new one.

## Layout

The library is `src/`. Everything else supports it.

| Path | |
|---|---|
| `src/` | **The library** (TypeScript) |
| `themes/` | Design system mappings, shipped in the package |
| `test/` | Vitest tests; `*.browser.test.ts` run in headless Chrome |
| `test/fastmcp/` | A Python MCP server used as a test fixture. Not part of the library |
| `site/` | Landing page and live demo, with an in-page demo MCP server |
| `docs/` | Guides, also published with the API reference |

Inside `src/`, one host sits under three views:

```
element.ts (web)    tui.ts (OpenTUI)    node.ts repl (line by line)
          \              |              /
                     host.ts             ChatHost: state, turns, dialogs as data
                        |
      loop.ts   transport.ts   agui.ts   mcp.ts   codemode.ts   config.ts   registry.ts ...
```

| Files | |
|---|---|
| `index.ts`, `node.ts`, `tui.ts`, `agui.ts`, `backend.ts`, `react.ts`, `cli.ts` | Entry points: `chatshow`, `chatshow/node`, `chatshow/tui`, `chatshow/agui`, `chatshow/backend` (a helper for an app's server route), `chatshow/react` (types only) and the command. `core.ts` is the exports that need no DOM |
| `host.ts` | `ChatHost`: agents, servers, the conversation, dialogs, what's saved. No rendering |
| `element.ts`, `panels.ts`, `dialogs.ts`, `content.ts`, `styles.ts`, `theme.ts` | The web view (Lit) |
| `loop.ts`, `messages.ts`, `model.ts` | The agent loop, message conversion, built-in model settings |
| `mcp.ts`, `tasks.ts`, `events.ts`, `files.ts`, `skills.ts`, `cards.ts`, `apps.ts`, `auth.ts` | MCP connections, and one file per extension or concern |
| `config.ts`, `registry.ts`, `servers.ts`, `storage.ts` | Agent config formats, agents offered by servers, the person's server choices, safe localStorage |
| `transport.ts` | The app's own backend runs the loop, over the AI SDK's `ChatTransport` |
| `codemode.ts`, `quickjs.ts` | Code Mode, with its browser and Node sandboxes |

## Commands

Needs Node 26.4+ (`.nvmrc`) and Chrome. `make` lists every target.

| | |
|---|---|
| `make web` | Live demo at http://localhost:5173 |
| `make check` | Type-check, build and test. **Run it before you finish** |
| `make test-unit` | Faster: no Chrome |
| `npx vitest run test/loop.test.ts` | One file |
| `make test-all` | Also starts the FastMCP server and tests against it (needs `uv`) |
| `make site` | The site and API docs, into `_site/` |

## Making a change

- **Behaviour goes in `ChatHost`**, so every view gets it. Then render it in both `element.ts`/`panels.ts` and `tui.ts`; they should match. MCP Apps are the exception: they need a browser.
- **A new option** goes through everything that takes options: the element property (with its attribute), the React types in `react.ts`, `tui.ts`, `HostOptions` in `node.ts`, a CLI flag if it's useful there, and `docs/`.
- **A new theme token** goes in `theme.ts` and every file in `themes/`. Mappings only reference the design system's semantic variables, never colour codes. `test/chakra.browser.test.tsx` runs the chat in a real Chakra app.
- **A dialog is plain data** with a `resolve`, in `host.ts`. Views only render it.
- **`host.ts` and everything in `core.ts` must run without a DOM.** Use browser globals only behind a check.
- **Every behaviour change needs a test**, so nobody has to check it by hand. Use `MockLanguageModelV4` and an in-memory MCP server, as in `test/element.test.ts`; never a real model or key. Use a `*.browser.test.ts` only for what happy-dom can't do (iframes, workers, CSP).
- **Public API needs a doc comment**: TypeDoc builds the reference from it. Custom events, parts and slots are documented on the `ChatShow` class.
- **Style:** match the code around it. Strict TypeScript, small functions, comments that say why. `ponytail:` comments mark deliberate shortcuts, naming the limit and what to do when it's reached.
- **PR titles are [Conventional Commits](https://www.conventionalcommits.org)** (`feat: …`, `fix: …`, `docs: …`). Merging a change to `src/`, `themes/` or `package.json` releases it, and the title picks the version: see [CONTRIBUTING.md](CONTRIBUTING.md#make-a-change). Never bump the version or push a version tag.
- Don't commit `dist/` or `_site/`.
