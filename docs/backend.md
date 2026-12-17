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
- **Sources** show as notices. Custom `data-*` parts aren't drawn; they're fired as `chatshow-log` events with `server: 'backend'`.
- **The Context panel** shows what the page sends. It says that your backend's own prompt and tools aren't shown, because the page can't see them.

## Mix in MCP servers

Servers in the page work alongside your backend's tools. Each request then has two more body fields, sent only when there's something in them:

| Field | |
|---|---|
| `tools` | The switched-on MCP, skill and sub-agent tools: `{ [name]: { description, parameters } }`, with `parameters` as JSON Schema |
| `system` | Instructions from the agent config, MCP servers, MCP Apps and skills, if there are any |

To let the model use them, register the tools **without `execute`**. Calls to them then come back to the page, which asks the person as usual, runs the tool, and sends the result in a new request:

```ts
import { convertToModelMessages, jsonSchema, streamText, tool } from 'ai';

export async function POST(req: Request) {
  const { messages, tools: pageTools = {}, system: pageContext } = await req.json();
  const tools = {
    ...Object.fromEntries(Object.entries<any>(pageTools).map(([name, t]) =>
      [name, tool({ description: t.description, inputSchema: jsonSchema(t.parameters) })])),
    ...myTools, // last, so the page can't replace one of yours
  };
  const result = streamText({
    model, tools, stopWhen,
    instructions: MY_PROMPT, // add pageContext here if you want it
    messages: await convertToModelMessages(messages, { tools }),
  });
  return result.toUIMessageStreamResponse({ originalMessages: messages });
}
```

The fields have the same shape as assistant-ui's transport sends. **Treat `tools`, `system` and `messages` as untrusted input**: anyone can call your route, and the text may come from a third-party MCP server. Don't put `system` in your prompt unless you accept that.

A backend that ignores `tools` still works; the page's MCP tools just aren't offered to the model. MCP Apps show for servers the page connects to, not for tools your backend calls itself.

## Stored conversations

- `chatId` (`chat-id`) is the id sent with each request. **New chat** makes a new one.
- `initialMessages` is a conversation to start with, as `UIMessage`s. It replaces what's kept on the device. Changing `chatId` later opens that chat with the current `initialMessages`, and `openChat(id, messages)` does the same from code.
- `chatshow-message` has `detail.uiMessages` and `detail.chatId`, to save on your side. If your backend names its messages (`generateMessageId`), those ids are kept.

If your backend stores the chats, set `storage-key=""` so the page doesn't keep its own copy.

## Limits

- A reply that's cut off isn't resumed: **Retry** sends the turn again.
- Results of the page's tools go to your backend as text. Images in them aren't sent.
- Files in replies show as a notice, not the file.
- Sub-agents (`delegate_*` tools) run in the page, so they need a `model` as well.
- An AG-UI agent (`agui-url`, or an agent's `agui`) runs the loop instead if both are set.

In the terminal: `npx chatshow --chat http://localhost:3000/api/chat`.
