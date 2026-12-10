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
