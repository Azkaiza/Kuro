// `.kuro/snippets.json`: { "rust": { "Nombre": { "prefix": "x", "body": "..." | ["..."], "description": "" } } }
// Son texto inerte; el proyecto no puede ejecutar nada con ellos.

import { snippetCompletion } from '@codemirror/autocomplete';
import { fromLspSnippet } from '../lsp-helpers.js';

export function parseUserSnippets(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return {};
  }
  const result = {};
  for (const [language, entries] of Object.entries(data ?? {})) {
    const list = [];
    for (const entry of Object.values(entries ?? {}).slice(0, 200)) {
      const body = Array.isArray(entry?.body) ? entry.body.join('\n') : entry?.body;
      if (typeof entry?.prefix !== 'string' || typeof body !== 'string' || body.length > 5000) continue;
      const detail = typeof entry.description === 'string' ? entry.description.slice(0, 80) : 'project';
      list.push(snippetCompletion(fromLspSnippet(body), { label: entry.prefix, detail, type: 'keyword' }));
    }
    result[language.toLowerCase()] = list;
  }
  return result;
}
