# AG-UI agents

An [AG-UI](https://docs.ag-ui.com) agent runs the loop on its server. Chatshow renders its responses, handles approvals and runs frontend tools.

Install the optional peer dependency:

```sh
npm i @ag-ui/client
```

Set `agui-url`, the `aguiUrl` property, or `--agui <url>` in the CLI. An agent config can also set `agui: { url, headers? }`, which takes precedence. The client loads through `chatshow/agui` only when an AG-UI agent is configured.

## Tools and context

Enabled MCP, skill and sub-agent tools are sent as AG-UI frontend tools. When the agent calls one, the host applies its tool approval policy, executes it and sends the result in the next run. The agent's server-side tool calls appear as read-only cards.

Agent instructions, server instructions, MCP App context and the skills index are sent as AG-UI `context`. Shared state (`STATE_SNAPSHOT`/`STATE_DELTA`) is stored per thread, shown in the Context panel, sent back on each run and emitted as `chatshow-state`.

Steps and activity appear during a run. Subagent and cancelled runs appear as notices. `CUSTOM` and `RAW` events are emitted as `chatshow-log`.

## Interrupts

A `RUN_FINISHED` event with `outcome.type: "interrupt"` opens a dialog:

| Interrupt | Dialog and response |
|---|---|
| Tool call | Tool approval: `{ approved: true\|false }` |
| `responseSchema` | Form matching the schema |
| Other | Confirmation: `{ confirmed: true }` |

Dismissal answers `cancelled`. Expiration times (`expiresAt`) are displayed and enforced. Multiple interrupts are presented in sequence and resumed together.

Stop, retry, edit and **New chat** work as with a model. The thread, shared state and unanswered interrupts are saved with the conversation and restored after a reload.
