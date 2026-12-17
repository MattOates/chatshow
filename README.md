# Chatshow

[![npm](https://img.shields.io/npm/v/chatshow)](https://www.npmjs.com/package/chatshow)
[![Release](https://img.shields.io/github/v/release/MattOates/chatshow)](https://github.com/MattOates/chatshow/releases/latest)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-blue)](https://mattoates.github.io/chatshow/api/)
[![Live demo](https://img.shields.io/badge/demo-live-brightgreen)](https://mattoates.github.io/chatshow/)
[![CI](https://github.com/MattOates/chatshow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/MattOates/chatshow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/MattOates/chatshow)](https://github.com/MattOates/chatshow/blob/main/LICENSE)

`<chat-show>` is a browser for MCP servers, packaged as a web component.

Like any chat show, it has a host and guests. MCP servers come on as guests and show what they can do: their tools, apps, skills and agents. The host keeps the conversation going and shows the audience everything, including exactly what the model sees.

**The idea:** an agentic app should ship the way a website does, as one thing you deploy: a single MCP server. That server carries the app's tools, its UI (MCP Apps), its long-running work (Tasks), its know-how (Skills), and the agent itself (an agent config served as a skill). The host is the browser: point it at the server and it runs the whole app, the way a browser runs a site from one URL.

That only works if hosts implement the standards. As on the early web, a standard nobody renders is a standard nobody can use. So Chatshow targets exactly the parts most hosts skip: the MCP extensions beyond Apps, agents offered by servers, and the agent config formats. It runs entirely in the browser with no backend, and stays small enough that you build your own product around it (see [How it compares](#how-it-compares)).

**Open and unopinionated.** It's a building block, not a product with opinions to work around:
- It has no built-in agent, prompt or model; whatever the page and servers provide is what runs.
- It takes any AI SDK model, or a remote [AG-UI](docs/ag-ui.md) agent that runs the loop itself, or [your own AI SDK backend](docs/backend.md).
- Every colour, font and radius is an MCP Apps token, and every region is a CSS `::part`.
- The pieces it's built from (`ChatHost`, `loadAgent`, `McpConnection`, `runAgent`, `mountApp`) are exported, so you can build a different UI on the same host logic, in the browser or [the terminal](docs/terminal.md).
- Extras stay out of the bundle until you turn them on: AG-UI (`@ag-ui/client`), Code Mode in the terminal (`quickjs-emscripten`), the terminal UI (`@opentui/core`) and the model providers are optional peer dependencies.

## Install

```sh
npm install chatshow
```

Then put it in a page:

```html
<script type="module">
  import 'chatshow';
  const chat = document.querySelector('chat-show');
  chat.servers = [{ name: 'docs', url: 'https://example.com/mcp' }];
</script>
<chat-show style="height: 600px"></chat-show>
```

Bundle it with Vite or similar, or import it from `https://esm.sh/chatshow?bundle` without a bundler, and that's a working chat. People pick a model and enter a key under ⚙ if you install the providers (`npm install @ai-sdk/anthropic @ai-sdk/openai-compatible`), or you set `model` yourself. Everything else is a property, an event, a token or an exported function.

| Guide | |
|---|---|
| [Using `<chat-show>`](docs/usage.md) | Properties, methods, events, storage, attachments and browser limits |
| [Theming](docs/theming.md) | Design tokens, CSS parts and slots; Material 3, Primer and Chakra UI v3 mappings |
| [React and Chakra UI](docs/react.md) | Typed TSX, Next.js, and following your Chakra v3 theme |
| [Your own backend](docs/backend.md) | A front end for a `useChat` route, mixed with MCP servers |
| [In the terminal](docs/terminal.md) | The CLI, the OpenTUI component and the Node API |
| [Code Mode](docs/code-mode.md) | The model writes code against its tools, in a sandbox |
| [AG-UI agents](docs/ag-ui.md) | A remote agent runs the loop |
| [API reference](https://mattoates.github.io/chatshow/api/) | Every export, generated from the source |

## What it supports

### MCP extensions

[Extensions](https://modelcontextprotocol.io/extensions/overview) are how MCP grows beyond tools: since protocol 2026-07-28 they're an official part of it, negotiated per connection.

| Extension | Stage | In Chatshow |
|---|---|---|
| **MCP Apps** `io.modelcontextprotocol/ui` | Stable | `ui://` tool UIs render in sandboxed iframes, with a CSP taken from `_meta.ui.csp`. They get `tools/call`, messages, model context, links, downloads, fullscreen, and your theme (the tokens *are* the Apps style variables). |
| **Tasks** `io.modelcontextprotocol/tasks` | Beta | Long calls become tasks: polled, `input_required` → elicitation → `tasks/update`, and cancel. They can run in the background while the chat continues, and they survive reloads. |
| **Skills over MCP** `io.modelcontextprotocol/skills` | Beta | Skills from servers (verified by digest) and from local `SKILL.md` folders, with progressive disclosure. People approve each skill once per content version. |
| Server Cards | Beta | A server's card (`<url>/server-card`) shows its title, version, description, icon and website in the add-server form before connecting, in the Servers panel, and beside each server in agent install reviews. Cards are shown, never trusted: the live connection decides what a server can do. |
| Events `io.modelcontextprotocol/events` | Beta | The Servers panel lists a server's events; people subscribe one at a time, filling in its arguments. Delivery is by push (`events/stream`) when offered, else poll (`events/poll`, at the server's pace, 1 s floor), resuming from the last cursor, which is saved on the device so events sent while the page was closed still arrive. Each event starts a turn, labelled as server data and not a request from the user, so tool approval still applies. Webhook delivery needs a backend. |
| File uploads `io.modelcontextprotocol/files` | Experimental | Tool arguments marked `x-mcp-file` take the person's attachments. The model sees only file names; the person approves each send; the bytes go inline within the server's `maxInlineBytes`, or to the upload target it returns (https only, no redirects, no cookies), then the call is retried. |
| OAuth Client Credentials, Enterprise-Managed Authorization | Stable | No. Client credentials are for machine-to-machine use and would put a secret in the page; enterprise auth needs an identity provider token exchange that belongs in your backend. Pass a `fetch` that adds the token instead. |

### One server, one app

On top of the extensions, Chatshow adds one convention, which makes a single server a complete app: **agents offered by MCP servers**. A server offers an agent by serving a skill whose folder also holds an agent config (see below), naming the servers it needs, which is usually just itself. The skill still works as an ordinary skill in other hosts. Offers appear in the agent menu, and installing one opens a review: the person ticks which of the package's MCP servers to trust, while stdio servers and custom headers are always dropped. Installed agents are pinned snapshots, stored by content hash. When the server's copy changes, the agent shows **Update**, and the person reviews a list of changes before anything runs.

### Agent config standards

Point `agent-src` at one, pass files, or let people load a folder. Sub-agents become `delegate_<name>` tools.

| Standard | Files read |
|---|---|
| [AGENTS.md](https://agents.md), with the [agentsstandard](https://agentsstandard.com) tiers | `AGENTS.md` (root, `.agents/`, sub-directories), `llms.txt` |
| [.agents protocol](https://dotagentsprotocol.com) | `.agents/` with sub-agents, models and skills |
| [Agent Skills](https://agentskills.io) | `SKILL.md` folders |
| [Google ADK](https://adk.dev/agents/config/) | `root_agent.yaml` |
| [Agent Format](https://agentformat.org) | `.agf.yaml` |
| [Agent Plugins 1.0](https://agent-plugins.org) | `plugin.json`, with its `skills/` and `mcp.json` |
| MCP server configs | `mcp.json`, `.mcp.json`, `mcp-settings.json` |

### Core MCP

Protocol 2026-07-28, falling back to 2025-era servers automatically:
- **Tools:** structured output, list changes, progress, cancellation, and approval driven by annotations.
- **Prompts** as `/` commands, with argument completion.
- **Resources** as `@` attachments, alongside pasted and dropped files.
- **Elicitation:** forms rendered from the JSON Schema, and URL mode, shown with consent.
- **OAuth:** PKCE, with CIMD or DCR, in a popup.
- No roots, sampling or logging: [SEP-2577](https://modelcontextprotocol.io/seps/2577-deprecate-roots-sampling-and-logging) deprecated them, and new clients shouldn't add them. Servers that need a model call their provider; server logs belong on stderr or OpenTelemetry.

### Everything the model sees, shown

- **No built-in agent, no host prompt.** Unless the page sets an `agent`, the header shows **Select agent**: no agent, the page's agent, installed agents, or **Load agent folder…**, which is reviewed like a server's package.
- **Which servers are in use.** With no agent or the page's agent, the page's `servers` and the person's own servers are in use. An installed agent uses only its own.
- **The Servers panel** lists every connection: where it came from (`page`, `you`, `agent “X”`), whether it's in use, its status, and everything it offers. People add, remove, sign in to and switch off servers, and switch off single tools.
- **The Context panel** shows exactly what the next model call gets: the system prompt in labelled sections (agent, each server's instructions, app context, skills index), and every tool with its switch. With [Code Mode](docs/code-mode.md) on, it shows the TypeScript API the model writes code against; with an [AG-UI agent](docs/ag-ui.md), the agent's endpoint and shared state. With [your own backend](docs/backend.md), it shows what the page sends; the backend's own prompt and tools can't be seen from here.
- **Models:** any [AI SDK](https://ai-sdk.dev) `LanguageModel`, or the built-in settings (Anthropic, or any OpenAI-compatible endpoint). The host runs the agent loop itself, which is what lets Tasks, elicitation and Apps work mid-turn. Or an [AG-UI agent](docs/ag-ui.md) runs the loop on its server, and the host runs your MCP tools for it. [Your own backend](docs/backend.md) can do the same over the AI SDK's chat protocol.

## How it compares

Chatshow is a browser, not a portal. LibreChat, Open WebUI and Langdock are complete applications that you deploy or subscribe to, and their features live in the app. In Chatshow the features live in the MCP server, and the host's job is to support every standard that server can use. It's also a component, so it can sit inside your own product.

| | Chatshow | [LibreChat](https://www.librechat.ai) | [Open WebUI](https://openwebui.com) | [Langdock](https://langdock.com) | [CopilotKit](https://copilotkit.ai) |
|---|---|---|---|---|---|
| What it is | Web component | Self-hosted app | Self-hosted app | Hosted platform | React framework |
| Drops into your page | One tag, any framework | — | — | — | React |
| Needs a backend | No | Yes | Yes | Theirs | Depends on setup |
| MCP Apps | ✓ | ✓ (v0.8.9, opt-in) | ✓ (v0.13) | ✓ | ✓ (AG-UI middleware) |
| MCP Tasks | ✓ | — | — | — | — |
| MCP Events, Server Cards, file uploads | ✓ | — | — | — | — |
| Skills over MCP | ✓ | Its own skill uploads | `SKILL.md` import | — | — |
| Agent configs | `AGENTS.md`, `.agents`, ADK, Agent Format, Agent Skills, Agent Plugins, mcp.json | Agent Plugins (experimental), `librechat.yaml` | — | — | — |
| Agents offered by servers | ✓ (reviewed, versioned) | — | — | — | — |
| Shows the full prompt and tool list | ✓ | — | — | — | — |
| Accounts, admin, sharing | — | ✓ | ✓ | ✓ | — |
| Server-side history and search | — | ✓ | ✓ | ✓ | — |
| Knowledge bases (RAG), web search, code execution | — | ✓ | ✓ | ✓ | — |
| stdio MCP servers | — (browser) | ✓ | Through mcpo | — | Through its runtime |

Checked against each project's docs and the [official extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix) in December 2026. A dash means we found no documentation of it, not proof it's missing; corrections are welcome. End-user hosts such as Claude, ChatGPT and VS Code also render MCP Apps, but you can't embed them.

### What it leaves to you, on purpose

The rows where Chatshow has a dash are app concerns. They depend on your users, data and infrastructure, and they're what you build on top:
- **Accounts, sharing, admin and quotas:** the element has no notion of users. Your app owns identity and passes the element a `model` and `servers` per user.
- **History across devices, and search:** the element keeps one conversation on the device. Listen for `chatshow-message` and store `detail.messages` wherever you like.
- **RAG, web search and code execution:** these come in as MCP servers, the same way as any other tool.
- **stdio servers and secrets:** these need a process and a vault. Run them behind your backend and expose them over HTTP, or route traffic through `fetch`.
- **Model routing, spend limits and keys:** pass a `model` that calls your own backend.

## Contributing

Contributions are welcome. With Node 26.4+ and Chrome installed:

```sh
git clone https://github.com/MattOates/chatshow.git && cd chatshow
make web      # the live demo at http://localhost:5173; no API key needed to look around
make check    # everything a pull request has to pass
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers the workflow. [AGENTS.md](AGENTS.md) covers the code layout, the project's intent and its boundaries, for people and for coding agents such as Claude Code and Codex.

The library is the TypeScript in `src/`. The Python in `test/fastmcp/` is only a test server; you don't need Python to use Chatshow or to work on most of it.

## License

[MIT](LICENSE)
