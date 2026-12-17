#!/usr/bin/env node
/// <reference types="node" />
// `chatshow [agent-folder] --model anthropic:claude-opus-5-5 [--server https://…/mcp] [--yes]`
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { DefaultChatTransport } from 'ai';
import { createModel, loadAgentDir, repl, type ModelSettings } from './node.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', short: 'm' },
    'base-url': { type: 'string' },
    agui: { type: 'string' },
    chat: { type: 'string' },
    'code-mode': { type: 'boolean' },
    server: { type: 'string', short: 's', multiple: true },
    yes: { type: 'boolean', short: 'y' },
    plain: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help || (!values.model && !values.agui && !values.chat)) {
  console.log(`Usage: chatshow [agent-folder] (--model <provider>:<model> | --agui <url> | --chat <url>) [options]

  agent-folder        AGENTS.md, plugin.json, .agents/, root_agent.yaml, .agf.yaml, mcp.json, SKILL.md folders…
  -m, --model         anthropic:<model> (ANTHROPIC_API_KEY), or openai-compatible:<model> with --base-url (OPENAI_API_KEY)
      --base-url      endpoint for openai-compatible (OpenAI, OpenRouter, Ollama, LM Studio…)
      --agui <url>    a remote AG-UI agent runs the loop instead of a model (npm i @ag-ui/client)
      --chat <url>    your backend runs the loop, over the AI SDK's chat protocol (a useChat route)
      --code-mode     the model writes code against its tools, run in QuickJS (npm i quickjs-emscripten)
  -s, --server <url>  an extra MCP server (repeatable)
  -y, --yes           run tools without asking (default: ask unless a tool is read-only)
      --plain         line-by-line chat instead of the full-screen UI (the default when piped)

State (installed agents, server choices, the conversation) is kept for the session; run Node with
--localstorage-file=<path> to keep it between runs.`);
  process.exit(values.help ? 0 : 1);
}

async function model(spec: string) {
  const [provider, ...rest] = spec.split(':');
  if (provider !== 'anthropic' && provider !== 'openai-compatible') throw new Error(`Unknown provider ${provider}`);
  const settings: ModelSettings = {
    provider, model: rest.join(':'), baseURL: values['base-url'],
    apiKey: provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY,
  };
  return createModel(settings);
}

const options = {
  model: values.model ? await model(values.model) : undefined,
  aguiUrl: values.agui,
  transport: values.chat ? new DefaultChatTransport({ api: values.chat }) : undefined,
  codeMode: values['code-mode'],
  agent: positionals[0] ? await loadAgentDir(positionals[0]) : undefined,
  servers: (values.server ?? []).map((url) => ({ name: new URL(url).hostname.replace(/\W+/g, '_'), url })),
  toolApproval: values.yes ? 'never' as const : 'auto' as const,
};

// The full-screen UI, like the web component, whenever there's a terminal to draw it in.
const tui = !values.plain && process.stdin.isTTY && process.stdout.isTTY;
if (tui && !('Bun' in globalThis) && !process.execArgv.includes('--experimental-ffi')) {
  // OpenTUI's native renderer needs Node's FFI: run again with it on.
  const flags = ['--experimental-ffi', '--no-warnings=ExperimentalWarning', ...process.execArgv];
  process.exit(spawnSync(process.execPath, [...flags, ...process.argv.slice(1)], { stdio: 'inherit' }).status ?? 1);
}
if (tui) {
  const [{ createCliRenderer }, { ChatShowRenderable }] = await Promise.all([import('@opentui/core'), import('./tui.js')]);
  const renderer = await createCliRenderer({ exitOnCtrlC: true });
  renderer.root.add(new ChatShowRenderable(renderer, options));
} else await repl(options);
