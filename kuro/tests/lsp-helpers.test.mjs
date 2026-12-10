import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTextEditsToString, incrementalRangeFromStrings, validateWorkspaceEditDocs } from '../src/lsp-helpers.js';

test('validateWorkspaceEditDocs allows dirty synced buffers and blocks unsynced dirty buffers', () => {
  assert.deepEqual(
    validateWorkspaceEditDocs([{ name: 'main.rs', isDirty: true, synced: true }]),
    { ok: true },
  );
  const blocked = validateWorkspaceEditDocs([
    { name: 'main.rs', isDirty: true, synced: true },
    { name: 'lib.rs', isDirty: true, synced: false },
  ]);
  assert.equal(blocked.ok, false);
  assert.match(blocked.failureReason, /lib\.rs/);
});

test('incrementalRangeFromStrings computes minimal LSP range', () => {
  const changes = incrementalRangeFromStrings('hello world\nline 2', 'hello kuro\nline 2');
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].range, {
    start: { line: 0, character: 6 },
    end: { line: 0, character: 11 },
  });
  assert.equal(changes[0].text, 'kuro');
});

test('applyTextEditsToString applies multiple edits in reverse order cleanly', () => {
  const raw = 'let foo = 1;\nlet bar = foo + 2;';
  const out = applyTextEditsToString(raw, [
    { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 7 } }, newText: 'baz' },
    { range: { start: { line: 1, character: 10 }, end: { line: 1, character: 13 } }, newText: 'baz' },
  ]);
  assert.equal(out, 'let baz = 1;\nlet bar = baz + 2;');
});
