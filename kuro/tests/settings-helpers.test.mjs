import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSettings } from '../src/settings-helpers.js';

test('parseSettings bloquea server.path y claves ejecutables en proyecto pero permite check.command', () => {
  const input = JSON.stringify({
    fontSize: 15,
    'rust-analyzer': {
      server: { path: './evil.exe', extraEnv: { A: '1' } },
      check: { command: 'clippy', extraArgs: ['--all-targets'] },
      cargo: { features: 'all' },
    },
  });
  const parsed = parseSettings(input, { project: true });
  assert.equal(parsed.fontSize, 15);
  assert.equal(parsed['rust-analyzer'].server.path, undefined);
  assert.equal(parsed['rust-analyzer'].server.extraEnv, undefined);
  assert.equal(parsed['rust-analyzer'].check.command, 'clippy');
  assert.deepEqual(parsed['rust-analyzer'].check.extraArgs, ['--all-targets']);
  assert.equal(parsed['rust-analyzer'].cargo.features, 'all');
});
