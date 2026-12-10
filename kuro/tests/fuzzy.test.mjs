import assert from 'node:assert/strict';
import test from 'node:test';
import { fuzzy } from '../src/fuzzy.js';

test('fuzzy prefers exact text, word starts and consecutive letters', () => {
  assert.ok(fuzzy('src/foo.test', 'foot') !== null);
  assert.equal(fuzzy('src/foobar-x', 'foot'), null);
  assert.ok(fuzzy('src/foo.test', 'foot') < fuzzy('src/fxoxoxt', 'foot'));
  assert.ok(fuzzy('go to file', 'gtf') < fuzzy('giant stuff', 'gtf'));
  assert.ok(fuzzy('main.js', 'main') < fuzzy('domain.js', 'main'));
});
