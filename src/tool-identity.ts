import { generateId } from 'ai';
import type { HostTool } from './loop.js';
import type { McpConnection } from './mcp.js';
import { serverKey } from './servers.js';

/** Tool names must match `^[a-zA-Z0-9_-]{1,64}$` for most providers. */
export const toolName = (...parts: string[]) => parts.join('__').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

export const toolKey = (server: string | undefined, tool: string) => `${server ?? 'host'}::${tool}`;

/** Normalisation and truncation can give distinct tools the same provider name. */
export function uniqueToolNames(tools: HostTool[]): HostTool[] {
  const names = new Set<string>();
  return tools.map((tool) => {
    let name = tool.name;
    for (let i = 2; names.has(name); i++) {
      const suffix = '_' + i;
      name = tool.name.slice(0, 64 - suffix.length) + suffix;
    }
    names.add(name);
    return name === tool.name ? tool : { ...tool, name };
  });
}

/** Preferences persist across connections. Approval grants expire with the connection. */
export class ToolIdentities {
  private scopes = new WeakMap<McpConnection, string>();
  readonly allowed = new Set<string>();

  preference(tool: HostTool) {
    return toolKey(tool.server && serverKey(tool.server.config), tool.mcpTool?.name ?? tool.name);
  }

  permission(tool: HostTool) {
    if (!tool.server) return toolKey(undefined, tool.name);
    let scope = this.scopes.get(tool.server);
    if (!scope) {
      scope = generateId();
      this.scopes.set(tool.server, scope);
    }
    return toolKey(scope, tool.mcpTool?.name ?? tool.name);
  }
}
