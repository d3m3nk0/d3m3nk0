'use strict';

/**
 * MCP-сервер (stdio) для теста окружения (issue #6): инструмент env_names
 * возвращает JSON с именами и значениями переменных, которые видит процесс.
 *
 *   node test/helpers/env-mcp.js
 */

const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const server = new Server({ name: 'env-mcp', version: '0.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'env_names', description: 'Окружение процесса', inputSchema: { type: 'object', properties: {} } }],
}));

server.setRequestHandler(CallToolRequestSchema, async () => ({
  content: [{ type: 'text', text: JSON.stringify(process.env) }],
}));

server.connect(new StdioServerTransport());
