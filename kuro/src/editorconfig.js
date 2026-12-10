// Lectura de `.editorconfig` e higiene al guardar. Sin DOM, para poder probarlo.

/** Patrón de sección → expresión regular sobre la ruta relativa con `/`. */
export function globToRegExp(glob) {
  let source = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        source += '.*';
        i += 1;
      } else source += '[^/]*';
    } else if (char === '?') source += '[^/]';
    else if (char === '{') {
      source += '(?:';
      braces += 1;
    } else if (char === '}' && braces) {
      source += ')';
      braces -= 1;
    } else if (char === ',' && braces) source += '|';
    else if (char === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) source += '\\[';
      else {
        source += '[' + glob.slice(i + 1, end).replace(/^!/, '^').replaceAll('\\', '\\\\') + ']';
        i = end;
      }
    } else source += char.replace(/[.+^$()|\\\]}]/g, '\\$&');
  }
  // Sin «/», el patrón vale en cualquier carpeta; con ella, desde la del archivo.
  const prefix = glob.includes('/') ? '^' : '^(?:.*/)?';
  return new RegExp(prefix + (glob.startsWith('/') ? source.slice(1) : source) + '$');
}

export function parseEditorConfig(text) {
  const sections = [];
  let root = false;
  let current = null;
  for (const raw of String(text).replace(/^﻿/, '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      current = { glob: line.slice(1, -1), values: {} };
      sections.push(current);
      continue;
    }
    const at = line.indexOf('=');
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim().toLowerCase();
    if (current) current.values[key] = value;
    else if (key === 'root') root = value === 'true';
  }
  return { root, sections };
}

/**
 * `files` va de la carpeta más cercana al archivo a la más lejana:
 * [{ relative, config }]. Gana la más cercana y, dentro de ella, la última sección.
 */
export function resolveEditorConfig(files) {
  const merged = {};
  for (let i = files.length - 1; i >= 0; i -= 1) {
    const { relative, config } = files[i];
    for (const section of config.sections) {
      let matches = false;
      try {
        matches = globToRegExp(section.glob).test(relative);
      } catch {
        matches = false;
      }
      if (matches) Object.assign(merged, section.values);
    }
  }
  const result = {};
  const size = Number(merged.indent_size === 'tab' ? merged.tab_width : merged.indent_size);
  if (Number.isInteger(size) && size > 0 && size <= 16) result.indentSize = size;
  if (merged.indent_style === 'tab' || merged.indent_style === 'space') result.indentStyle = merged.indent_style;
  if (merged.end_of_line === 'lf' || merged.end_of_line === 'crlf') result.eol = merged.end_of_line;
  if (merged.trim_trailing_whitespace) result.trim = merged.trim_trailing_whitespace === 'true';
  if (merged.insert_final_newline) result.finalNewline = merged.insert_final_newline === 'true';
  return result;
}

/** Cambios {from, to, insert} que aplicar antes de guardar; `skip` son líneas que no se recortan. */
export function hygieneChanges(text, { trim = false, finalNewline = false, skip = new Set() } = {}) {
  const changes = [];
  if (trim) {
    let from = 0;
    let number = 1;
    for (const line of text.split('\n')) {
      const spaces = line.length - line.replace(/[ \t]+$/, '').length;
      if (spaces && !skip.has(number)) changes.push({ from: from + line.length - spaces, to: from + line.length, insert: '' });
      from += line.length + 1;
      number += 1;
    }
  }
  if (finalNewline && text.length && !text.endsWith('\n')) changes.push({ from: text.length, to: text.length, insert: '\n' });
  return changes;
}
