// Matriz de no-mezcla: cada posición del cursor solo recibe las sugerencias de su lenguaje.

import test from 'node:test';
import assert from 'node:assert/strict';
import { CompletionContext } from '@codemirror/autocomplete';
import { ensureSyntaxTree, LanguageDescription } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { createCompletionSource, kuroLanguages, languageCompletions } from '../src/completions/index.js';
import { parseUserSnippets } from '../src/completions/user-snippets.js';
import { fromLspSnippet } from '../src/lsp-helpers.js';

// Etiquetas de snippets que identifican a cada lenguaje.
const ONLY = {
  html: ['!', 'html:5', 'link:css', 'div'],
  js: ['clg', 'arrow', 'afn'],
  css: ['flex', 'grid'],
  py: ['main', 'def', 'print'],
  rs: ['println!', 'impl', 'test'],
};
// Etiquetas que también son legítimas en otro lenguaje (palabras clave o valores propios).
const SHARED = { js: ['def'], rs: ['main'] };

async function stateFor(name, marked) {
  const pos = marked.indexOf('|');
  assert.ok(pos >= 0, 'falta el cursor');
  const doc = marked.slice(0, pos) + marked.slice(pos + 1);
  const description = LanguageDescription.matchFilename(kuroLanguages, name);
  // Los bloques de Markdown cargan su lenguaje aparte: se precarga para analizarlos.
  if (name.endsWith('.md')) await LanguageDescription.matchLanguageName(kuroLanguages, 'python').load();
  const language = description ? await description.load() : [];
  const state = EditorState.create({ doc, extensions: [language, languageCompletions] });
  ensureSyntaxTree(state, doc.length, 5000);
  return { state, pos };
}

async function complete(name, marked, { explicit = true, ...options } = {}) {
  const { state, pos } = await stateFor(name, marked);
  const result = await createCompletionSource(options)(new CompletionContext(state, pos, explicit));
  return { result, state, pos, list: result?.options ?? [], labels: (result?.options ?? []).map((o) => o.displayLabel ?? o.label) };
}

/** Los snippets de `lang` están y no se cuela ninguno de los demás. */
function assertOnly(labels, lang, probe) {
  if (lang) assert.ok(labels.includes(probe), `falta ${probe} en ${labels}`);
  for (const [other, list] of Object.entries(ONLY)) {
    if (other === lang) continue;
    for (const label of list) {
      if (lang && (ONLY[lang].includes(label) || SHARED[lang]?.includes(label))) continue;
      assert.ok(!labels.includes(label), `se ha colado ${label} (${other})`);
    }
  }
}

test('.html fuera de script y style solo ofrece HTML', async () => {
  const { labels } = await complete('a.html', '<body>\n  d|\n</body>');
  assertOnly(labels, 'html', 'div');
});

test('.html dentro de <script> solo ofrece JavaScript', async () => {
  const { labels } = await complete('a.html', '<body>\n<script>\n  c|\n</script>\n</body>');
  assertOnly(labels, 'js', 'clg');
});

test('.html dentro de <style> solo ofrece CSS', async () => {
  const { labels } = await complete('a.html', '<head>\n<style>\n  .a {\n    f|\n  }\n</style>\n</head>');
  assertOnly(labels, 'css', 'flex');
});

test('.py solo ofrece Python', async () => {
  const { labels } = await complete('a.py', 'x = 1\np|');
  assertOnly(labels, 'py', 'print');
});

test('.rs solo ofrece Rust', async () => {
  const { labels } = await complete('a.rs', 'fn uno() {\n    p|\n}');
  assertOnly(labels, 'rs', 'println!');
});

test('.md: el bloque Python ofrece Python y la prosa ningún snippet', async () => {
  const inside = await complete('a.md', '# Título\n\nTexto normal\n\n```python\np|\n```\n');
  assertOnly(inside.labels, 'py', 'print');
  const prose = await complete('a.md', '# Título\n\npalabra pa|\n\n```python\nx = 1\n```\n');
  assertOnly(prose.labels, null);
  assert.ok(prose.labels.includes('palabra'));
});

test('.txt solo ofrece palabras del documento, sin snippets', async () => {
  const { list, labels } = await complete('a.txt', 'manzana pera manzanilla\nman|');
  assert.ok(labels.includes('manzana') && labels.includes('manzanilla'));
  assert.ok(list.every((o) => o.type === 'text'));
});

test('.c y .cs usan sus propios snippets', async () => {
  const c = await complete('a.c', 'i|');
  assert.ok(c.labels.includes('inc'));
  const cs = await complete('a.cs', 'c|');
  assert.ok(cs.labels.includes('cw'));
  for (const label of ['clg', 'arrow', 'flex', 'println!', 'div', 'def']) assert.ok(!cs.labels.includes(label), label);
});

test('.sql ofrece SQL', async () => {
  const { labels } = await complete('a.sql', 's|');
  assert.ok(labels.includes('sel'));
  for (const label of ['clg', 'arrow', 'println!', 'div']) assert.ok(!labels.includes(label), label);
});

