// Lógica pura del agente: formatos de cada proveedor, rutas y diferencias.
// Sin DOM ni Tauri, para poder probarla con Node.

/* ---------- Conversación neutral → petición ---------- */
// historial: {role:'user', text} | {role:'assistant', text, calls:[{id,name,args}]} | {role:'tool', id, name, result}

function openAiMessages(system, history) {
  const messages = [{ role: 'system', content: system }];
  for (const item of history) {
    if (item.role === 'user') messages.push({ role: 'user', content: item.text });
    else if (item.role === 'tool') messages.push({ role: 'tool', tool_call_id: item.id, content: item.result });
    else {
      const message = { role: 'assistant', content: item.text };
      if (item.calls.length) {
        message.tool_calls = item.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } }));
      }
      messages.push(message);
    }
  }
  return messages;
}

function anthropicMessages(history) {
  const messages = [];
  for (const item of history) {
    if (item.role === 'user') messages.push({ role: 'user', content: [{ type: 'text', text: item.text }] });
    else if (item.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: item.id, content: item.result };
      const last = messages.at(-1);
      // Los resultados de un mismo turno van juntos en un solo mensaje.
      if (last?.role === 'user' && last.content[0].type === 'tool_result') last.content.push(block);
      else messages.push({ role: 'user', content: [block] });
    } else {
      const content = [];
      if (item.text) content.push({ type: 'text', text: item.text });
      for (const c of item.calls) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} });
      if (content.length) messages.push({ role: 'assistant', content });
    }
  }
  return messages;
}

const NOTE_HEADER = '[System Note — Compacted earlier context]';

/**
 * Resume los turnos antiguos en una nota. Corta siempre antes de un mensaje del
 * usuario (así no quedan resultados de herramienta huérfanos) y, si no cabe,
 * pierde lo más viejo. Devuelve null si no hay nada que compactar.
 */
export function compactHistory(history, budgetTokens, keep = 6) {
  const start = history[0]?.role === 'note' ? 1 : 0;
  let split = history.length - keep;
  while (split > start && history[split].role !== 'user') split -= 1;
  if (split <= start) return null;
  const older = history.slice(start, split);
  const previous = start ? history[0].text.slice(NOTE_HEADER.length + 1) : '';
  const charBudget = Math.max(2400, Math.round(budgetTokens * 0.12 * 4));
  const perMessage = Math.max(140, Math.floor((charBudget - previous.length) / older.length));
  const added = older.map((m) => `${m.role}: ${(m.text || m.result || '').slice(0, perMessage)}`).join('\n');
  const body = [previous, added].filter(Boolean).join('\n').slice(-charBudget);
  return { history: [{ role: 'note', text: `${NOTE_HEADER}\n${body}` }, ...history.slice(split)], removed: older.length };
}

const safeMaxTokens = ({ maxTokens, contextWindow }) => {
  const target = Number.isFinite(maxTokens) && maxTokens > 0
    ? maxTokens
    : Math.floor((Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 32768) * 0.25);
  return Math.min(8192, Math.max(1024, target));
};

export function buildBody(provider, { model, system: basePrompt, history: full, tools, temperature, reasoningEffort, maxTokens, contextWindow }) {
  // Las notas de compactación viajan como parte del mensaje de sistema.
  const system = [basePrompt, ...full.filter((i) => i.role === 'note').map((i) => i.text)].join('\n');
  const history = full.filter((i) => i.role !== 'note');
  if (provider === 'anthropic') {
    const body = { model, max_tokens: safeMaxTokens({ maxTokens, contextWindow }), stream: true, system, messages: anthropicMessages(history) };
    if (typeof temperature === 'number' && !Number.isNaN(temperature)) body.temperature = temperature;
    if (tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    return body;
  }
  const body = { model, stream: true, stream_options: { include_usage: true }, messages: openAiMessages(system, history) };
  if (typeof temperature === 'number' && !Number.isNaN(temperature)) body.temperature = temperature;
  if (provider === 'openai' && reasoningEffort && reasoningEffort !== 'off') body.reasoning_effort = reasoningEffort;
  if (tools.length) body.tools = tools.map((t) => ({ type: 'function', function: t }));
  return body;
}

/* ---------- Flujo de respuesta ---------- */
function parseArguments(raw) {
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

export function createParser(provider) {
  let text = '';
  let reasoning = '';
  let output = null;
  let promptTokens = null;
  let totalTokens = null;
  let error = null;
  let chunks = 0;
  const calls = new Map(); // índice → {id, name, raw}

  function anthropic(event) {
    if (event.type === 'error') error = event.error?.message ?? 'Error from provider';
    if (event.type === 'message_start' && event.message?.usage?.input_tokens) promptTokens = event.message.usage.input_tokens;
    if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
      calls.set(event.index, { id: event.content_block.id, name: event.content_block.name, raw: '' });
    }
    if (event.type === 'content_block_delta') {
      const { delta } = event;
      if (delta?.type === 'text_delta') text += delta.text ?? '';
      if (delta?.type === 'thinking_delta') reasoning += delta.thinking ?? '';
      if (delta?.type === 'input_json_delta') {
        const call = calls.get(event.index);
        if (call) call.raw += delta.partial_json ?? '';
      }
      chunks += 1;
    }
    if (event.type === 'message_delta' && event.usage) output = event.usage.output_tokens;
  }

  function openAi(event) {
    if (event.error) error = event.error.message ?? String(event.error);
    if (event.usage?.prompt_tokens) promptTokens = event.usage.prompt_tokens;
    if (event.usage?.completion_tokens) output = event.usage.completion_tokens;
    if (event.usage?.total_tokens) totalTokens = event.usage.total_tokens;
    const delta = event.choices?.[0]?.delta;
    if (!delta) return;
    chunks += 1;
    if (delta.content) text += delta.content;
    reasoning += delta.reasoning_content ?? delta.reasoning ?? '';
    for (const part of delta.tool_calls ?? []) {
      const index = part.index ?? calls.size;
      const call = calls.get(index) ?? { id: '', name: '', raw: '' };
      calls.set(index, call);
      if (part.id) call.id = part.id;
      if (part.function?.name) call.name = part.function.name;
      call.raw += part.function?.arguments ?? '';
    }
  }

  return {
    push(data) {
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      (provider === 'anthropic' ? anthropic : openAi)(event);
    },
    get text() {
      return text;
    },
    get reasoning() {
      return reasoning;
    },
    get chunks() {
      return chunks;
    },
    result() {
      return {
        text,
        calls: [...calls.values()].map((c, index) => ({ id: c.id || `call_${Date.now()}_${index}`, name: c.name, args: parseArguments(c.raw) })),
        output,
        promptTokens,
        totalTokens,
        error,
      };
    },
  };
}

/** Algunos modelos locales escriben su razonamiento dentro del texto. */
export const visibleText = (text) => text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();

/* ---------- Rutas ---------- */
const SENSITIVE = /^(\.env(\..*)?|.*\.(pem|key|pfx|p12|kdbx|keystore|jks)|id_(rsa|ed25519|ecdsa|dsa).*|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml|toml|txt)|serviceaccount.*\.json)$/i;

