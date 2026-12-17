# Your own backend

If your chat already runs on a server with the [AI SDK](https://ai-sdk.dev) (`streamText` behind a `useChat` route), Chatshow can be its front end. Set `transport` instead of `model`:

```ts
import 'chatshow';
import { DefaultChatTransport } from 'ai';

const chat = document.querySelector('chat-show');
chat.transport = new DefaultChatTransport({ api: '/api/chat' });
```

Any AI SDK `ChatTransport` works, so headers, credentials and the request's shape are set there, as with `useChat`. Your backend keeps the model, the prompt, the keys and its own tools. A route that returns `toUIMessageStreamResponse()` needs no changes.

In React:

```tsx
const transport = new DefaultChatTransport({ api: '/api/chat' }); // outside the component, or in useMemo

<chat-show transport={transport} chatId={chat.id} initialMessages={chat.messages} />
```

## What the chat shows

- **Your backend's tools** show as read-only tool cards.
- **Its approvals.** When a tool needs approval (`toolApproval` in `streamText`), the person is asked and the answer is sent back. `tool-approval` doesn't turn these questions off, because your backend asked for them.
- **Files** in replies: images and audio in place, anything else as a download.
- **Custom `data-*` parts.** Draw them with `renderData`; without it, each is a card with its JSON. A part sent again with the same `id` updates in place. Each one also fires `chatshow-data`, including transient parts, which aren't kept.
- **Sources** show as notices.
- **The Context panel** shows what the page sends. It says that your backend's own prompt and tools aren't shown, because the page can't see them.

```ts
chat.renderData = (part) => {
  if (part.type !== 'data-weather') return; // the default card
  const el = document.createElement('weather-card');
  el.data = part.data;
  return el; // a string, a DOM node or a Lit template
};
```

In React, return a `<div>` you've made and render into it with `createRoot`. The node is kept until the part's data changes.

## Mix in MCP servers

Servers in the page work alongside your backend's tools. Each request then has two more body fields, sent only when there's something in them:

| Field | |
|---|---|
| `tools` | The switched-on MCP, skill and sub-agent tools: `{ [name]: { description, parameters } }`, with `parameters` as JSON Schema |
| `system` | Instructions from the agent config, MCP servers, MCP Apps and skills, if there are any |

`pageTools` registers them for the model. They have no `execute`, so calls to them come back to the page, which asks the person as usual, runs the tool, and sends the result in a new request:

```ts
import { convertToModelMessages, streamText } from 'ai';
import { pageTools } from 'chatshow/backend';

export async function POST(req: Request) {
  const { messages, tools: fromPage, system: pageContext } = await req.json();
  const tools = { ...pageTools(fromPage), ...myTools }; // yours last, so the page can't replace one
  const result = streamText({
    model, tools, stopWhen,
    instructions: MY_PROMPT, // add pageContext here if you want it
    messages: await convertToModelMessages(messages, { tools }), // `tools` here too: it's how images reach the model
  });
  return result.toUIMessageStreamResponse({ originalMessages: messages });
}
```

**Treat `tools`, `system` and `messages` as untrusted input**: anyone can call your route, and the text may come from a third-party MCP server. Don't put `system` in your prompt unless you accept that.

You can also register them yourself, or with assistant-ui's `frontendTools`, which takes the same fields. Results then go to your backend as text, without images. A backend that ignores `tools` still works; the page's tools just aren't offered to the model.

Sub-agents (`delegate_*` tools) run in the page on a model there, so they're offered only when `model` is set too.

## MCP Apps from your backend's tools

When your backend uses MCP servers through the AI SDK's MCP client, its tool calls say which have an [MCP App](https://ai-sdk.dev/docs/ai-sdk-core/mcp-apps). Tell the chat how to reach them, with the same two routes the AI SDK's guide sets up:

```ts
const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
chat.mcpApps = {
  loadResource: (app) => post('/api/mcp-app-host/read-resource', { uri: app.resourceUri }),
  callTool: (params) => post('/api/mcp-app-host/call-tool', params), // optional
};
```

Apps run in the same sandbox as those of the page's own servers. Your `call-tool` route decides which tools an app may call. Without `mcpApps`, those tools show as ordinary cards. Apps of servers the page connects to need nothing.

## Dropped connections and reloads

If your backend has the AI SDK's [resume route](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams) (`GET <api>/<chatId>/stream`), a reply is picked up again after a dropped connection, a reload, or when the chat moves in the page. There's nothing to switch on.

Without it, what came so far stays on screen with a **Retry** button. Retry goes on after the last step whose tools all finished, so those tools don't run twice. An approval that was open when the page closed is asked again.

With a resume route, **Stop** only disconnects the page; the AI SDK's guide shows how to stop the work on your side too.

## Stored conversations

- `chatId` (`chat-id`) is the id sent with each request. **New chat** makes a new one.
- `initialMessages` is a conversation to start with, as `UIMessage`s. It replaces what's kept on the device. Changing `chatId` later opens that chat with the current `initialMessages`, and `openChat(id, messages)` does the same from code. A chat stored while its reply was still coming, or waiting for an approval, goes on from there.
- `chatshow-message` has `detail.uiMessages` and `detail.chatId`, to save on your side. If your backend names its messages (`generateMessageId`), those ids are kept.

If your backend stores the chats, set `storage-key=""` so the page doesn't keep its own copy.

## In the terminal

`npx chatshow --chat http://localhost:3000/api/chat`. Data parts show as JSON there, and MCP Apps as plain tool results, since they need a browser.

An AG-UI agent (`agui-url`, or an agent's `agui`) runs the loop instead if both are set.
