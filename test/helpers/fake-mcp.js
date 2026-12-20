'use strict';

/**
 * Минимальный MCP-сервер (stdio) для регрессионных тестов: один инструмент ping.
 *
 * Нужен не ради инструмента, а ради живого дочернего процесса. Настоящий MCP
 * (REA) держит процесс CLI, пока открыт его канал. Без такого процесса
 * зависший rl.question() незаметен — Node выходит сам, и тест на Ctrl+C
 * в покое прошёл бы даже со старой ошибкой.
 *
 *   node test/helpers/fake-mcp.js
 *
 * С аргументом --reverse изображает плагин разбора программ: инструменты чтения
 * вперемешку с теми, что запускают и меняют файл. Ответы — в том же виде, что у
 * REA (normalized_result и много служебного). FAKE_MCP_LOG — файл, куда пишутся вызовы.
 */

const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const server = new Server({ name: 'fake-mcp', version: '0.0.0' }, { capabilities: { tools: {} } });

const str = { type: 'string' };
const tool = (name, properties = {}, required = [], annotations) => ({
  name, description: `Описание ${name}. ${'Подробности. '.repeat(40)}`, annotations,
  inputSchema: { type: 'object', properties: { document: str, ...properties }, required, additionalProperties: false },
});
const evidence = (result) => JSON.stringify({ evidence_id: 'ev_1', analysis_profile: { noise: 'шум '.repeat(500) }, raw_result: null, normalized_result: result, limitations: ['шум '.repeat(500)] });
const row = (address, value, external = false) => ({ address, value, procedure: { external } });

const REVERSE = {
  open_binary: [tool('open_binary', { path: str, snapshot_path: str }, ['path'], { destructiveHint: true }), (a) => JSON.stringify({ result: { path: a.path, format: 'pe', architecture: 'x86_64' } })],
  binary_overview: [tool('binary_overview'), () => {
    if (process.env.FAKE_MCP_FAIL) throw new Error(JSON.stringify({ error: { code: 'provider_unavailable', message: 'нет анализатора', details: { rejections: [{ reason: 'нужна Java' }], noise: 'шум '.repeat(900) } } }));
    return evidence({ procedure_count: 2, string_count: 3, segments: [{ name: '.text', start: '0x1000', end: '0x2000', length: 4096 }] });
  }],
  inspect_pe_imports: [tool('inspect_pe_imports', { path: str, max_dlls: { type: 'integer' } }, ['path']), () => evidence({ imports: [{ name: 'KERNEL32.dll', functions: [{ name: 'CreateFileW', ordinal: null }, { name: null, ordinal: 7 }] }] })],
  list_strings: [tool('list_strings', { detail: str }), () => evidence(Array.from({ length: 900 }, (_, i) => row(`0x${(0x3000 + i).toString(16)}`, `строка ${i}\u202e\nвторая`)))],
  search_strings: [tool('search_strings', { pattern: str, detail: str }, ['pattern']), () => evidence([row('0x3000', 'Access granted')])],
  list_procedures: [tool('list_procedures', { detail: str }), () => evidence([row('EXTERNAL:0x1', 'KERNEL32.DLL::CreateFileW', true), row('0x1000', 'main')])],
  xrefs: [tool('xrefs', { address: str }), () => evidence(['0x10d1'])],
  procedure_pseudo_code: [tool('procedure_pseudo_code', { procedure: str, analysis: str, detail: str }, ['procedure']), (a) => evidence(a.procedure === 'check' ? 'if (x != (&DAT_140003260)[i]) return 0;' : '\r\nint main(void)\r\n{\r\n  return 0;\r\n}\r\n')],
  read_bytes: [tool('read_bytes', { address: str, length: { type: 'integer' } }, ['address']), (a) => evidence({ address: a.address, bytes_hex: '31352e3677686a686c00000000000000004142', complete: true })],
  // Сервер сам говорит, что инструмент что-то портит: имя из набора не помогает.
  procedure_assembly: [tool('procedure_assembly', { procedure: str }, ['procedure'], { destructiveHint: true }), () => 'не должен вызываться'],
  close_binary: [tool('close_binary', { snapshot_path: str }), () => 'ok'],
  set_comment: [tool('set_comment', { address: str }), () => 'ok'],
  gdb_console: [tool('gdb_console', { command: str }), () => 'ok'],
  capture_process_scenario: [tool('capture_process_scenario', { command: str }), () => 'ok'],
  extract_artifact: [tool('extract_artifact', { path: str }), () => 'ok'],
};
const PING = { ping: [{ name: 'ping', description: 'Ответить pong', inputSchema: { type: 'object', properties: {} } }, () => 'pong'] };
const tools = process.argv.includes('--reverse') ? REVERSE : PING;

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: Object.values(tools).map(([t]) => t) }));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  if (process.env.FAKE_MCP_LOG) require('node:fs').appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify([params.name, params.arguments])}\n`);
  try {
    return { content: [{ type: 'text', text: tools[params.name][1](params.arguments || {}) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: e.message }] };
  }
});

server.connect(new StdioServerTransport());
