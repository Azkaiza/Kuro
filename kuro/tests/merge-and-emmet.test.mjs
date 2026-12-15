import test from 'node:test';
import assert from 'node:assert/strict';
import { CompletionContext, snippet } from '@codemirror/autocomplete';
import { ensureSyntaxTree, LanguageDescription } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { createCompletionSource, kuroLanguages, languageCompletions } from '../src/completions/index.js';
import { expandEmmet } from '../src/completions/emmet.js';
import { lineMarks } from '../src/diff-helpers.js';
import { conflictSide, parseConflicts, resolveConflict } from '../src/merge-helpers.js';
import { resolveChange } from '../src/merge-conflicts.js';

const two = ['a', '<<<<<<< HEAD', 'mine', '=======', 'theirs 1', 'theirs 2', '>>>>>>> rama', 'b', '<<<<<<< HEAD', '=======', 'nuevo', '>>>>>>> rama', 'c'];

test('se encuentran los conflictos, con y sin base, y se ignoran los incompletos', () => {
  assert.deepEqual(parseConflicts(two).map((c) => [c.start, c.middle, c.end]), [[1, 3, 6], [8, 9, 11]]);
  const diff3 = ['<<<<<<< HEAD', 'mine', '||||||| base', 'old', '=======', 'theirs', '>>>>>>> x'];
  const [conflict] = parseConflicts(diff3);
  assert.equal(conflict.base, 2);
  assert.deepEqual(resolveConflict(diff3, conflict, 'both'), ['mine', 'theirs']);
  assert.deepEqual(parseConflicts(['<<<<<<< HEAD', 'x', '=======', 'y']), []);
  assert.deepEqual(parseConflicts(['=======', 'título', '>>>>>>> cita']), []);
});

const state = (lines) => EditorState.create({ doc: lines.join('\n') });
const resolve = (lines, index, choice) => {
  const before = state(lines);
  return before.update({ changes: resolveChange(before, index, choice) }).state.doc.toString();
};

test('Accept Current, Incoming y Both', () => {
  assert.equal(resolve(two.slice(0, 8), 0, 'current'), 'a\nmine\nb');
  assert.equal(resolve(two.slice(0, 8), 0, 'incoming'), 'a\ntheirs 1\ntheirs 2\nb');
  assert.equal(resolve(two.slice(0, 8), 0, 'both'), 'a\nmine\ntheirs 1\ntheirs 2\nb');
  assert.equal(resolve(two, 1, 'current'), two.slice(0, 8).join('\n') + '\nc');
});

test('un conflicto al final del archivo no deja líneas de más', () => {
  const tail = ['a', '<<<<<<< HEAD', '=======', 'x', '>>>>>>> r'];
  assert.equal(resolve(tail, 0, 'current'), 'a');
  assert.equal(resolve(tail, 0, 'incoming'), 'a\nx');
  assert.equal(resolveChange(state(tail), 3, 'both'), null);
});

test('comparar enfrenta los dos lados del mismo conflicto', () => {
  const [first] = parseConflicts(two.slice(0, 8));
  assert.equal(conflictSide(two.slice(0, 8), first, 'current'), 'a\nmine\nb');
  assert.equal(conflictSide(two.slice(0, 8), first, 'incoming'), 'a\ntheirs 1\ntheirs 2\nb');
});

test('marcas del margen: añadidas, modificadas y eliminadas', () => {
  const marks = (a, b) => Object.fromEntries(lineMarks(a, b));
  assert.deepEqual(marks('a\nb\nc\n', 'a\nb\nc\n'), {});
  assert.deepEqual(marks('a\nc\n', 'a\nb\nc\n'), { 2: 'added' });
  assert.deepEqual(marks('a\nb\nc\n', 'a\nB\nc\n'), { 2: 'modified' });
  assert.deepEqual(marks('a\nb\nc\n', 'a\nc\n'), { 2: 'deleted' });
  assert.deepEqual(marks('a\nb\n', 'a\n'), { 1: 'deleted' });
  assert.deepEqual(marks('', 'x\ny'), { 1: 'added', 2: 'added' });
});

