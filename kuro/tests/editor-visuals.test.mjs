import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureSyntaxTree, LanguageDescription } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { kuroLanguages } from '../src/completions/index.js';
import { bracketDepths, guideCount, stickyScopes, visualExtensions, VISUAL_SETTINGS } from '../src/editor-visuals.js';
import { parseSettings } from '../src/settings-helpers.js';

async function stateFor(name, doc) {
  const language = await LanguageDescription.matchFilename(kuroLanguages, name).load();
  const state = EditorState.create({ doc, extensions: [language] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}

test('cada ayuda visual se puede apagar y no se carga', () => {
  const size = (settings) => visualExtensions(settings).length;
  assert.equal(size({}), 4); // tema y las tres
  for (const key of VISUAL_SETTINGS) assert.equal(size({ [key]: false }), 3);
  assert.equal(size(Object.fromEntries(VISUAL_SETTINGS.map((key) => [key, false]))), 0);
});

test('los tres ajustes se leen de settings.json y solo si son booleanos', () => {
  for (const key of VISUAL_SETTINGS) {
    assert.equal(parseSettings(JSON.stringify({ [key]: false }))[key], false);
    assert.equal(parseSettings(JSON.stringify({ [key]: false }), { project: true })[key], false);
    assert.equal(parseSettings(JSON.stringify({ [key]: 'no' }))[key], undefined);
  }
});

test('guías según la sangría, también en líneas en blanco y con tabuladores', () => {
  const { doc } = EditorState.create({ doc: 'a {\n    b {\n\n        c\n    }\n\n}\n\tz\n      w' });
  const counts = Array.from({ length: doc.lines }, (_, i) => guideCount(doc, i + 1, 4, 4));
  assert.deepEqual(counts, [0, 1, 1, 2, 1, 0, 0, 1, 2]);
});

test('la profundidad de los paréntesis sale del árbol e ignora cadenas y comentarios', async () => {
  const state = await stateFor('a.js', 'f(a[0], { x: "(}" }); // (\n');
  const found = bracketDepths(state).map((b) => `${state.sliceDoc(b.from, b.to)}${b.depth}`);
  assert.deepEqual(found, ['(0', '[1', ']1', '{1', '}1', ')0']);
});

test('la barra fija muestra la función y la clase que contienen la primera línea', async () => {
  const cases = {
    'a.js': 'class A {\n  run() {\n    const x = 1;\n    return x;\n  }\n}\n',
    'a.py': 'class A:\n    def run(self):\n        x = 1\n        return x\n',
    'a.rs': 'impl A {\n    fn run(&self) -> i32 {\n        let x = 1;\n        x\n    }\n}\n',
  };
  for (const [name, doc] of Object.entries(cases)) {
    const state = await stateFor(name, doc);
    const rows = stickyScopes(state, state.doc.line(4).from);
    assert.deepEqual(rows.map((r) => r.number), [1, 2], name);
    assert.deepEqual(stickyScopes(state, 0), [], name);
  }
});

test('como mucho tres encabezados, los más cercanos', async () => {
  const state = await stateFor('a.js', 'function a() {\n function b() {\n  function c() {\n   function d() {\n    x;\n   }\n  }\n }\n}\n');
  assert.deepEqual(stickyScopes(state, state.doc.line(5).from).map((r) => r.number), [2, 3, 4]);
});
