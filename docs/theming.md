# Theming

The tokens are the [MCP Apps standard style variables](https://github.com/modelcontextprotocol/ext-apps), so one set of values themes the chat and every MCP App inside it. Map your design system onto them. Two mappings are bundled: load your design system's CSS first, then the mapping.

```js
import 'chatshow/themes/material3.css'; // Material 3: the --md-sys-* properties
import 'chatshow/themes/primer.css';    // GitHub Primer: its functional variables (--bgColor-*, --fgColor-*…)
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

`--chatshow-color-accent` / `--chatshow-color-on-accent` are the only tokens that aren't MCP Apps variables. MCP Apps has no accent colour, so they default to the inverse colours. Light and dark come from `light-dark()`.

Parts: `header`, `agent-button`, `agent-menu`, `servers-button`, `context-button`, `sheet`, `messages`, `message`, `user`, `assistant`, `tool`, `progress`, `app-frame`, `composer`, `input`, `button`, `dialog`. Slots: `header`, `empty`.
