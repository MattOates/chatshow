# Code Mode

Code Mode lets the model call tools from sandboxed JavaScript. Enable it with `code-mode`, `codeMode = true` or `{ timeoutMs }`, or `--code-mode` in the CLI. An agent config's `codeMode` takes precedence. It is off by default.

The model receives one tool, `run_code`, with a generated TypeScript API of the enabled tools:

- MCP tools are grouped by server, such as `mem.weather({ city })`.
- Skills and sub-agents are under `host`.
- Argument types, ranges and defaults come from input schemas. Return types come from output schemas, falling back to text.

The model writes an async function body. Loops, joins and filtering run in the sandbox; only the return value and `console.log` output enter the model's context. The Context panel shows the generated API.

Each tool call passes through the host's approval policy and appears under the `run_code` card. Declined and failed calls throw errors that the code can catch.

## Sandbox

In the browser, code runs in a worker inside an iframe with an opaque origin and a CSP that blocks network access. The worker prevents busy loops from freezing the page. Outside the browser, Code Mode uses QuickJS in WebAssembly, through the optional `quickjs-emscripten` peer dependency (`npm i quickjs-emscripten`).

Neither sandbox provides network, storage, file access or eval. Each run gets a fresh sandbox and a 30-second limit, configurable with `timeoutMs`. **Stop** ends the run.

## Background

Code Mode follows Cloudflare's [Code Mode](https://blog.cloudflare.com/code-mode/) and Anthropic's [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp). There is no MCP standard for it yet; [SEP-1928](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/1928) proposes a server-side version. Chatshow runs it on the client, allowing code to combine tools from multiple servers under the host's approval policy.
