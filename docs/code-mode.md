# Code Mode

Off unless you turn it on (`code-mode`, `codeMode = true` or `{ timeoutMs }`, `--code-mode`, or `codeMode` in an agent config, which wins). The model then gets one tool, `run_code`, whose description is a TypeScript API of the switched-on tools: one namespace per server (`mem.weather({ city })`), skills and sub-agents under `host`, argument types, ranges and defaults from the input schemas, and return types from output schemas (else the result's text). It writes the body of an async function; loops, joins and filtering happen in code, and only what it returns (plus `console.log` lines) comes back into its context.

- **Every call still goes through the host.** Each one the code makes shows as its own card under the `run_code` card and gets the usual approval; a declined or failed call throws in the code, which can catch it.
- **Sandboxed.** In the browser, a sandboxed iframe (opaque origin, a CSP allowing no network) runs the code in a worker, so a busy loop can't freeze the page. Outside it, QuickJS in WebAssembly, the optional peer `quickjs-emscripten` (`npm i quickjs-emscripten`). Neither has network, storage, files or eval: only the tool functions. Each run gets a fresh sandbox and a 30 s limit (`timeoutMs`); Stop ends it.
- **Shown.** The Context panel shows the generated API.

There's no MCP standard for this yet. It follows Cloudflare's [Code Mode](https://blog.cloudflare.com/code-mode/) and Anthropic's [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp); [SEP-1928](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/1928) proposes a server-side version. Client-side, the code can combine tools from several servers, and people still approve each call.