async function emmetAt(name, marked) {
  const pos = marked.indexOf('|');
  const doc = marked.slice(0, pos) + marked.slice(pos + 1);
  const description = LanguageDescription.matchFilename(kuroLanguages, name);
  const language = description ? await description.load() : [];
  const st = EditorState.create({ doc, extensions: [language, languageCompletions] });
  ensureSyntaxTree(st, doc.length, 5000);
  const result = await createCompletionSource({})(new CompletionContext(st, pos, true));
  return { st, pos, from: result?.from, list: (result?.options ?? []).filter((o) => o.detail === 'Emmet') };
}

/** Aplica la sugerencia como lo haría el editor. */
function accept({ st, pos, from, list }, label) {
  const found = list.find((o) => (o.displayLabel ?? o.label) === label);
  assert.ok(found, `falta ${label} en ${list.map((o) => o.label)}`);
  let next = st;
  found.apply({ state: st, dispatch: (tr) => (next = tr.state ?? next) }, found, from, pos);
  return next.doc.toString();
}

test('Emmet expande en HTML', async () => {
  const out = accept(await emmetAt('a.html', '<body>\n  ul>li*2|\n</body>'), 'ul>li*2');
  assert.match(out, /<ul>\s*<li><\/li>\s*<li><\/li>\s*<\/ul>/);
  assert.match(accept(await emmetAt('a.html', '<body>\n  .card|\n</body>'), '.card'), /<div class="card"><\/div>/);
  assert.match(accept(await emmetAt('a.html', '!|'), '!'), /<!DOCTYPE html>[\s\S]*<\/html>/);
});

test('Emmet expande en CSS y en <style>', async () => {
  assert.equal(accept(await emmetAt('a.css', 'a {\n  m10|\n}'), 'm10'), 'a {\n  margin: 10px;\n}');
  assert.match(accept(await emmetAt('a.html', '<style>\n  a {\n    jcc|\n  }\n</style>'), 'jcc'), /justify-content: center;/);
  assert.equal((await emmetAt('a.css', 'div|')).list.length, 0);
  assert.equal((await emmetAt('a.css', 'a {\n  color: re|\n}')).list.length, 0);
});

test('Emmet expande el marcado JSX con className', async () => {
  const out = accept(await emmetAt('a.jsx', 'const a = (\n  <main>\n    div.box|\n  </main>\n);'), 'div.box');
  assert.match(out, /<div className="box"><\/div>/);
});

test('Emmet no actúa fuera de marcado y estilos', async () => {
  const blocked = [
    ['a.html', '<script>\n  div|\n</script>'],
    ['a.html', '<script>\n  ul>li|\n</script>'],
    ['a.html', '<!-- div| -->'],
    ['a.html', '<p title="div|">x</p>'],
    ['a.html', '<p>e.g|</p>'],
    ['a.rs', 'fn main() {\n    div|\n}'],
    ['a.py', 'div|'],
    ['a.js', 'const a = div|'],
    ['a.jsx', 'const a = <p>{ div| }</p>;'],
    ['a.txt', 'ul>li|'],
  ];
  for (const [name, marked] of blocked) assert.equal((await emmetAt(name, marked)).list.length, 0, `${name}: ${marked}`);
});

test('las llaves del texto llegan intactas y lo que no se entiende se descarta', () => {
  const { template } = expandEmmet('p{a {b} c}');
  let inserted = '';
  const state = EditorState.create({ doc: '' });
  snippet(template)({ state, dispatch: (tr) => (inserted = tr.state.doc.toString()) }, null, 0, 0);
  assert.equal(inserted, '<p>a {b} c</p>');
  assert.equal(expandEmmet('(((', 'html'), null);
});
