# AG-UI agents

An [AG-UI](https://docs.ag-ui.com) agent (LangGraph, CrewAI, Mastra, ADK, Pydantic AI…) can run the loop on its server instead of a model in the page. Chatshow stays the browser for it:

- **Opt-in.** `@ag-ui/client` is an optional peer dependency. `npm i @ag-ui/client` turns it on, and it's loaded (`chatshow/agui`, its own chunk) only when an AG-UI agent is set. Without it the main bundle has no AG-UI code.
- **Configured from outside.** Set `agui-url` (or `aguiUrl`, or `--agui <url>` in the CLI), or give an agent config `agui: { url, headers? }`; the agent's own wins.
- **Your MCP servers become its tools.** Switched-on MCP, skill and sub-agent tools go as AG-UI frontend tools. When the agent calls one, the host asks (the usual tool approval), runs it and sends the result in the next run. The agent's own tool calls show as read-only tool cards.
- **Context and state.** Instructions, server instructions, MCP App context and the skills index go as AG-UI `context`. Shared state (`STATE_SNAPSHOT`/`STATE_DELTA`) is kept per thread, shown in the Context panel, sent back on each run and fired as `chatshow-state`. Steps and activity show while it works; subagent and cancelled runs show as notices; `CUSTOM`/`RAW` events go to `chatshow-log`.
- **Human-in-the-loop interrupts** (`RUN_FINISHED` with `outcome.type: "interrupt"`). Each interrupt becomes a dialog: one about a tool call is a tool approval (answered `{ approved: true|false }`), one with a `responseSchema` is a form, anything else is a confirm (`{ confirmed: true }`). Dismissing one answers `cancelled`. `expiresAt` is shown and enforced, several interrupts are asked one after another and resumed together, and open interrupts survive a reload.

Stop, retry, edit and **New chat** work as with a model. The thread, its state and open interrupts are saved with the conversation.
