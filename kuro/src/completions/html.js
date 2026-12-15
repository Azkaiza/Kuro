import { htmlCompletionSource, htmlLanguage } from '@codemirror/lang-html';
import { syntaxTree } from '@codemirror/language';
import { languageSnippets } from './shared.js';

/** Solo en el contenido: ni dentro de una etiqueta ni justo tras `<` (ahí completa el paquete). */
function inContent(state, pos, from) {
  if (/<\/?$/.test(state.sliceDoc(Math.max(0, from - 2), from))) return false;
  for (let node = syntaxTree(state).resolveInner(pos, -1); node && !node.type.isTop; node = node.parent) {
    if (/Tag$|Attribute/.test(node.name) && pos < node.to) return false;
  }
  return true;
}

export default [
  htmlLanguage.data.of({ autocomplete: htmlCompletionSource }),
  // Las abreviaturas las expande Emmet (emmet.js); esta fuente queda para los snippets del usuario.
  languageSnippets('html', [htmlLanguage], [], { word: /[\w!:-]*$/, allow: inContent }),
];
