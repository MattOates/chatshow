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
4. Run `make check` and open a pull request against `main`. Write its title as a [Conventional Commit](https://www.conventionalcommits.org), such as `feat: add a theme token` or `fix(tui): keep the scroll position`: the title decides the next version, and CI checks it. Commits inside the PR can say what you like: they're squashed into one, with their messages as its description. Only a `BREAKING CHANGE:` line in one of them counts as well.

| PR title | Releases, if the package changed |
|---|---|
| `feat: …` | A minor version |
| `fix: …`, `perf: …` | A patch |
| `feat!: …` (a breaking change) | A minor version until 1.0 |
| `docs: …`, `test: …`, `ci: …`, `chore: …`, `build: …`, `refactor: …`, `style: …` | Nothing |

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

## Releases

Merging a change to the package releases it: one that touches `src/`, `themes/` or `package.json`, under a title that calls for a version. Changes to only the site, docs, tests or CI never release, whatever their title. [semantic-release](https://semantic-release.gitbook.io) reads the merged commits since the last version tag, then publishes to npm, tags the commit and writes the GitHub release. There's no version to bump: `package.json` says `0.0.0-development`, and the real version is set while publishing.

Maintainers: check the title before you merge, and keep it as the first line of the squashed commit. Don't run `npm publish` or push version tags by hand.
