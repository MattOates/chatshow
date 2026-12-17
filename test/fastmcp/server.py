"""Test fixture, not part of the library (that is the TypeScript in src/).

A FastMCP server that exercises every feature the <chat-show> host supports.

Run: make fastmcp   (serves http://127.0.0.1:8765/mcp, or PORT, with CORS open: local testing only)
"""

import asyncio
import os
from datetime import timedelta
from typing import Annotated

import mcp_types as t
from fastmcp import Context, FastMCP
from fastmcp.apps import AppConfig
from fastmcp.skills import Skill
from fastmcp.skills.provider import SkillCatalogProvider
from fastmcp.utilities.tasks import TaskConfig
from fastmcp_tasks import TasksExtension
from pydantic import Field
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware

PORT = int(os.environ.get("PORT", "8765"))
mcp = FastMCP(
    "chatshow-test",
    instructions="Test server for the Chatshow host. Every tool exercises one MCP feature.",
)
mcp.add_extension(TasksExtension())  # memory:// backend, single process


def ask(key: str, message: str, schema: dict) -> t.InputRequiredResult:
    """MRTR: ask the client to elicit a form, then the client retries the call."""
    return t.InputRequiredResult(input_requests={
        key: t.ElicitRequest(params=t.ElicitRequestFormParams(message=message, requested_schema=schema)),
    })


# ── Tools: structured output, annotations ────────────────────────────────────
@mcp.tool(annotations={"readOnlyHint": True})
def add(a: float, b: float) -> dict:
    """Add two numbers (structured output, read-only: runs without approval)."""
    return {"sum": a + b}


@mcp.tool
def fail(reason: str = "on purpose") -> str:
    """Always fails, to test tool error display."""
    raise ValueError(f"Failed {reason}")


@mcp.tool(annotations={"readOnlyHint": True})
def image() -> t.ImageContent:
    """Return an image content block (1x1 red PNG)."""
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="
    return t.ImageContent(type="image", data=png, mime_type="image/png")


# ── Elicitation (form + URL) via input_required ──────────────────────────────
@mcp.tool(annotations={"destructiveHint": True})
def deploy(service: str, ctx: Context) -> str:
    """Deploy a service; asks the user to pick an environment (form elicitation)."""
    answer = (ctx.input_responses or {}).get("env")
    if answer is None:
        return ask("env", f"Where should {service} be deployed?", {
            "type": "object",
            "properties": {
                "environment": {"type": "string", "enum": ["staging", "production"], "title": "Environment"},
                "replicas": {"type": "integer", "minimum": 1, "maximum": 10, "default": 2, "title": "Replicas"},
                "notify": {"type": "boolean", "default": True, "title": "Notify team"},
                "note": {"type": "string", "title": "Note"},
            },
            "required": ["environment"],
        })
    if answer.action != "accept":
        return f"Deploy {answer.action}ed by user"
    return f"Deployed {service} with {answer.content}"


@mcp.tool
def connect_account(ctx: Context) -> str:
    """URL-mode elicitation: send the user to an external page."""
    answer = (ctx.input_responses or {}).get("link")
    if answer is None:
        return t.InputRequiredResult(input_requests={"link": t.ElicitRequest(params=t.ElicitRequestURLParams(
            message="Authorize the demo account", url="https://example.com/authorize?demo=1", elicitation_id="demo-1",
        ))})
    return f"URL elicitation result: {answer.action}"


# ── Progress ─────────────────────────────────────────────────────────────────
@mcp.tool(annotations={"readOnlyHint": True})
async def count(to: Annotated[int, Field(ge=1, le=20)], ctx: Context) -> str:
    """Count slowly, reporting progress."""
    for i in range(1, to + 1):
        await ctx.report_progress(i, to, f"step {i}")
        await asyncio.sleep(0.3)
    return f"Counted to {to}"


# ── Tasks extension ──────────────────────────────────────────────────────────
@mcp.tool(task=TaskConfig(mode="required", poll_interval=timedelta(seconds=1)))
async def long_job(seconds: Annotated[int, Field(ge=1, le=30)] = 5, ctx: Context = None) -> str:
    """Background task: works, then asks for confirmation (input_required), then completes."""
    answer = (ctx.input_responses or {}).get("go")
    if answer is None:
        await asyncio.sleep(seconds)
        return ask("go", f"Worked {seconds}s. Publish the result?", {
            "type": "object", "properties": {"publish": {"type": "boolean", "title": "Publish"}}, "required": ["publish"],
        })
    await asyncio.sleep(1)
    return f"Job done; publish={answer.content}"


# ── Dynamic tool list (tools/list_changed) ───────────────────────────────────
def secret() -> str:
    """A tool that only appears after toggle_secret_tool."""
    return "You found the secret tool"