/** Archivos cuyo contenido el agente nunca lee. */
export function isSensitive(path) {
  const parts = path.split(/[\\/]/);
  return parts.some((part) => part.toLowerCase() === '.git') || SENSITIVE.test(parts.at(-1));
}

/** Ruta relativa que dio el modelo → ruta completa dentro del proyecto. */
export function resolvePath(roots, requested) {
  if (!roots.length) throw new Error('No folder is open');
  if (typeof requested !== 'string' || !requested.trim()) throw new Error('path is required');
  const clean = requested.trim().replace(/^@/, '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (/^([a-z]:|\/)/i.test(clean)) throw new Error('Use a path relative to the project folder');
  let parts = clean.split('/').filter((part) => part && part !== '.');
  // En Windows "..." o ".. " también suben de carpeta o se recortan.
  if (parts.some((part) => /[. ]$/.test(part) || /[<>:"|?*]/.test(part))) throw new Error('Invalid path');
  let root = roots[0];
  if (roots.length > 1) {
    const named = roots.find((r) => r.name === parts[0]);
    if (named) {
      root = named;
      parts = parts.slice(1);
    }
  }
  if (!parts.length) throw new Error('Invalid path');
  return `${root.path}\\${parts.join('\\')}`;
}

/** El agente no puede tocar la configuración que ejecuta cosas. */
export const isProtected = (path) => path.split(/[\\/]/).some((part) => ['.git', '.kuro'].includes(part.toLowerCase()));

/* ---------- Diferencias por línea ---------- */
const MAX_LCS = 1500;

export function lineDiff(before, after) {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const lines = a.slice(0, start).map((text) => ({ type: ' ', text }));
  if (x.length > MAX_LCS || y.length > MAX_LCS) {
    for (const text of x) lines.push({ type: '-', text });
    for (const text of y) lines.push({ type: '+', text });
  } else {
    const table = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i -= 1) {
      for (let j = y.length - 1; j >= 0; j -= 1) {
        table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        lines.push({ type: ' ', text: x[i] });
        i += 1;
        j += 1;
      } else if (i < x.length && (j >= y.length || table[i + 1][j] >= table[i][j + 1])) {
        lines.push({ type: '-', text: x[i] });
        i += 1;
      } else {
        lines.push({ type: '+', text: y[j] });
        j += 1;
      }
    }
  }
  for (const text of a.slice(endA)) lines.push({ type: ' ', text });
  return { lines, added: lines.filter((l) => l.type === '+').length, removed: lines.filter((l) => l.type === '-').length };
}

/**
 * Recorta a `max` caracteres por líneas enteras. Con `tail` se conservan las últimas (terminal);
 * sin él, las primeras (diagnósticos).
 */
export function fitLines(lines, max, { tail = false } = {}) {
  const source = tail ? [...lines].reverse() : lines;
  const kept = [];
  let size = 0;
  for (const line of source) {
    if (size + line.length + 1 > max) break;
    size += line.length + 1;
    kept.push(line);
  }
  if (tail) kept.reverse();
  const omitted = lines.length - kept.length;
  if (omitted) kept[tail ? 'unshift' : 'push'](`[${omitted} more lines omitted]`);
  return kept.join('\n');
}
