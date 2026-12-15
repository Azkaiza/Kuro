import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_EXTERNAL_TOOLS, formatOutcome, formatterChain, languageKey, lintTool, mapCursor, mergeExternalTools, mergeSources,
  minimalChange, normalizeExternalTools, shiftDiagnostics, toDiagnostics,
} from '../src/linters-helpers.js';
import { parseSettings } from '../src/settings-helpers.js';

const apply = (text, change) => (change ? text.slice(0, change.from) + change.insert + text.slice(change.to) : text);
const at = (line, from, to, message) => ({ range: { start: { line, character: from }, end: { line, character: to } }, message });

test('publicar en una fuente no borra los avisos de las otras', () => {
  const lsp = new Map([['a.ts', { path: 'A.ts', items: [at(0, 0, 1, 'tipo')] }]]);
  const eslint = new Map([['a.ts', { path: 'A.ts', items: [at(1, 0, 1, 'var')] }]]);
  const ruff = new Map([['b.py', { path: 'b.py', items: [at(0, 0, 1, 'import')] }]]);
  const sources = [['lsp', lsp], ['eslint', eslint], ['ruff', ruff]];
  const origins = () => mergeSources(sources).get('a.ts').items.map((item) => `${item.origin}:${item.message}`);
  assert.deepEqual(origins(), ['lsp:tipo', 'eslint:var']);

  eslint.set('a.ts', { path: 'A.ts', items: [at(2, 0, 1, 'semi')] });
  assert.deepEqual(origins(), ['lsp:tipo', 'eslint:semi']);
  lsp.delete('a.ts');
  assert.deepEqual(origins(), ['eslint:semi']);
  assert.equal(mergeSources(sources).get('b.py').items[0].origin, 'ruff');
  assert.equal(eslint.get('a.ts').items[0].origin, undefined, 'no modifica los originales');
});

test('prioridad de formateador: prettier o ruff, con el servidor como último recurso', () => {
  for (const file of ['a.js', 'a.tsx', 'a.html', 'a.scss', 'a.json']) assert.deepEqual(formatterChain(file), ['prettier', 'lsp'], file);
  assert.deepEqual(formatterChain('a.py'), ['ruff', 'lsp']);
  assert.deepEqual(formatterChain('a.rs'), ['lsp']);
  const tools = mergeExternalTools(normalizeExternalTools({ formatters: { javascript: 'lsp', typescript: ['lsp', 'prettier'], python: ['prettier', 'nada'] } }));
  assert.deepEqual(formatterChain('a.js', tools), ['lsp']);
  assert.deepEqual(formatterChain('a.ts', tools), ['lsp', 'prettier']);
  assert.deepEqual(formatterChain('a.py', tools), ['lsp'], 'prettier no formatea Python');
  assert.deepEqual(formatterChain('a.js', { ...DEFAULT_EXTERNAL_TOOLS, prettier: false }), ['lsp']);
});

test('cada herramienta se puede apagar y el proyecto solo cambia lo que indica', () => {
  assert.equal(lintTool('a.tsx'), 'eslint');
  assert.equal(lintTool('a.py'), 'ruff');
  assert.equal(lintTool('a.css'), null);
  assert.equal(languageKey('a.mts'), 'typescript');
  const merged = mergeExternalTools(normalizeExternalTools({ ruff: false, formatters: { css: 'lsp' } }), normalizeExternalTools({ eslint: false, prettier: 'no' }));
  assert.deepEqual(merged, { eslint: false, prettier: true, ruff: false, lintOnType: false, formatters: { css: ['lsp'] } });
  assert.equal(lintTool('a.js', merged), null);
  assert.equal(DEFAULT_EXTERNAL_TOOLS.lintOnType, false, 'al escribir está apagado por defecto');
  assert.deepEqual(parseSettings('{"editor.externalTools":{"ruff":false,"raro":1}}')['editor.externalTools'], { ruff: false });
});

test('las columnas pasan a base 0 y Ruff cuenta caracteres, no unidades UTF-16', () => {
  const found = [{ line: 2, column: 3, endLine: 2, endColumn: 4, severity: 1, code: 'X1', message: 'mal' }];
  const [ruff] = toDiagnostics(found, 'ruff', 'ok\n😀 a');
  assert.deepEqual(ruff.range, { start: { line: 1, character: 3 }, end: { line: 1, character: 4 } });
  const [eslint] = toDiagnostics(found, 'eslint', 'ok\n😀 a');
  assert.equal(eslint.range.start.character, 2);
  assert.equal(eslint.message, 'mal (X1)');
});

test('los avisos siguen a su línea mientras no se vuelve a lintar', () => {
  const items = [at(0, 0, 3, 'arriba'), at(2, 4, 7, 'abajo')];
  const moved = shiftDiagnostics(items, 'aaa\nbbb\nccc ddd', 'aaa\nnueva\nbbb\nccc ddd');
  assert.deepEqual(moved.map((item) => item.range.start), [{ line: 0, character: 0 }, { line: 3, character: 4 }]);
  assert.deepEqual(shiftDiagnostics(items, 'aaa\nbbb\nccc ddd', 'aaa\nbbb\nccc XXX').map((item) => item.message), ['arriba']);
});

test('el formato solo toca el tramo que cambia', () => {
  for (const [before, after] of [['const a=1\n', 'const a = 1;\n'], ['aaaa', 'aa'], ['aa', 'aaaa'], ['', 'x'], ['x', '']]) {
    assert.equal(apply(before, minimalChange(before, after)), after);
  }
  assert.deepEqual(minimalChange('uno\ndos\ntres\n', 'uno\nDOS\ntres\n'), { from: 4, to: 7, insert: 'DOS' });
});

test('el cursor sigue en la misma palabra después de formatear', () => {
  const before = 'const a=1\nfunction  f( x ){return x}\nconst z=2\n';
  const after = 'const a = 1;\nfunction f(x) {\n  return x;\n}\nconst z = 2;\n';
  const stays = (needle) => {
    const position = before.indexOf(needle) + 2;
    assert.equal(after.slice(mapCursor(before, after, position) - 2).slice(0, 4), needle.slice(0, 4), needle);
  };
  stays('return');
  stays('function');
  assert.equal(mapCursor(before, after, 0), 0);
  assert.equal(mapCursor(before, after, before.length), after.length);
});

test('sin herramienta disponible el turno pasa al siguiente; un fallo no borra nada', () => {
  const missing = formatOutcome({ status: 'not-found', tool: 'ruff', install: ['pipx install ruff', 'winget install astral-sh.ruff'] }, 'x');
  assert.equal(missing.handled, false);
  assert.match(missing.hint, /pipx install ruff or winget install/);
  assert.equal(formatOutcome({ status: 'untrusted', tool: 'ruff' }, 'x').handled, false);
  const failed = formatOutcome({ status: 'error', tool: 'prettier', message: 'SyntaxError' }, 'x');
  assert.equal(failed.handled, true);
  assert.equal(failed.change, null);
  assert.equal(formatOutcome({ status: 'ok', text: '' }, 'contenido').change, null);
});
