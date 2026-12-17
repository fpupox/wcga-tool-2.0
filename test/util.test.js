import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveInside } from '../src/util.js';

test('resolveInside keeps paths inside the parent', () => {
  const root = path.resolve('test-root');
  assert.equal(resolveInside(root, 'a', 'b.html'), path.resolve(root, 'a', 'b.html'));
});

test('resolveInside rejects traversal', () => {
  const root = path.resolve('test-root');
  assert.throws(() => resolveInside(root, '..', 'outside.html'), /escapes the allowed directory/);
});
