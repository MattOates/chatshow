# Chatshow: `make` lists the targets. New here? `make web`, then `make check` before a pull request.
# The library is the TypeScript in src/; Python (uv) is only needed for `make fastmcp` and `make test-all`.
#
# The demos use the site's demo MCP server (tools, prompts,
# resources, skills, an MCP App); in the terminal it runs over stdio.
#
#   make web                                   browser demo at http://localhost:5173
#   make terminal                              full-screen chat, like the web component (needs ANTHROPIC_API_KEY)
#   make plain                                 line-by-line chat
#   make terminal MODEL=openai-compatible:llama3.2 BASE_URL=http://localhost:11434/v1   e.g. Ollama
#   make terminal SERVER=http://127.0.0.1:8765/mcp   also connect to `make fastmcp` (or any MCP URL)
#   make terminal AGUI=http://localhost:8000/        a remote AG-UI agent runs the loop
#   make terminal CHAT=http://localhost:3000/api/chat  your backend runs the loop (a `useChat` route)
#   make terminal CODE_MODE=1                        the model writes code against its tools (Code Mode)

MODEL ?= anthropic:claude-opus-5-5
BASE_URL ?=
AGENT ?= site/demo-agent
SERVER ?=
AGUI ?=
CHAT ?=
CODE_MODE ?=
CLI_ARGS = $(AGENT) --model $(MODEL) $(if $(BASE_URL),--base-url $(BASE_URL)) $(foreach s,$(SERVER),--server $(s)) $(if $(AGUI),--agui $(AGUI)) $(if $(CHAT),--chat $(CHAT)) $(if $(CODE_MODE),--code-mode)

.DEFAULT_GOAL := help
.PHONY: help install web terminal plain build check test test-unit test-all fastmcp site docs typecheck clean

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{ printf "  \033[1m%-10s\033[0m %s\n", $$1, $$2 }'
	@printf "\n  Variables: MODEL=$(MODEL)  BASE_URL=$(BASE_URL)  AGENT=$(AGENT)\n"

node_modules: package.json package-lock.json
	npm install
	@touch node_modules

install: node_modules ## Install dependencies

web: node_modules ## Browser demo: the site with a live chat and an in-page demo server
	npm run dev

# Keeps installed agents, server choices and the conversation between runs, like the browser's localStorage.
STORE = --localstorage-file=.chatshow-storage

terminal: dist/cli.js key ## Terminal demo: the full-screen chat (menus, servers, cards) with the demo server over stdio
	node $(STORE) --experimental-ffi --no-warnings=ExperimentalWarning dist/cli.js $(CLI_ARGS)

plain: dist/cli.js key ## Terminal demo as a line-by-line chat
	node $(STORE) dist/cli.js $(CLI_ARGS) --plain

dist/cli.js: node_modules $(wildcard src/*.ts)
	npm run build

.PHONY: key
key:
	@[ -n "$(AGUI)$(CHAT)" ] || case "$(MODEL)" in anthropic:*) [ -n "$$ANTHROPIC_API_KEY" ] || { echo "Set ANTHROPIC_API_KEY, or pick another model: make $(MAKECMDGOALS) MODEL=openai-compatible:<model> BASE_URL=<url>"; exit 1; };; esac

build: node_modules ## Build the library (dist/)
	npm run build

typecheck: node_modules ## Type-check the library and the site
	npx tsc --noEmit && npx tsc --noEmit -p site

# Builds first: one test checks the built bundle.
check: typecheck build test ## Everything a pull request has to pass

test: node_modules ## Run the tests (needs Chrome; the FastMCP ones skip)
	npm test

test-unit: node_modules ## Run the tests that don't need Chrome
	npm run test:unit

# Its own port, so it doesn't clash with a running `make fastmcp`.
TEST_PORT = 8766

test-all: node_modules ## Run every test, starting and stopping the FastMCP server (needs uv)
	@cd test/fastmcp && uv sync --quiet
	@PORT=$(TEST_PORT) test/fastmcp/.venv/bin/python test/fastmcp/server.py & pid=$$!; trap "kill $$pid" EXIT; \
	for i in $$(seq 60); do curl -s -o /dev/null http://127.0.0.1:$(TEST_PORT)/mcp && break; sleep 0.5; done; \
	FASTMCP_URL=http://127.0.0.1:$(TEST_PORT)/mcp npx vitest run

fastmcp: ## Start the Python FastMCP test server by itself (needs uv)
	npm run fastmcp

site: node_modules ## Build the project site and API docs into _site/
	npm run site

docs: node_modules ## Build the API docs only
	npm run docs

clean: ## Remove build output
	rm -rf dist _site
