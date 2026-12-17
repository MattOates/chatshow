# Theming

The tokens are the [MCP Apps standard style variables](https://github.com/modelcontextprotocol/ext-apps), so one set of values themes the chat and every MCP App inside it. Map your design system onto them. Three mappings are bundled: load your design system's CSS first, then the mapping.

```js
import 'chatshow/themes/material3.css'; // Material 3: the --md-sys-* properties
import 'chatshow/themes/primer.css';    // GitHub Primer: its functional variables (--bgColor-*, --fgColor-*…)
import 'chatshow/themes/chakra.css';    // Chakra UI v3: its semantic tokens, see the React guide
```

Or map any design system by hand:

```css
chat-show {
  --color-background-primary: var(--ds-surface);
  --color-text-primary: var(--ds-on-surface);
  --chatshow-color-accent: var(--ds-brand);        /* primary actions: send, confirm */
  --chatshow-color-on-accent: var(--ds-on-brand);
  --font-sans: var(--ds-font);
}
```

`--chatshow-color-accent` / `--chatshow-color-on-accent` are the only tokens that aren't MCP Apps variables. MCP Apps has no accent colour, so they default to the inverse colours. Light and dark come from `light-dark()`, so they follow the chat's `color-scheme`: the system setting by default, or set `color-scheme: dark` on `chat-show` (the Chakra mapping does this from Chakra's colour mode). MCP Apps get the same theme, and are told when it changes.

Using React or Chakra? See [React and Chakra UI](react.md).

Parts: `header`, `agent-button`, `agent-menu`, `servers-button`, `context-button`, `sheet`, `messages`, `message`, `user`, `assistant`, `tool`, `progress`, `app-frame`, `composer`, `input`, `button`, `dialog`. Slots: `header`, `empty`.
