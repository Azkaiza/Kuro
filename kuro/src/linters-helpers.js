// Ajuste `editor.externalTools`, fusión de diagnósticos por origen y aplicación del
// formato. Sin DOM, para poder probarlo.

const TOOLS = ['eslint', 'prettier', 'ruff'];
const FORMATTERS = ['prettier', 'ruff', 'lsp'];

export const DEFAULT_EXTERNAL_TOOLS = { eslint: true, prettier: true, ruff: true, lintOnType: false, formatters: {} };

const LANGUAGES = [
  ['javascript', /\.([cm]?js|jsx)$/i],
  ['typescript', /\.([cm]?ts|tsx)$/i],
  ['python', /\.pyi?$/i],
  ['json', /\.jsonc?$/i],
  ['css', /\.(s?css|less)$/i],
  ['html', /\.html?$/i],
  ['markdown', /\.(md|markdown)$/i],
  ['yaml', /\.ya?ml$/i],
  ['vue', /\.vue$/i],
];

export const languageKey = (name) => LANGUAGES.find(([, pattern]) => pattern.test(name ?? ''))?.[0] ?? null;

/** Solo las claves presentes y válidas, para poder combinar usuario y proyecto. */
export function normalizeExternalTools(value) {
  const clean = {};
  if (!value || typeof value !== 'object') return clean;
  for (const key of [...TOOLS, 'lintOnType']) if (typeof value[key] === 'boolean') clean[key] = value[key];
  if (value.formatters && typeof value.formatters === 'object') {
    clean.formatters = {};
    for (const [language, wanted] of Object.entries(value.formatters)) {
      const order = [wanted].flat().filter((item) => FORMATTERS.includes(item));
      if (order.length) clean.formatters[language] = order;
    }
  }
  return clean;
}

export const mergeExternalTools = (...layers) =>
  layers.reduce((all, layer) => ({ ...all, ...layer, formatters: { ...all.formatters, ...layer?.formatters } }), DEFAULT_EXTERNAL_TOOLS);

/** Linter que toca a ese archivo, o `null` si no hay o está desactivado. */
export function lintTool(name, tools = DEFAULT_EXTERNAL_TOOLS) {
  const language = languageKey(name);
  const tool = language === 'python' ? 'ruff' : language === 'javascript' || language === 'typescript' ? 'eslint' : null;
  return tool && tools[tool] !== false ? tool : null;
}

/**
 * Orden en que se intenta formatear. El servidor de lenguaje queda siempre como
 * último recurso; una herramienta desactivada o de otro lenguaje se salta.
 */
export function formatterChain(name, tools = DEFAULT_EXTERNAL_TOOLS) {
  const language = languageKey(name);
  if (!language) return ['lsp'];
  const own = language === 'python' ? 'ruff' : 'prettier';
  const wanted = tools.formatters?.[language] ?? [own];
  const chain = wanted.filter((item) => item === 'lsp' || (item === own && tools[own] !== false));
  return chain.includes('lsp') ? chain : [...chain, 'lsp'];
}

/**
 * `sources` es `[origen, mapa de ruta → { path, items }]`. Cada origen tiene su mapa,
 * así que publicar en uno nunca borra lo de otro; cada aviso queda etiquetado.
 */
export function mergeSources(sources) {
  const merged = new Map();
  for (const [origin, map] of sources) {
    for (const [key, entry] of map) {
      const items = entry.items.map((item) => ({ ...item, origin }));
      merged.set(key, { path: entry.path, items: [...(merged.get(key)?.items ?? []), ...items] });
    }
  }
  return merged;
}

/** Las herramientas cuentan desde 1; el editor, desde 0 y en unidades UTF-16. Ruff cuenta caracteres. */
function position(lines, line, column, byCharacter) {
  const text = lines[line - 1] ?? '';
  const character = byCharacter ? Array.from(text).slice(0, column - 1).join('').length : column - 1;
  return { line: line - 1, character };
}

/** A la forma de diagnóstico de LSP, que es la que pinta el editor y lista Problems. */
export function toDiagnostics(found, tool, text) {
  const lines = text.split('\n');
  return found.map((item) => ({
    range: {
      start: position(lines, item.line, item.column, tool === 'ruff'),
      end: position(lines, item.endLine, item.endColumn, tool === 'ruff'),
    },
    severity: item.severity,
    code: item.code,
    message: item.code ? `${item.message} (${item.code})` : item.message,
  }));
}

/** El tramo que cambia, para no reescribir todo el archivo en el historial de deshacer. */
export function minimalChange(before, after) {
  if (before === after) return null;
  const limit = Math.min(before.length, after.length);
  let from = 0;
  while (from < limit && before[from] === after[from]) from += 1;
  let end = 0;
  while (end < limit - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

const WORD = /[\p{L}\p{N}_]/u;

/**
 * Dónde dejar el cursor tras formatear. Un formateador mueve sobre todo espacios y
 * puntuación, así que dentro del tramo cambiado se cuentan las letras y cifras.
 */
export function mapCursor(before, after, position, change = minimalChange(before, after)) {
  if (!change || position <= change.from) return position;
  if (position >= change.to) return position + change.insert.length - (change.to - change.from);
  let words = 0;
  let gap = 0;
  for (let i = 0; i < position; i += 1) {
    if (WORD.test(before[i])) {
      words += 1;
      gap = 0;
    } else gap += 1;
  }
  let at = 0;
  for (let seen = 0; at < after.length && seen < words; at += 1) if (WORD.test(after[at])) seen += 1;
  while (gap > 0 && at < after.length && !WORD.test(after[at])) {
    at += 1;
    gap -= 1;
  }
  return at;
}

const lineStarts = (text) => [0, ...[...text.matchAll(/\n/g)].map((match) => match.index + 1)];

/**
 * Mueve los avisos mientras no se vuelve a ejecutar la herramienta. Los que caen en
 * el texto cambiado se descartan: ya no se sabe si siguen siendo ciertos.
 */
export function shiftDiagnostics(items, before, after) {
  const change = minimalChange(before, after);
  if (!change) return items;
  const from = lineStarts(before);
  const to = lineStarts(after);
  const offset = ({ line, character }) => Math.min((from[line] ?? before.length) + character, before.length);
  const place = (value) => {
    let line = to.length - 1;
    while (line > 0 && to[line] > value) line -= 1;
    return { line, character: value - to[line] };
  };
  const delta = change.insert.length - (change.to - change.from);
  return items.flatMap((item) => {
    const start = offset(item.range.start);
    const end = offset(item.range.end);
    if (end <= change.from && start < change.from) return [item];
    if (start < change.to) return [];
    return [{ ...item, range: { start: place(start + delta), end: place(end + delta) } }];
  });
}

/**
 * Qué hacer con la respuesta del formateador. `handled` falso deja el turno al
 * siguiente de la cadena.
 */
export function formatOutcome(report, sent) {
  if (report.status === 'ok') {
    // Una salida vacía para un archivo con contenido sería borrarlo.
    const usable = typeof report.text === 'string' && (report.text !== '' || sent.trim() === '');
    return { handled: true, change: usable ? minimalChange(sent, report.text) : null };
  }
  if (report.status === 'error') return { handled: true, change: null, error: `${report.tool}: ${report.message}` };
  if (report.status === 'cancelled') return { handled: true, change: null };
  const hint =
    report.status === 'not-found' ? `${report.tool} is not installed. Run: ${(report.install ?? []).join(' or ')}`
    : report.status === 'untrusted' ? `${report.tool} is blocked until you trust this folder.`
    : null;
  return { handled: false, change: null, hint };
}
