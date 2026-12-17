import { css } from 'lit';
import type { McpUiStyles } from '@modelcontextprotocol/ext-apps/app-bridge';

/**
 * Design tokens. The names are the MCP Apps standard style variables, so one set of values
 * themes both the chat and every MCP App rendered in it. Override any of them on the element:
 *
 *   chat-show { --color-background-primary: #0b0d10; --font-sans: "Inter", sans-serif; }
 *
 * Outer rules beat these `:host` defaults, so design-system variables can be mapped straight in.
 */
export const TOKENS = [
  '--color-background-primary', '--color-background-secondary', '--color-background-tertiary', '--color-background-inverse',
  '--color-background-info', '--color-background-danger', '--color-background-success', '--color-background-warning',
  '--color-text-primary', '--color-text-secondary', '--color-text-tertiary', '--color-text-inverse',
  '--color-text-info', '--color-text-danger', '--color-text-success', '--color-text-warning',
  '--color-border-primary', '--color-border-secondary', '--color-ring-primary',
  '--font-sans', '--font-mono', '--font-text-sm-size', '--font-text-md-size', '--font-text-md-line-height',
  '--border-radius-sm', '--border-radius-md', '--border-radius-lg', '--border-radius-full', '--border-width-regular',
  '--shadow-sm', '--shadow-md',
] as const;

export const themeStyles = css`
  :host {
    color-scheme: light dark;
    --color-background-primary: light-dark(#ffffff, #13171d);
    --color-background-secondary: light-dark(#f2f4f7, #1b2028);
    --color-background-tertiary: light-dark(#e6e9ee, #252b35);
    --color-background-inverse: light-dark(#1d2633, #e8ecf2);
    --color-background-info: light-dark(#e9edfc, #1c2647);
    --color-background-danger: light-dark(#fdecea, #3a1d1b);
    --color-background-success: light-dark(#e6f4ec, #16301f);
    --color-background-warning: light-dark(#fbf2df, #362c15);
    --color-text-primary: light-dark(#1d2633, #e8ecf2);
    --color-text-secondary: light-dark(#4e5a6b, #aab3c0);
    --color-text-tertiary: light-dark(#7a8494, #7a8494);
    --color-text-inverse: light-dark(#ffffff, #13171d);
    --color-text-info: light-dark(#2446c9, #9db0ff);
    --color-text-danger: light-dark(#b42318, #f28b82);
    --color-text-success: light-dark(#17794a, #7fcf9c);
    --color-text-warning: light-dark(#8a5a00, #f2cf6b);
    --color-border-primary: light-dark(#d6dbe3, #2f3642);
    --color-border-secondary: light-dark(#e8ebf0, #232934);
    --color-ring-primary: light-dark(#2446c9, #9db0ff);
    --font-sans: system-ui, -apple-system, 'Segoe UI', sans-serif;
    --font-mono: ui-monospace, 'SF Mono', Menlo, monospace;
    --font-text-sm-size: 0.8125rem;
    --font-text-md-size: 0.9375rem;
    --font-text-md-line-height: 1.55;
    --border-radius-sm: 6px;
    --border-radius-md: 10px;
    --border-radius-lg: 14px;
    --border-radius-full: 999px;
    --border-width-regular: 1px;
    --shadow-sm: 0 1px 2px rgb(0 0 0 / 0.08);
    --shadow-md: 0 4px 16px rgb(0 0 0 / 0.12);
    /* The one host-only token pair: the colour of primary actions (send, confirm). MCP Apps has no
       accent variable, so this defaults to the inverse colours; map it to your brand colour. */
    --chatshow-color-accent: var(--color-background-inverse);
    --chatshow-color-on-accent: var(--color-text-inverse);
  }
`;

/** Whether `el` shows in dark mode: what its `color-scheme` says, else (both allowed) the system setting. */
export function isDark(el: Element): boolean {
  const scheme = getComputedStyle(el).colorScheme ?? '';
  const dark = scheme.includes('dark'), light = scheme.includes('light');
  return dark !== light ? dark : matchMedia('(prefers-color-scheme: dark)').matches;
}

/** The resolved token values, handed to MCP Apps as host styles. */
export function resolvedTokens(el: Element): McpUiStyles {
  const cs = getComputedStyle(el);
  return Object.fromEntries(TOKENS.map((t) => [t, cs.getPropertyValue(t).trim() || undefined])) as McpUiStyles;
}
