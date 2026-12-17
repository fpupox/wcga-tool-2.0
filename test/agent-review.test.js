import test from 'node:test';
import assert from 'node:assert/strict';
import { proposalReview } from '../src/agent.js';

test('high-confidence, fully covered proposals do not require review', () => {
  const review = proposalReview({
    targets: [{ findingId: 'f1' }],
    patches: [{ findingId: 'f1', confidence: 'high' }],
  });
  assert.equal(review.required, false);
  assert.deepEqual(review.reasons, []);
});

test('medium or low confidence patches require review', () => {
  for (const confidence of ['medium', 'low', '']) {
    const review = proposalReview({
      targets: [{ findingId: 'f1' }],
      patches: [{ findingId: 'f1', confidence }],
    });
    assert.equal(review.required, true);
    assert.match(review.reasons.join(' '), /medium or low confidence/i);
  }
});

test('targets without source patches require review', () => {
  const review = proposalReview({
    targets: [{ findingId: 'f1' }, { findingId: 'f2' }],
    patches: [{ findingId: 'f1', confidence: 'high' }],
  });
  assert.equal(review.required, true);
  assert.match(review.reasons.join(' '), /no source patch/i);
});

test('fewer patches than affected instances require review', () => {
  const review = proposalReview({
    targets: [{ findingId: 'f1', nodeCount: 3 }],
    patches: [{ findingId: 'f1', confidence: 'high' }],
  });
  assert.equal(review.required, true);
  assert.match(review.reasons.join(' '), /fewer patches than affected instances/i);
});
