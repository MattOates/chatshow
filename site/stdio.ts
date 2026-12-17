// The site's demo MCP server over stdio, for `make terminal` / `make plain` (Node runs this .ts directly).
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createDemoServer } from './server.ts';

await createDemoServer().connect(new StdioServerTransport());
