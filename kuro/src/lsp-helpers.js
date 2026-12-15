// Pure LSP text-edit and incremental-diff helpers (testable under Node without DOM).

export function posAtOffset(text, offset) {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, character: clamped - lineStart };
}

export function incrementalRangeFromStrings(oldStr, newStr) {
  if (oldStr === newStr) return [];
  let start = 0;
  const minLen = Math.min(oldStr.length, newStr.length);
  while (start < minLen && oldStr.charCodeAt(start) === newStr.charCodeAt(start)) start += 1;
  let oldEnd = oldStr.length;
  let newEnd = newStr.length;
  while (oldEnd > start && newEnd > start && oldStr.charCodeAt(oldEnd - 1) === newStr.charCodeAt(newEnd - 1)) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return [{
    range: { start: posAtOffset(oldStr, start), end: posAtOffset(oldStr, oldEnd) },
    text: newStr.slice(start, newEnd),
  }];
}

export function applyTextEditsToString(raw, edits) {
  const lines = raw.split('\n');
  const lineStarts = [0];
  for (let i = 0; i < lines.length - 1; i++) {
    lineStarts.push(lineStarts[i] + lines[i].length + 1);
  }
  const toIdx = (pos) => {
    const l = Math.max(0, Math.min(pos?.line ?? 0, lines.length - 1));
    const lineLen = lines[l].replace(/\r$/, '').length;
    const ch = Math.max(0, Math.min(pos?.character ?? 0, lineLen));
    return lineStarts[l] + ch;
  };
  const sorted = [...edits]
    .map((e) => ({ from: toIdx(e.range.start), to: toIdx(e.range.end), text: e.newText ?? '' }))
    .sort((a, b) => b.from - a.from || b.to - a.to);
  let out = raw;
  for (const e of sorted) {
    out = out.slice(0, e.from) + e.text + out.slice(e.to);
  }
  return out;
}

/** Ediciones por archivo y operaciones (crear, renombrar, borrar) que no se admiten. */
export function planWorkspaceEdit(edit) {
  const byUri = new Map();
  const unsupported = [];
  const add = (uri, edits) => {
    if (uri && Array.isArray(edits) && edits.length) byUri.set(uri, [...(byUri.get(uri) ?? []), ...edits]);
  };
  for (const [uri, edits] of Object.entries(edit?.changes ?? {})) add(uri, edits);
  for (const change of edit?.documentChanges ?? []) {
    if (change?.kind) unsupported.push(change.kind);
    else add(change?.textDocument?.uri, change?.edits);
  }
  return { byUri, unsupported };
}

/** Decodifica los deltas de `textDocument/semanticTokens/full`. */
export function decodeSemanticTokens(data, tokenTypes) {
  const tokens = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    const [deltaLine, deltaStart, length, type] = data.slice(i, i + 4);
    line += deltaLine;
    character = deltaLine ? deltaStart : character + deltaStart;
    tokens.push({ line, character, length, type: tokenTypes[type] ?? 'unknown' });
  }
  return tokens;
}

export function validateWorkspaceEditDocs(targets) {
  for (const t of targets) {
    if (t.isDirty && !t.synced) {
      return { ok: false, failureReason: `Unsaved changes in ${t.name}` };
    }
  }
  return { ok: true };
}

/**
 * Convierte un snippet de LSP (`$1`, `${1:foo}`, `${2|a,b|}`, `$0`, variables) a la sintaxis de
 * CodeMirror. Las llaves literales se escapan para que no se tomen como campos.
 */
export function fromLspSnippet(text) {
  const defaults = new Map();
  let at = 0;
  const literal = (value) => value.replace(/[{}]/g, '\\$&');
  const field = (number, value) => {
    if (value && !defaults.has(number)) defaults.set(number, value);
    const shown = value || defaults.get(number) || '';
    // CodeMirror no admite llaves dentro de un campo: se deja como texto.
    if (/[{}]/.test(shown)) return literal(shown);
    return `\${${number}${shown ? `:${shown}` : ''}}`;
  };
  /** Lee hasta `stop`; con `plain` devuelve el texto sin escapar (valor por defecto de un campo). */
  const read = (stop, plain) => {
    let out = '';
    while (at < text.length && text[at] !== stop) {
      const char = text[at];
      if (char === '\\' && /[$}\\,|]/.test(text[at + 1] ?? '')) {
        out += plain ? text[at + 1] : literal(text[at + 1]);
        at += 2;
        continue;
      }
      if (char === '$') {
        const simple = /^\$(\d+|[A-Za-z_]\w*)/.exec(text.slice(at));
        if (simple) {
          at += simple[0].length;
          if (/^\d/.test(simple[1])) out += plain ? (defaults.get(Number(simple[1])) ?? '') : field(Number(simple[1]), '');
          continue;
        }
        const open = /^\$\{(\d+|[A-Za-z_]\w*)/.exec(text.slice(at));
        if (open) {
          at += open[0].length;
          let value = '';
          if (text[at] === ':') {
            at += 1;
            value = read('}', true);
          } else if (text[at] === '|') {
            const end = text.indexOf('|}', at + 1);
            value = text.slice(at + 1, end < 0 ? text.length : end).split(/(?<!\\),/)[0];
            at = end < 0 ? text.length : end + 1;
          } else {
            read('}', true); // transformaciones de variables: se ignoran
          }
          at += 1;
          if (/^\d/.test(open[1])) out += plain ? value : field(Number(open[1]), value);
          else out += plain ? value : literal(value);
          continue;
        }
      }
      out += plain ? char : literal(char);
      at += 1;
    }
    return out;
  };
  return read(undefined, false);
}

const SYMBOL_KINDS = ['', 'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum', 'interface', 'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enum member', 'struct', 'event', 'operator', 'type'];
const before = (a, b) => a.line - b.line || a.character - b.character;

/**
 * `textDocument/documentSymbol` en un árbol único. Acepta la forma jerárquica y la plana
 * (SymbolInformation), que se anida según qué rango contiene a cuál.
 */
export function normalizeSymbols(result) {
  if (!Array.isArray(result)) return [];
  const node = (item, start) => ({ name: item.name, kind: SYMBOL_KINDS[item.kind] ?? 'symbol', line: start.line + 1, column: start.character, children: [] });
  if (!result[0]?.location) {
    const convert = (items) =>
      [...items]
        .sort((a, b) => before(a.range.start, b.range.start))
        .map((item) => ({ ...node(item, (item.selectionRange ?? item.range).start), children: convert(item.children ?? []) }));
    return convert(result);
  }
  const roots = [];
  const open = [];
  const sorted = [...result].sort((a, b) => before(a.location.range.start, b.location.range.start) || before(b.location.range.end, a.location.range.end));
  for (const item of sorted) {
    const { range } = item.location;
    while (open.length && before(range.end, open.at(-1).end) > 0) open.pop();
    const entry = node(item, range.start);
    (open.at(-1)?.node.children ?? roots).push(entry);
    open.push({ node: entry, end: range.end });
  }
  return roots;
}
