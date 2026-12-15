import { javascript, javascriptLanguage } from '@codemirror/lang-javascript';
import { syntaxTree } from '@codemirror/language';
import { languageSnippets, snip } from './shared.js';

/** Dentro del marcado JSX no van plantillas de sentencias JavaScript. */
function outsideJsxMarkup(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node && !node.type.isTop; node = node.parent) {
    if (node.name === 'JSXEscape') return true;
    if (node.name.startsWith('JSX')) return false;
  }
  return true;
}

export default [
  // El completado nativo, también donde el paquete no se carga entero (bloques de Markdown).
  javascript().support,
  languageSnippets('javascript', [javascriptLanguage], [
    snip('clg', 'console.log(${1});${}', 'JS/TS'),
    snip('arrow', 'const ${1:name} = (${2}) => {\n\t${}\n};', 'JS/TS'),
    snip('afn', 'async function ${1:name}(${2}) {\n\t${}\n}', 'JS/TS'),
  ], { allow: outsideJsxMarkup }),
];
