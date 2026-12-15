import { css, cssLanguage } from '@codemirror/lang-css';
import { languageSnippets, snip } from './shared.js';

/** En el valor de una propiedad (`display: fl`) no van bloques de declaraciones. */
const atDeclarationStart = (state, pos, from) => !/:\s*$/.test(state.sliceDoc(state.doc.lineAt(from).from, from));

export default [
  css().support,
  languageSnippets('css', [cssLanguage], [
    snip('flex', 'display: flex;\nalign-items: ${1:center};\njustify-content: ${2:center};${}', 'CSS'),
    snip('grid', 'display: grid;\ngrid-template-columns: repeat(auto-fit, minmax(${1:200px}, 1fr));\ngap: ${2:1rem};${}', 'CSS'),
  ], { allow: atDeclarationStart }),
];
