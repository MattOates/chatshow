import { AppBridge, PostMessageTransport, buildAllowAttribute, getToolUiResourceUri, type McpUiHostContext, type McpUiResourceCsp, type McpUiResourceMeta } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { CallToolResult, ContentBlock, Tool } from '@modelcontextprotocol/client';
import type { McpConnection } from './mcp.js';
import { VERSION } from './version.js';

export const appUri = (tool?: Tool) => (tool ? getToolUiResourceUri(tool) : undefined);

export interface AppHost {
  /** The app asks to post a message into the chat as the user. */
  message(content: ContentBlock[]): void;
  /** The app updates context the model sees on its next turn. */
  modelContext(key: string, content: ContentBlock[] | undefined, structured?: unknown): void;
  /** Ask the user before leaving for a link. */
  confirm(text: string): Promise<boolean>;
  hostContext(): McpUiHostContext;
}

export interface MountedApp { bridge: AppBridge; iframe: HTMLIFrameElement; /** Tells the app the theme or size changed. */ refresh(): void; destroy(): Promise<void> }

/**
 * Renders an MCP App (SEP-1865) for a tool call in a sandboxed iframe and wires it to the server.
 *
 * ponytail: the iframe is a `srcdoc` with `sandbox="allow-scripts"` (opaque origin) and a CSP meta tag
 * built from `_meta.ui.csp`. The spec's web-host pattern is a sandbox proxy on a separate origin;
 * add a `sandboxProxyUrl` option once there is somewhere to host one.
 */
export async function mountApp(
  container: HTMLElement, conn: McpConnection, tool: Tool, args: Record<string, unknown>,
  result: Promise<CallToolResult>, host: AppHost,
): Promise<MountedApp> {
  const uri = appUri(tool)!;
  const res = await conn.client!.readResource({ uri });
  const content = res.contents[0] as { text?: string; blob?: string; _meta?: { ui?: McpUiResourceMeta } };
  const html = content.text ?? (content.blob ? new TextDecoder().decode(Uint8Array.from(atob(content.blob), (c) => c.charCodeAt(0))) : '');
  const ui = content._meta?.ui ?? {};

  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts allow-forms');
  iframe.setAttribute('allow', buildAllowAttribute(ui.permissions));
  iframe.setAttribute('part', 'app-frame');
  iframe.title = tool.title ?? tool.name;
  container.replaceChildren(iframe);

  const bridge = new AppBridge(conn.client!, { name: 'chatshow', version: VERSION }, {
    openLinks: {}, downloadFile: {}, serverTools: { listChanged: true }, serverResources: { listChanged: true }, logging: {},
    message: { text: {}, image: {} }, updateModelContext: { text: {}, structuredContent: {} },
    sandbox: { csp: ui.csp, permissions: ui.permissions },
  }, { hostContext: { ...host.hostContext(), toolInfo: { tool } } });

  bridge.onsizechange = ({ height }) => { if (height) iframe.style.height = `${height}px`; };
  bridge.onmessage = async ({ content }) => { host.message(content as ContentBlock[]); return {}; };
  bridge.onupdatemodelcontext = async ({ content, structuredContent }) => { host.modelContext(uri, content as ContentBlock[], structuredContent); return {}; };
  bridge.onopenlink = async ({ url }) => {
    if (!/^https?:/.test(url) || !(await host.confirm(`Open ${url}?`))) return { isError: true };
    window.open(url, '_blank', 'noopener,noreferrer');
    return {};
  };
  bridge.ondownloadfile = async ({ contents }) => {
    for (const c of contents as any[]) {
      if (c.type === 'resource_link') { if (await host.confirm(`Download ${c.uri}?`)) window.open(c.uri, '_blank', 'noopener'); continue; }
      const r = c.resource;
      const data = 'blob' in r ? Uint8Array.from(atob(r.blob), (ch) => ch.charCodeAt(0)) : r.text;
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([data], { type: r.mimeType })), download: r.uri.split('/').pop() || 'download' });
      a.click();
      URL.revokeObjectURL(a.href);
    }
    return {};
  };
  bridge.onrequestdisplaymode = async ({ mode }) => {
    const full = mode === 'fullscreen';
    iframe.toggleAttribute('data-fullscreen', full);
    return { mode: full ? 'fullscreen' : 'inline' };
  };
  bridge.oninitialized = async () => {
    await bridge.sendToolInput({ arguments: args });
    await bridge.sendToolResult(await result);
  };

  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
  iframe.srcdoc = injectCsp(html, ui.csp);
  return {
    bridge, iframe,
    refresh: () => bridge.setHostContext({ ...host.hostContext(), displayMode: iframe.hasAttribute('data-fullscreen') ? 'fullscreen' : 'inline', toolInfo: { tool } }),
    destroy: async () => { await bridge.teardownResource({}).catch(() => {}); await bridge.close(); iframe.remove(); },
  };
}

/** Restrictive by default: the app gets only the origins its resource declares. */
export function cspFor(csp: McpUiResourceCsp = {}): string {
  const r = (csp.resourceDomains ?? []).join(' ');
  return [
    `default-src 'none'`,
    `script-src 'unsafe-inline' ${r}`,
    `style-src 'unsafe-inline' ${r}`,
    `img-src data: blob: ${r}`,
    `font-src data: ${r}`,
    `media-src data: blob: ${r}`,
    `connect-src ${(csp.connectDomains ?? []).join(' ') || `'none'`}`,
    `frame-src ${(csp.frameDomains ?? []).join(' ') || `'none'`}`,
    `base-uri ${(csp.baseUriDomains ?? []).join(' ') || `'none'`}`,
  ].join('; ');
}

function injectCsp(html: string, csp?: McpUiResourceCsp): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${cspFor(csp).replace(/"/g, '&quot;')}">`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + meta);
  return meta + html;
}
