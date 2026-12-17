// `chatshow/backend`: for the server route behind a `transport`. No DOM, no host: only the AI SDK.
import { jsonSchema, tool, type ToolSet } from 'ai';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { toModelOutput } from './messages.js';

/**
 * The page's tools (the `tools` field of the request body) for `streamText` and `convertToModelMessages`. They have
 * no `execute`, so calls go to the page, which asks the person and runs them. Results come back whole, images
 * included. The field is untrusted input: spread your own tools after these so none can be replaced.
 *
 * ```ts
 * const tools = { ...pageTools(body.tools), ...myTools };
 * ```
 */
export function pageTools(tools: unknown): ToolSet {
  if (!tools || typeof tools !== 'object') return {};
  return Object.fromEntries(Object.entries(tools as Record<string, any>).filter(([, t]) => t?.parameters && typeof t.parameters === 'object').map(([name, t]) => [name, tool({
    description: typeof t.description === 'string' ? t.description : undefined,
    inputSchema: jsonSchema(t.parameters),
    metadata: { chatshow: { results: 'mcp' } }, // tells the page it may send MCP results as they are
    toModelOutput: ({ output }: { output: unknown }) => (Array.isArray((output as any)?.content) ? toModelOutput(output as CallToolResult) : { type: 'text' as const, value: String(output) }),
  })]));
}
