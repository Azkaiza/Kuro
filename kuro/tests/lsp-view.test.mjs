import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import {
  closePeek, inlayField, occurrenceField, openPeek, parseHighlights, parseInlayHints,
  peekField, peekSlice, setInlayHints, setOccurrences,
} from '../src/lsp-view.js';
import { parseSettings } from '../src/settings-helpers.js';

const at = (line, character) => ({ line, character });
const range = (line, from, to) => ({ start: at(line, from), end: at(line, to) });
const source = 'let total = 1;\nadd(total, 2);\ntotal = 3;';

/** Vista mínima: estado y dispatch, sin DOM. */
function viewOf(doc) {
  const view = {
    state: EditorState.create({ doc, extensions: [occurrenceField, inlayField, peekField] }),
    dispatch(spec) {
      this.state = this.state.update(spec).state;
    },
  };
  return view;
}
const decorations = (set) => {
  const out = [];
  set.between(0, 1e9, (from, to, deco) => void out.push({ from, to, class: deco.spec.class, side: deco.spec.side }));
  return out;
};

test('los rangos de documentHighlight se convierten y distinguen la escritura', () => {
  const { doc } = EditorState.create({ doc: source });
  const found = parseHighlights([{ range: range(2, 0, 5), kind: 3 }, { range: range(0, 4, 9), kind: 1 }, { range: range(1, 4, 9), kind: 2 }, { range: range(1, 3, 3) }, {}], doc);
  assert.deepEqual(found.map((h) => [doc.sliceString(h.from, h.to), h.kind]), [['total', 'read'], ['total', 'read'], ['total', 'write']]);
  assert.deepEqual(parseHighlights(null, doc), []);
  assert.deepEqual(parseHighlights([{ range: range(99, 0, 4) }], doc), []);
});

test('las apariciones se quitan al sacar el cursor de ellas', () => {
  const view = viewOf(source);
  view.dispatch({ effects: setOccurrences.of(parseHighlights([{ range: range(0, 4, 9), kind: 3 }], view.state.doc)) });
  view.dispatch({ selection: { anchor: 6 } });
  assert.equal(view.state.field(occurrenceField).size, 1);
  assert.match(decorations(view.state.field(occurrenceField))[0].class, /cm-occurrence-write/);
  view.dispatch({ selection: { anchor: 0 } });
  assert.equal(view.state.field(occurrenceField).size, 0);
});

test('inlayHint admite etiquetas en partes y coloca tipo detrás y parámetro delante del cursor', () => {
  const view = viewOf(source);
  const hints = parseInlayHints(
    [
      { position: at(1, 4), label: 'left:', kind: 2, paddingRight: true },
      { position: at(0, 9), label: [{ value: ': ' }, { value: 'i32' }], kind: 1 },
      { position: at(1, 0), label: '   ' },
      { position: at(50, 0), label: 'fuera' },
      { position: at(2, 5), label: 'x'.repeat(60) },
    ],
    view.state.doc,
  );
  assert.deepEqual(hints.map((h) => [h.pos, h.side]), [[9, 1], [19, -1], [hints[2].pos, 1]]);
  assert.equal(hints[0].label, ': i32');
  assert.equal(hints[2].label.length, 40);
  const before = view.state.doc.toString();
  view.dispatch({ selection: { anchor: 9 } });
  view.dispatch({ effects: setInlayHints.of(hints) });
  // Las pistas no tocan el texto ni el cursor.
  assert.equal(view.state.doc.toString(), before);
  assert.equal(view.state.selection.main.head, 9);
  assert.equal(view.state.field(inlayField).size, 3);
  view.dispatch({ effects: setInlayHints.of([]) });
  assert.equal(view.state.field(inlayField).size, 0);
});

test('Peek se abre bajo la línea y se cierra sin dejar rastro', () => {
  const view = viewOf(source);
  assert.equal(closePeek(view), false);
  openPeek(view, 3, { ...peekSlice('a\nb\nc', 2), title: 'x.rs:2' });
  assert.equal(view.state.field(peekField).pos, view.state.doc.line(1).to);
  view.dispatch({ changes: { from: 0, insert: '// hola\n' } });
  assert.equal(view.state.field(peekField).pos, view.state.doc.line(2).to);
  assert.equal(closePeek(view), true);
  assert.equal(view.state.field(peekField), null);
  assert.equal(closePeek(view), false);
});

test('el trozo de Peek rodea la definición sin salirse del archivo', () => {
  const text = Array.from({ length: 40 }, (_, i) => `l${i + 1}`).join('\r\n');
  const slice = peekSlice(text, 20);
  assert.equal(slice.first, 17);
  assert.equal(slice.lines.length, 16);
  assert.equal(slice.lines[slice.target - slice.first], 'l20');
  assert.equal(peekSlice(text, 1).first, 1);
  assert.equal(peekSlice(text, 999).target, 40);
});

test('editor.inlayHints.enabled se lee de settings.json', () => {
  assert.equal(parseSettings('{"editor.inlayHints.enabled": false}')['editor.inlayHints.enabled'], false);
  assert.equal(parseSettings('{"editor.inlayHints.enabled": "no"}')['editor.inlayHints.enabled'], undefined);
});
