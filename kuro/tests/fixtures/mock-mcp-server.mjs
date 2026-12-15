// Servidor MCP mínimo por stdio para las pruebas: un mensaje JSON-RPC por línea.
// `echo` devuelve el mensaje; `delayMs` retrasa la respuesta para probar el tiempo límite.
import { createInterface } from 'node:readline';

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const greeting = process.env.MOCK_MCP_GREETING ?? '';

const tools = [
  {
    name: 'echo',
    description: 'Return the message that was sent.',
    inputSchema: { type: 'object', properties: { message: { type: 'string' }, delayMs: { type: 'integer' } }, required: ['message'] },
  },
];

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools } });
  } else if (method === 'tools/call' && params.name === 'echo') {
    const { message, delayMs = 0 } = params.arguments;
    const text = greeting ? `${greeting} ${message}` : message;
    setTimeout(() => send({ id, result: { content: [{ type: 'text', text }] } }), delayMs);
  } else {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
});

process.stderr.write('mock-mcp-server ready\n');
