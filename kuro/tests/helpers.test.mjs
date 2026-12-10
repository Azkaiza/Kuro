import assert from 'node:assert/strict';
import test from 'node:test';
import { hygieneChanges, parseEditorConfig, resolveEditorConfig } from '../src/editorconfig.js';
import { splitHunks } from '../src/git-helpers.js';
import { decodeSemanticTokens, planWorkspaceEdit } from '../src/lsp-helpers.js';
import { parseMarkdown } from '../src/markdown.js';
import { parseSettings } from '../src/settings-helpers.js';

test('editorconfig: the closest file wins and braces match', () => {
  const outer = parseEditorConfig('root = true\n[*]\nindent_size = 4\ninsert_final_newline = true\n');
  const inner = parseEditorConfig('[*.{js,ts}]\nindent_size = 2\nindent_style = space\n');
  const style = resolveEditorConfig([{ relative: 'a.ts', config: inner }, { relative: 'src/a.ts', config: outer }]);
  assert.deepEqual(style, { indentSize: 2, indentStyle: 'space', finalNewline: true });
  assert.equal(resolveEditorConfig([{ relative: 'a.rs', config: inner }]).indentSize, undefined);
});

test('hygiene trims trailing spaces except on skipped lines and adds the final newline', () => {
  const text = 'a  \nb \nc';
  const changes = hygieneChanges(text, { trim: true, finalNewline: true, skip: new Set([2]) });
  assert.deepEqual(changes, [{ from: 1, to: 3, insert: '' }, { from: text.length, to: text.length, insert: '\n' }]);
});

test('project settings cannot choose executables for language servers', () => {
  const ok = parseSettings('{"rust-analyzer":{"check":{"command":"clippy"}}}', { project: true });
  assert.equal(ok['rust-analyzer'].check.command, 'clippy');
  for (const bad of [
    '{"rust-analyzer":{"server":{"path":"./evil.exe"}}}',
    '{"rust-analyzer":{"check":{"overrideCommand":["evil"]}}}',
    '{"rust-analyzer":{"cargo.extraEnv":{"RUSTC":"evil"}}}',
    '{"rust-analyzer":{"procMacro":{"server":"evil"}}}',
    '{"pyright":{"pythonPath":"evil"}}',
  ]) {
    assert.doesNotMatch(JSON.stringify(parseSettings(bad, { project: true })), /evil/, bad);
  }
});

test('markdown keeps HTML as text and only links http addresses', () => {
  const [code, paragraph] = parseMarkdown('```rust\nfn a() {}\n```\n<img src=x> [ok](https://a.b) [no](javascript:alert(1)');
  assert.deepEqual(code, { type: 'code', lang: 'rust', text: 'fn a() {}' });
  assert.deepEqual(paragraph.spans.filter((s) => s.type === 'link').map((s) => s.href), ['https://a.b']);
  assert.ok(paragraph.spans.some((s) => s.type === 'text' && s.text.includes('<img src=x>')));
});

test('splitHunks keeps the file header on every block', () => {
  const diff = 'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+d\n';
  const hunks = splitHunks(diff);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[1].patch, 'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -9 +9 @@\n-c\n+d\n');
});

test('workspace edits report file operations and semantic tokens decode deltas', () => {
  assert.deepEqual(planWorkspaceEdit({ documentChanges: [{ kind: 'rename' }] }).unsupported, ['rename']);
  assert.deepEqual(decodeSemanticTokens([1, 2, 3, 0, 0, 0, 4, 1, 1, 0], ['function', 'type']), [
    { line: 1, character: 2, length: 3, type: 'function' },
    { line: 1, character: 6, length: 1, type: 'type' },
  ]);
});