test('JSX: en el marcado no van plantillas JS; en las llaves sí', async () => {
  const markup = await complete('a.jsx', 'const a = <div>c|</div>;');
  assert.ok(!markup.labels.includes('clg'));
  const code = await complete('a.jsx', 'const a = <div>{c|}</div>;');
  assert.ok(code.labels.includes('clg'));
});

// Ni plantillas ni palabras del documento dentro de cadenas y comentarios.
const SNIPPETS = ['clg', 'arrow', 'afn', 'println!', 'impl', 'link:css', 'html:5', 'cw'];
for (const [name, source] of [
  ['a.js', 'const palabra = 1;\nconst s = "c|";'],
  ['a.js', 'const palabra = 1;\n// c|'],
  ['a.js', 'const palabra = 1;\n/* c| */'],
  ['a.js', 'const palabra = 1;\nconst s = "c|'],
  ['a.py', 'palabra = 1\n# p|'],
  ['a.py', 'palabra = 1\ns = "p|"'],
  ['a.rs', 'fn palabra() {}\n// p|'],
  ['a.rs', 'fn palabra() {\n    let s = "p|";\n}'],
  ['a.cs', 'int palabra;\n// p|'],
  ['a.css', '.palabra {}\n/* p| */'],
  ['a.html', '<p>palabra</p>\n<!-- p| -->'],
  ['a.html', '<p title="p|">palabra</p>'],
]) {
  test(`sin snippets ni palabras en cadena o comentario: ${name} ${JSON.stringify(source)}`, async () => {
    const { list, labels } = await complete(name, source);
    for (const label of SNIPPETS) assert.ok(!labels.includes(label), `snippet ${label}`);
    assert.ok(!list.some((o) => o.type === 'text' && /palabra/.test(o.label)), `palabras: ${labels}`);
  });
}

test('tras cerrar una cadena vuelve a haber snippets', async () => {
  const { labels } = await complete('a.rs', 'fn uno() {\n    f("x") p|\n}');
  assert.ok(labels.includes('println!'));
});

test('prioridad: el servidor gana al deduplicar y las palabras quedan fuera', async () => {
  const lsp = (context) => ({ from: context.matchBefore(/\w*/).from, options: [{ label: 'def', type: 'keyword', detail: 'server' }] });
  const { list, labels } = await complete('a.py', 'definido = 1\nde|', { lsp });
  const found = list.filter((o) => o.label === 'def' && o.type === 'keyword');
  assert.equal(found.length, 1);
  assert.equal(found[0].detail, 'server');
  assert.ok(!list.some((o) => o.type === 'text'), `palabras: ${labels}`);
});

test('las palabras entran cuando nada de lo anterior coincide', async () => {
  const { labels } = await complete('a.rs', 'let zapato = 1;\nza|');
  assert.ok(labels.includes('zapato'));
});

test('una lista guardada se vuelve a pedir cuando solo quedarían las palabras', async () => {
  const { result, state } = await complete('a.py', 'pantalla = 1\np|');
  assert.ok(!result.options.some((o) => o.label === 'pantalla' && o.type === 'text'));
  assert.equal(result.validFor('pri', result.from, result.from + 3, state), true);
  assert.equal(result.validFor('pantx', result.from, result.from + 5, state), false);
});

test('resultados con distinto inicio se alinean sin perder el filtrado', async () => {
  const lsp = (context) => ({ from: context.pos - 3, options: [{ label: '.pr', type: 'property' }] });
  const { result, state, pos } = await complete('a.py', 'x.pr|', { lsp });
  for (const option of result.options) assert.ok(option.label.startsWith(state.sliceDoc(result.from, pos - 2)), option.label);
});

test('snippets del proyecto: solo en su lenguaje', async () => {
  const own = parseUserSnippets('{"rust":{"a":{"prefix":"zzmio","body":["let ${1:x} = 1;","$0"]}}}');
  const userSnippets = () => own;
  assert.ok((await complete('a.rs', 'z|', { userSnippets })).labels.includes('zzmio'));
  assert.ok(!(await complete('a.py', 'z|', { userSnippets })).labels.includes('zzmio'));
  assert.deepEqual(parseUserSnippets('no es json'), {});
});

test('sin escribir nada no se abre solo', async () => {
  const { result } = await complete('a.txt', 'hola |', { explicit: false });
  assert.equal(result, null);
});

test('los snippets de LSP pasan a la sintaxis de CodeMirror', () => {
  assert.equal(fromLspSnippet('foo(${1:bar}, $2)$0'), 'foo(${1:bar}, ${2})${0}');
  assert.equal(fromLspSnippet('${1:a} + $1'), '${1:a} + ${1:a}');
  assert.equal(fromLspSnippet('{ $0 }'), '\\{ ${0} \\}');
  assert.equal(fromLspSnippet('\\$x ${2|uno,dos|} ${TM_FILENAME:n}'), '$x ${2:uno} n');
  assert.equal(fromLspSnippet('${1:outer ${2:inner}}'), '${1:outer inner}');
});
