import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidChord, normalizeChord } from '../src/keybind-helpers.js';

test('normalizeChord preserves minus key in Ctrl-- and does not collide with Ctrl', () => {
  assert.equal(normalizeChord('Ctrl--'), 'ctrl--');
  assert.notEqual(normalizeChord('Ctrl--'), normalizeChord('Ctrl'));
});

test('normalizeChord treats modifier permutations and two-stroke chords identically', () => {
  assert.equal(normalizeChord('Ctrl-Shift-P'), normalizeChord('Shift-Ctrl-P'));
  assert.equal(normalizeChord('Ctrl-K Ctrl-S'), normalizeChord('ctrl-k ctrl-s'));
  assert.equal(isValidChord('Ctrl--'), true);
  assert.equal(isValidChord(''), false);
});
