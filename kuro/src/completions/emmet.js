// Emmet como una sugerencia más: solo en marcado HTML, en JSX y al empezar una declaración CSS.

import { snippetCompletion } from '@codemirror/autocomplete';
import { cssLanguage } from '@codemirror/lang-css';
import { htmlLanguage } from '@codemirror/lang-html';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { syntaxTree } from '@codemirror/language';
import expandAbbreviation, { extract } from 'emmet';

// Etiquetas que se reconocen como inicio de una abreviatura: así la prosa (`e.g.`) no se expande.
const TAGS = new Set(
  'a abbr address area article aside audio b base blockquote body br btn button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p param picture pre progress q ruby s samp script section select small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track u ul var video wbr'.split(' '),
);
// Las que se ofrecen mientras aún se está escribiendo su nombre.
const STARTERS = ['!', 'html:5', 'link:css', 'script:src', 'style', 'div', 'span', 'ul', 'button', 'input', 'section'];

const meaningful = (abbreviation) => {
  if (abbreviation === '!') return true;
  if (abbreviation.includes('!')) return false;
  const rest = abbreviation.replace(/^\(+/, '');
  if (/^[.#][A-Za-z_]/.test(rest)) return true;
  return TAGS.has(/^[A-Za-z][A-Za-z0-9]*/.exec(rest)?.[0]);
};

/** Expande a la sintaxis de snippets de CodeMirror; null si Emmet no la entiende. */
export function expandEmmet(abbreviation, syntax = 'html') {
  let field = 0;
  let out;
  try {
    out = expandAbbreviation(abbreviation, {
      type: syntax === 'css' ? 'stylesheet' : 'markup',
      syntax,
      options: { 'output.field': (_index, placeholder) => `\u0000${(field += 1)}:${placeholder}\u0000` },
    });
  } catch {
    return null;
  }
  if (!out) return null;
  // Las llaves del texto se escapan; los huecos usan las suyas.
  return {
    template: out.replace(/[{}]/g, '\\$&').replace(/\u0000(\d+):([^\u0000]*)\u0000/g, '${$1:$2}'),
    preview: out.replace(/\u0000\d+:([^\u0000]*)\u0000/g, '$1'),
  };
}

function option(label, syntax) {
  const expanded = expandEmmet(label, syntax);
  return expanded && snippetCompletion(expanded.template, { label, detail: 'Emmet', type: 'keyword', info: expanded.preview });
}

function ancestors(state, pos) {
  const nodes = [];
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) nodes.push(node);
  return nodes;
}

/** Contenido HTML: ni dentro de una etiqueta ni justo tras `<`. */
function inHtmlContent(state, pos, from) {
  if (/<\/?$/.test(state.sliceDoc(Math.max(0, from - 2), from))) return false;
  for (const node of ancestors(state, pos)) {
    if (node.type.isTop) break;
    if (/Tag$|Attribute/.test(node.name) && pos < node.to) return false;
  }
  return true;
}

/** Texto hijo de un elemento JSX, fuera de las etiquetas y de `{…}`. */
function inJsxContent(state, pos) {
  for (const node of ancestors(state, pos)) {
    if (/^JSX(Escape|OpenTag|CloseTag|SelfClosingTag|StartTag|EndTag|Attribute|AttributeValue)$/.test(node.name)) return false;
    if (node.name === 'JSXElement' || node.name === 'JSXFragment') return true;
  }
  return false;
}

function markupSource(syntax, allowed) {
  return (context) => {
    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    const found = extract(line.text.slice(0, pos - line.from), pos - line.from, { type: 'markup' });
    if (!found || found.end !== pos - line.from) return null;
    const from = line.from + found.start;
    if (!allowed(state, pos, from)) return null;
    const typed = found.abbreviation;
    const labels = new Set();
    if (meaningful(typed)) labels.add(typed);
    for (const starter of STARTERS) if (starter.startsWith(typed.toLowerCase())) labels.add(starter);
    const options = [...labels].map((label) => option(label, syntax)).filter(Boolean);
    return options.length ? { from, options } : null;
  };
}

function cssSource(context) {
  const { state, pos } = context;
  const match = context.matchBefore(/[A-Za-z][\w!#%.-]*$/);
  if (!match) return null;
  const line = state.doc.lineAt(match.from);
  // Solo donde empieza una declaración dentro de una regla.
  if (!/(^|[{;])\s*$/.test(state.sliceDoc(line.from, match.from))) return null;
  if (!ancestors(state, pos).some((node) => node.name === 'Block')) return null;
  const found = option(match.text, 'css');
  // `color` → `color: ;` no aporta nada sobre el completado de propiedades.
  if (!found || found.info.startsWith(`${match.text}:`)) return null;
  return { from: match.from, options: [found] };
}

function register(id, language, source) {
  source.kuroSnippets = id;
  source.kuroEmmet = true; // sin snippets del usuario: esos van con la fuente propia del lenguaje
  return language.data.of({ autocomplete: source });
}

export default [
  register('html', htmlLanguage, markupSource('html', inHtmlContent)),
  register('css', cssLanguage, cssSource),
  register('javascript', javascriptLanguage, markupSource('jsx', inJsxContent)),
];
