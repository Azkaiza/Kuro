// Lógica pura de MCP en el agente: nombres, enrutado, permisos y presupuesto de contexto.
// Sin DOM ni Tauri, para poder probarla con Node.

export const MCP_PREFIX = 'mcp__';
export const DEFAULT_MCP_OUTPUT_CHARS = 4000;
const MAX_NAME = 64; // límite de nombre de función en las APIs de modelos
const MAX_DESCRIPTION = 300;
const DEFINITIONS_SHARE = 0.25; // parte del contexto que pueden ocupar las definiciones

export const isMcpTool = (name) => typeof name === 'string' && name.startsWith(MCP_PREFIX);

const slug = (text) => String(text).replace(/[^a-zA-Z0-9_-]+/g, '_') || 'tool';

function exposedName(server, tool, taken) {
  const base = `${MCP_PREFIX}${slug(server)}__${slug(tool)}`.slice(0, MAX_NAME);
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, MAX_NAME - 3)}_${n}`;
  return name;
}

/**
 * Herramientas de `mcp_list_tools` → definiciones para el modelo y tabla de enrutado.
 * Las que no caben en el presupuesto quedan fuera (y se cuentan en `omitted`).
 */
export function buildMcpTools(list, budgetTokens = 32768) {
  const definitions = [];
  const routes = new Map(); // nombre expuesto → { serverId, server, tool, approved }
  let room = Math.round(budgetTokens * DEFINITIONS_SHARE * 4);
  let omitted = 0;
  for (const item of list) {
    const name = exposedName(item.server, item.name, routes);
    const schema = item.inputSchema;
    const definition = {
      name,
      description: `[MCP server ${item.server}] ${item.description ?? ''}`.slice(0, MAX_DESCRIPTION),
      parameters: schema && typeof schema === 'object' && schema.type === 'object' ? schema : { type: 'object', properties: {} },
    };
    const size = JSON.stringify(definition).length;
    if (size > room) {
      omitted += 1;
      continue;
    }
    room -= size;
    definitions.push(definition);
    routes.set(name, { serverId: item.serverId, server: item.server, tool: item.name, approved: item.approved === true });
  }
  return { definitions, routes, omitted };
}

/** En Request Review siempre se pregunta; en Auto y Turbo, hasta que el usuario permita la herramienta. */
export const needsMcpConfirm = ({ permissions, approved }) => !approved || (permissions !== 'auto' && permissions !== 'turbo');

export const mcpOutputLimit = (value) => (Number.isFinite(value) ? Math.min(20000, Math.max(500, Math.round(value))) : DEFAULT_MCP_OUTPUT_CHARS);
