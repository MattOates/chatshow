# Contributing to Chatshow

Bug reports, fixes, new standards and documentation are all welcome. Please be kind and assume good intent.

## Set up

You need [Node](https://nodejs.org) 26.4 or later (`nvm use` picks it up) and Chrome. You don't need Python, or an API key to run the tests.

```sh
git clone https://github.com/MattOates/chatshow.git && cd chatshow
make web      # installs dependencies and serves the live demo at http://localhost:5173
make check    # type-check, test and build
```

`make` lists every target. On Windows, use WSL, or the `npm run` scripts in `package.json`.

## Make a change

1. For anything larger than a fix, open an issue first. [AGENTS.md](AGENTS.md) says what belongs in Chatshow and what doesn't: it stays a configurable component, with no agent, prompt or app features of its own.
2. Read the layout and conventions in [AGENTS.md](AGENTS.md). Coding agents read the same file (Claude Code through `CLAUDE.md`). You're responsible for what your agent writes.
3. Add a test for the behaviour, and update `docs/` if you changed the public API.
4. Run `make check` and open a pull request against `main`.

## Try it

```sh
make web                                         # in the browser
make terminal                                    # full-screen terminal chat with the demo server (ANTHROPIC_API_KEY)
make plain                                       # the same, line by line
make terminal MODEL=openai-compatible:llama3.2 BASE_URL=http://localhost:11434/v1   # e.g. Ollama
make terminal AGENT=path/to/folder               # your own agent
make terminal SERVER=http://127.0.0.1:8765/mcp   # another MCP server, e.g. `make fastmcp`
make terminal AGUI=http://localhost:8000/        # a remote AG-UI agent
make terminal CODE_MODE=1                        # Code Mode
```

## Tests

- **`unit`** runs in Node with happy-dom: the host with a scripted model, the element's shadow DOM, the terminal component, AG-UI and Code Mode in QuickJS. `make test-unit` runs only these.
- **`browser`** runs what needs a real browser (Code Mode's iframe sandbox, and the chat in a Chakra UI app) in headless Chrome, using your installed Chrome.
- **FastMCP:** `make test-all` also starts `test/fastmcp/server.py`, a [FastMCP](https://gofastmcp.com) server that exercises every MCP feature the host supports, and tests against it. It needs [uv](https://docs.astral.sh/uv/). `make fastmcp` runs the server by itself, to add in the demo's **Servers** panel.

## Docs and site

`make site` builds the landing page and the API reference into `_site/`. Every push to `main` publishes them to [GitHub Pages](https://mattoates.github.io/chatshow/).

## Releasing (maintainers)

1. Set the new version with `npm version <version> --no-git-tag-version`, and `VERSION` in `src/version.ts` to match.
2. Commit that to `main`, then tag it: `git tag v<version> && git push origin v<version>`.
   The release workflow tests and builds it, publishes it to npm, then creates the GitHub release with the same package attached.

Don't run `npm publish` by hand. The workflow signs in to npm as a [trusted publisher](https://docs.npmjs.com/trusted-publishers), so there's no token to keep.
