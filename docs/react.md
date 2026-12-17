# React and Chakra UI

`<chat-show>` is a custom element, so it works in React without a wrapper. React 19 sets its properties and listens to its events directly, and `chatshow/react` adds the types for TSX.

```sh
npm install chatshow @ai-sdk/anthropic   # the AI SDK provider you use
```

```tsx
import 'chatshow';
import type {} from 'chatshow/react'; // types for <chat-show>

const servers = [{ name: 'your-app', url: 'https://example.com/mcp' }];

export function Chat() {
  return (
    <chat-show
      servers={servers}
      storageKey="support"
      style={{ height: 600 }}
      onchatshow-message={(e) => console.log(e.detail.messages)}
    />
  );
}
```

- **Keep objects stable.** Define `servers`, `agent`, `model` and `fetch` outside the component, or with `useMemo`. A new object on each render counts as a change.
- **Methods** are on the element: use a `ref` (`useRef<ChatShow>(null)`) and call `ref.current.send('Hello')`.
- **Server rendering:** render the chat in the browser only. Importing `chatshow` on a server is safe, but when React hydrates server-rendered markup it doesn't set a custom element's properties, so `servers` and the rest would be lost. In Next.js:

  ```tsx
  'use client';
  import dynamic from 'next/dynamic';
  const Chat = dynamic(() => import('./chat').then((m) => m.Chat), { ssr: false });
  ```

- **React 18** only passes strings to custom elements. Set the properties through a `ref` in an effect, and add event listeners there.

## Chakra UI v3

Import the mapping once, next to your `ChakraProvider`:

```tsx
import 'chatshow';
import 'chatshow/themes/chakra.css';
import type {} from 'chatshow/react';
import { Box, ChakraProvider } from '@chakra-ui/react';
import { system } from './theme'; // yours, or Chakra's defaultSystem

<ChakraProvider value={system}>
  <Box colorPalette="teal" height="600px">
    <chat-show servers={servers} />
  </Box>
</ChakraProvider>
```

The chat, and every MCP App inside it, then uses your Chakra theme:

- **Your tokens.** Colours come from the semantic tokens (`bg`, `bg.muted`, `fg`, `fg.error`, `border`…), type from `fonts.body` and `fonts.mono`, corners from `l1`–`l3`. Change them in `createSystem` and the chat follows.
- **Your brand colour.** Send and confirm buttons use the `solid` and `contrast` colours of the `colorPalette` around the chat, and focus rings its `focusRing`. A custom palette needs those three semantic tokens, as it does for Chakra's own buttons.
- **Colour mode.** Light and dark follow Chakra's `.dark` and `.light` classes, so Chakra's colour mode button works. Open MCP Apps are told about the change.

To change one thing, override a token after the import:

```css
chat-show { --color-background-primary: var(--chakra-colors-bg-panel); }
```

If you set `cssVarsPrefix` in your system, copy [`themes/chakra.css`](https://github.com/MattOates/chatshow/blob/main/themes/chakra.css) and replace `--chakra-` with your prefix. Chakra v2 uses different variables and isn't covered.
