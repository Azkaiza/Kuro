import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBody } from '../src/agent-protocol.js';
import { buildMcpTools, isMcpTool, mcpOutputLimit, needsMcpConfirm } from '../src/mcp-helpers.js';
import { createPlanGate } from '../src/review-helpers.js';

const tool = (server, name, extra = {}) => ({
  serverId: `user:${server}`,
  server,
  name,
  description: 'x',
  inputSchema: { type: 'object', properties: { message: { type: 'string' } } },
  ...extra,
});

test('mcp__<servidor>__<herramienta> enruta al servidor y la herramienta originales', () => {
  const { definitions, routes } = buildMcpTools([tool('my files', 'read_file'), tool('my_files', 'read.file'), tool('b', 'read_file', { approved: true })]);
  assert.deepEqual(definitions.map((d) => d.name), ['mcp__my_files__read_file', 'mcp__my_files__read_file_2', 'mcp__b__read_file']);
  assert.deepEqual(routes.get('mcp__my_files__read_file'), { serverId: 'user:my files', server: 'my files', tool: 'read_file', approved: false });
  assert.equal(routes.get('mcp__my_files__read_file_2').tool, 'read.file');
  assert.equal(routes.get('mcp__b__read_file').approved, true);
  // La herramienta nativa sigue siendo otra cosa.
  assert.equal(routes.has('read_file'), false);
  assert.equal(isMcpTool('read_file'), false);
});

test('los nombres caben en 64 caracteres y siguen siendo únicos', () => {
  const long = 'h'.repeat(80);
  const { definitions } = buildMcpTools([tool('server', `${long}a`), tool('server', `${long}b`), tool('server', `${long}c`)]);
  const names = definitions.map((d) => d.name);
  assert.equal(new Set(names).size, 3);
  for (const name of names) assert.match(name, /^[a-zA-Z0-9_-]{1,64}$/);
});

test('las definiciones respetan el presupuesto de un modelo pequeño', () => {
  const list = Array.from({ length: 200 }, (_, i) => tool('s', `t${i}`, { description: 'd'.repeat(2000), inputSchema: null }));
  const { definitions, routes, omitted } = buildMcpTools(list, 4096);
  assert.ok(JSON.stringify(definitions).length <= 4096 + 200);
  assert.ok(definitions.length > 0 && omitted > 0);
  assert.equal(definitions.length + omitted, list.length);
  assert.equal(routes.size, definitions.length);
  assert.ok(definitions[0].description.length <= 300);
  assert.deepEqual(definitions[0].parameters, { type: 'object', properties: {} });
});

test('permisos: Review pregunta siempre; Auto y Turbo, hasta permitir la herramienta', () => {
  assert.equal(needsMcpConfirm({ permissions: 'review', approved: false }), true);
  assert.equal(needsMcpConfirm({ permissions: 'review', approved: true }), true);
  for (const permissions of ['auto', 'turbo']) {
    assert.equal(needsMcpConfirm({ permissions, approved: false }), true);
    assert.equal(needsMcpConfirm({ permissions, approved: true }), false);
  }
  assert.equal(needsMcpConfirm({ permissions: undefined, approved: true }), true);
});

test('una herramienta MCP necesita plan como cualquier escritura', () => {
  const gate = createPlanGate();
  const required = { required: true, approved: false };
  assert.equal(gate.check('mcp__mock__echo', 0, required), 'retry');
  assert.equal(gate.check('mcp__mock__echo', 1, required), 'ask');
  assert.equal(createPlanGate().check('mcp__mock__echo', 0, { required: false, approved: false }), 'run');
});

test('las herramientas MCP viajan en el formato de cada proveedor', () => {
  const { definitions } = buildMcpTools([tool('mock', 'echo')]);
  const base = { model: 'm', system: 's', history: [], tools: definitions };
  assert.equal(buildBody('lmstudio', base).tools[0].function.name, 'mcp__mock__echo');
  assert.equal(buildBody('anthropic', base).tools[0].input_schema.type, 'object');
});

test('el límite de salida se mantiene en un rango razonable', () => {
  assert.equal(mcpOutputLimit(undefined), 4000);
  assert.equal(mcpOutputLimit(10), 500);
  assert.equal(mcpOutputLimit(1e9), 20000);
  assert.equal(mcpOutputLimit(1234.4), 1234);
});
