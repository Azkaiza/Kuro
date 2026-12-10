import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBody, compactHistory } from '../src/agent-protocol.js';

const turn = (n) => [
  { role: 'user', text: `question ${n} ${'x'.repeat(900)}` },
  { role: 'assistant', text: `answer ${n}`, calls: [{ id: `c${n}`, name: 'read_file', args: {} }] },
  { role: 'tool', id: `c${n}`, name: 'read_file', result: 'data' },
  { role: 'assistant', text: `done ${n}`, calls: [] },
];

test('compactHistory cuts at a user message and keeps the newest summarized text', () => {
  const history = Array.from({ length: 30 }, (_, i) => turn(i + 1)).flat();
  const { history: next, removed } = compactHistory(history, 1000);
  assert.equal(next[0].role, 'note');
  assert.equal(next[1].role, 'user');
  assert.equal(removed, 112);
  assert.match(next[0].text, /done 28/);
  assert.doesNotMatch(next[0].text, /question 1 /);
});

test('compactHistory leaves short conversations alone', () => {
  assert.equal(compactHistory(turn(1), 1000), null);
});

test('buildBody sends compaction notes inside the system prompt', () => {
  const history = [{ role: 'note', text: 'NOTE' }, { role: 'user', text: 'hi' }];
  const openai = buildBody('openai', { model: 'm', system: 'S', history, tools: [] });
  assert.equal(openai.messages[0].content, 'S\nNOTE');
  assert.equal(openai.messages.length, 2);
  const anthropic = buildBody('anthropic', { model: 'claude-3-haiku-20240307', system: 'S', history, tools: [] });
  assert.equal(anthropic.system, 'S\nNOTE');
  assert.equal(anthropic.max_tokens, 8192);
  assert.equal(anthropic.messages.length, 1);
});