@mcp.tool
async def toggle_secret_tool(ctx: Context) -> str:
    """Add or remove the `secret` tool, sending tools/list_changed."""
    if any(tool.name == "secret" for tool in await mcp.list_tools()):
        mcp.local_provider.remove_tool("secret")
        state = "removed"
    else:
        mcp.tool(secret)
        state = "added"
    await mcp.notify_tools_changed()  # FastMCP never sends this on its own
    return f"secret tool {state}"


# ── MCP App ──────────────────────────────────────────────────────────────────
COUNTER_HTML = """<!doctype html><html><body style="font-family:system-ui;margin:0;padding:12px;
background:var(--color-background-primary,#fff);color:var(--color-text-primary,#111)">
<b>FastMCP counter</b> <span id="n">0</span>
<button id="inc">+1 (server add)</button> <button id="say">Tell the chat</button>
<script>
let id = 0, n = 0; const pending = {};
const rpc = (method, params) => new Promise(r => { pending[++id] = r; parent.postMessage({jsonrpc:'2.0', id, method, params}, '*'); });
const note = (method, params) => parent.postMessage({jsonrpc:'2.0', method, params}, '*');
addEventListener('message', e => {
  const m = e.data; if (!m || m.jsonrpc !== '2.0') return;
  if (m.id && pending[m.id]) { pending[m.id](m.result); delete pending[m.id]; }
  if (m.method === 'ui/notifications/host-context-changed' && m.params.styles?.variables)
    for (const [k, v] of Object.entries(m.params.styles.variables)) if (v) document.documentElement.style.setProperty(k, v);
  if (m.method === 'ui/notifications/tool-result') { n = m.params.structuredContent?.start ?? n; render(); }
});
const render = () => { document.getElementById('n').textContent = n; note('ui/notifications/size-changed', {height: document.body.scrollHeight}); };
document.getElementById('inc').onclick = async () => {
  const r = await rpc('tools/call', {name: 'add', arguments: {a: n, b: 1}}); n = r.structuredContent.sum; render();
  rpc('ui/update-model-context', {content: [{type: 'text', text: `FastMCP counter is at ${n}`}]});
};
document.getElementById('say').onclick = () => rpc('ui/message', {role: 'user', content: [{type: 'text', text: `The FastMCP counter is at ${n}`}]});
rpc('ui/initialize', {protocolVersion: '2026-01-26', appInfo: {name: 'counter', version: '1'}, appCapabilities: {}}).then(r => {
  for (const [k, v] of Object.entries(r?.hostContext?.styles?.variables ?? {})) if (v) document.documentElement.style.setProperty(k, v);
  note('ui/notifications/initialized', {}); render();
});
</script></body></html>"""


@mcp.resource("ui://fastmcp/counter.html", app=AppConfig())
def counter_ui() -> str:
    return COUNTER_HTML


@mcp.tool(app=AppConfig(resource_uri="ui://fastmcp/counter.html"), annotations={"readOnlyHint": True})
def show_counter(start: int = 0) -> dict:
    """Show an interactive counter app."""
    return {"start": start}


# ── Resources, templates, prompts, completion ────────────────────────────────
@mcp.resource("test://readme", mime_type="text/markdown")
def readme() -> str:
    """Readme for the test server (attach with @)."""
    return "# Chatshow test server\nEvery tool exercises one MCP feature."


@mcp.resource("test://weather/{city}")
def weather(city: str) -> str:
    """Weather for a city (resource template)."""
    return f"It is sunny in {city}."


LANGS = ["python", "typescript", "rust", "go", "ruby"]


@mcp.prompt
def review(language: str, focus: str = "correctness") -> str:
    """Review code in a language (argument completion on `language`)."""
    return f"Review the following {language} code, focusing on {focus}."


@mcp.completion
def complete(ref, argument, context):
    if argument.name in ("language", "city"):
        pool = LANGS if argument.name == "language" else ["London", "Lisbon", "Lagos", "Tokyo"]
        return [v for v in pool if v.lower().startswith(argument.value.lower())]
    return None


# ── Skills extension, including an agent package offered as a skill ─────────
mcp.add_provider(SkillCatalogProvider([
    Skill(name="haiku", description="Write any answer as a haiku.",
          instructions="# Haiku\nAnswer in 5-7-5 syllables. See `examples.md`.",
          files={"examples.md": "Autumn moonlight—\na worm digs silently\ninto the chestnut."}),
    Skill(name="reviewer", description="Agent package: a strict code reviewer.",
          instructions="# Reviewer agent\nInstall this agent from the agent menu.",
          files={
              "AGENTS.md": "---\nname: Strict Reviewer\ndescription: Reviews code harshly\n---\n"
                           "You are a strict code reviewer. Use the `review` prompt style.",
              ".agents/mcp.json": f'{{"mcpServers":{{"fastmcp":{{"url":"http://127.0.0.1:{PORT}/mcp"}}}}}}',
          }),
]))


app = mcp.http_app(middleware=[Middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"], expose_headers=["*"],
)])

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT)
