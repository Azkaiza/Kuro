import test from 'node:test';
import assert from 'node:assert/strict';
import { isSensitive, resolvePath, lineDiff, buildBody } from '../src/agent-protocol.js';

test('isSensitive blocks .env, keys and .git/config', () => {
  assert.equal(isSensitive('.env'), true);
  assert.equal(isSensitive('config/.env.local'), true);
  assert.equal(isSensitive('certs/server.pem'), true);
  assert.equal(isSensitive('.git/config'), true);
  assert.equal(isSensitive('src/main.js'), false);
});

test('resolvePath resolves relative and rejects absolute or traversal', () => {
  const roots = [{ name: 'proj', path: 'C:\\proj' }];
  assert.equal(resolvePath(roots, 'src/app.js'), 'C:\\proj\\src\\app.js');
  assert.equal(resolvePath(roots, './src/app.js'), 'C:\\proj\\src\\app.js');
  assert.throws(() => resolvePath(roots, '../secret.txt'));
  assert.throws(() => resolvePath(roots, 'C:\\other\\file.txt'));
});

test('lineDiff counts added and removed lines', () => {
  const diff = lineDiff('a\nb\nc', 'a\nx\nc\nd');
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
});

test('buildBody formats OpenAI-compatible payload with tools and temperature', () => {
  const body = buildBody('openai', {
    model: 'gpt-4o-mini',
    system: 'sys',
    history: [{ role: 'user', text: 'hi' }],
    tools: [],
    temperature: 0.3,
    reasoningEffort: 'off',
  });
  assert.equal(body.model, 'gpt-4o-mini');
  assert.equal(body.stream, true);
  assert.equal(body.temperature, 0.3);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].content, 'hi');
});

test('buildBody derives anthropic max_tokens from contextWindow or maxTokens safely', () => {
  const small = buildBody('anthropic', {
    model: 'claude-3-5-sonnet-latest',
    system: 'sys',
    history: [{ role: 'user', text: 'hi' }],
    tools: [],
    contextWindow: 8192,
  });
  assert.equal(small.max_tokens, 2048);

  const explicit = buildBody('anthropic', {
    model: 'claude-sonnet-4',
    system: 'sys',
    history: [{ role: 'user', text: 'hi' }],
    tools: [],
    maxTokens: 3000,
    contextWindow: 65536,
  });
  assert.equal(explicit.max_tokens, 3000);
});
