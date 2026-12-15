import test from 'node:test';
import assert from 'node:assert/strict';
import { fitLines } from '../src/agent-protocol.js';
import { alignRows } from '../src/diff-helpers.js';
import { normalizeSymbols } from '../src/lsp-helpers.js';
import { parseSettings } from '../src/settings-helpers.js';

const text = (rows) => rows.filter((row) => row.type !== 'gap').map((row) => row.text);
const lines = (value) => (value ? value.replace(/\n$/, '').split('\n') : []);

test('el diff alinea los dos lados y conserva ambos textos', () => {
  const rows = alignRows('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
  assert.equal(rows.left.length, rows.right.length);
  assert.deepEqual(rows.left.map((r) => r.type), ['same', 'del', 'same', 'same', 'gap']);
  assert.deepEqual(rows.right.map((r) => r.type), ['same', 'add', 'same', 'same', 'add']);
  assert.deepEqual(rows.changes, [1, 4]);
  assert.deepEqual(rows.right.map((r) => r.n), [1, 2, 3, 4, 5]);
});

test('el diff reconstruye cualquier par de textos', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const make = () => Array.from({ length: random(30) }, () => 'xyz'[random(3)]).join('\n');
  for (let i = 0; i < 300; i += 1) {
    const a = make();
    const b = make();
    const { left, right } = alignRows(a, b);
    assert.deepEqual(text(left), lines(a));
    assert.deepEqual(text(right), lines(b));
    left.forEach((row, at) => {
      if (row.type === 'same') assert.equal(row.text, right[at].text);
    });
  }
});

test('un archivo nuevo o borrado queda entero en un lado', () => {
  assert.deepEqual(alignRows('', 'a\nb').right.map((r) => r.type), ['add', 'add']);
  assert.deepEqual(alignRows('a\nb', '').left.map((r) => r.type), ['del', 'del']);
});

const range = (from, to) => ({ start: { line: from, character: 0 }, end: { line: to, character: 0 } });

test('los símbolos jerárquicos y los planos dan el mismo árbol', () => {
  const tree = normalizeSymbols([{ name: 'Foo', kind: 23, range: range(0, 9), selectionRange: range(0, 0), children: [{ name: 'bar', kind: 6, range: range(2, 4), selectionRange: range(2, 2) }] }]);
  const flat = normalizeSymbols([
    { name: 'bar', kind: 6, location: { range: range(2, 4) } },
    { name: 'Foo', kind: 23, location: { range: range(0, 9) } },
    { name: 'otro', kind: 12, location: { range: range(11, 12) } },
  ]);
  for (const result of [tree, flat]) {
    assert.equal(result[0].name, 'Foo');
    assert.equal(result[0].kind, 'struct');
    assert.equal(result[0].children[0].name, 'bar');
    assert.equal(result[0].children[0].line, 3);
  }
  assert.equal(flat[1].name, 'otro');
  assert.deepEqual(normalizeSymbols(null), []);
});

test('las menciones respetan el presupuesto', () => {
  const source = ['uno', 'dos', 'tres', 'cuatro'];
  assert.equal(fitLines(source, 100), source.join('\n'));
  assert.equal(fitLines(source, 9), 'uno\ndos\n[2 more lines omitted]');
  assert.equal(fitLines(source, 12, { tail: true }), '[2 more lines omitted]\ntres\ncuatro');
});

test('formatOnSave global y por lenguaje', () => {
  const parsed = parseSettings('{"editor.formatOnSave": true, "[python]": {"editor.formatOnSave": false}, "[x]": 3}', { project: true });
  assert.equal(parsed['editor.formatOnSave'], true);
  assert.deepEqual(parsed.formatOnSaveByLanguage, { python: false });
});
