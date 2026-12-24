import assert from 'node:assert/strict';
import test from 'node:test';
import { ordered } from '../src/directoryOrder.ts';

test('desktop order ignores removed members, appends newcomers in order and leaves the source intact', () => {
  const rows = ['A', 'B', 'C', 'D'].map(id => ({ id }));
  assert.deepEqual(ordered(rows, ['C', 'removed', 'A']).map(m => m.id), ['C', 'A', 'B', 'D']);
  assert.deepEqual(ordered(rows).map(m => m.id), ['A', 'B', 'C', 'D']);
});

test('a new Lead outranks the saved order, even when the old Lead was never in it', () => {
  const rows = ['A', 'B', 'C', 'D'].map(id => ({ id }));
  const ids = ['D', 'C', 'B'];
  assert.deepEqual(ordered(rows, ids, 'A').map(m => m.id), ['A', 'D', 'C', 'B']);
  assert.deepEqual(ordered(rows, ids, 'B').map(m => m.id), ['B', 'D', 'C', 'A']);
});
