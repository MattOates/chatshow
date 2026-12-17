// A one-tool MCP server over stdio, for the Node harness test.
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const server = new McpServer({ name: 'echo', version: '1' }, { instructions: 'Echo things back.' });
server.registerTool('echo', { description: 'Echo text', inputSchema: z.object({ text: z.string() }) },
  async ({ text }) => ({ content: [{ type: 'text', text: `echo: ${text} (${process.env.ECHO_PREFIX})` }] }));
await server.connect(new StdioServerTransport());
