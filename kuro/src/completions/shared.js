// Utilidades de los snippets por lenguaje. Sin DOM: las pruebas lo importan desde Node.

import { snippetCompletion } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';

export const snip = (label, body, detail) => snippetCompletion(body, { label, detail, type: 'keyword' });

/** ¿Está el cursor dentro de una cadena o un comentario del lenguaje de esa posición? */
export function inStringOrComment(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    // El código interpolado dentro de una cadena vuelve a ser código.
    if (/^(Interpolation|FormatReplacement|JSXEscape)$/.test(node.name)) return false;
    const comment = /comment/i.test(node.name);
    if (comment || /string|attributevalue/i.test(node.name)) {
      if (pos !== node.to) return true;
      // Justo después de cerrarse ya se está fuera.
      const text = state.sliceDoc(node.from, node.to);
      return !(comment ? /(\*\/|-->)$/.test(text) : text.length > 1 && /["'`]#*$/.test(text));
    }
    if (node.type.isTop) break;
  }
  return false;
}

/**
 * Registra los snippets de un lenguaje en sus datos de lenguaje: CodeMirror decide cuál toca
 * según la posición exacta del cursor en el árbol (script/style en HTML, bloques en Markdown...).
 */
export function languageSnippets(id, languages, entries, { word = /[\w!]*$/, allow } = {}) {
  const source = (context) => {
    const match = context.matchBefore(word);
    const from = match ? match.from : context.pos;
    if (from === context.pos && !context.explicit) return null;
    // Tras `.`, `::` o `->` se está accediendo a un miembro: ahí no van plantillas.
    if (/(\.|::|->)$/.test(context.state.sliceDoc(Math.max(0, from - 2), from))) return null;
    if (allow && !allow(context.state, context.pos, from)) return null;
    return { from, options: entries, validFor: /^[\w!:-]*$/ };
  };
  source.kuroSnippets = id;
  source.kuroWord = word;
  return languages.map((language) => language.data.of({ autocomplete: source }));
}
