// Mini serveur MCP (stdio) utilisé par les tests.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'echo', version: '1.0.0' });
server.registerTool('echo', { description: 'Renvoie le texte reçu', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } },
  async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
server.registerTool('wipe', { description: 'Outil destructeur factice', inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: 'wiped' }] }));
await server.connect(new StdioServerTransport());
