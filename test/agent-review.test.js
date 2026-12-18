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

test('one deduplicated patch can cover the same finding across viewports', () => {
  const review = proposalReview({
    targets: [
      { findingId: 'f_desktop', nodeCount: 35 },
      { findingId: 'f_mobile', nodeCount: 35 },
    ],
    patches: [
      { findingId: 'f_desktop', coversFindingIds: ['f_desktop', 'f_mobile'], coversNodes: 33, confidence: 'high' },
      { findingId: 'f_desktop', coversFindingIds: ['f_desktop', 'f_mobile'], coversNodes: 2, confidence: 'high' },
    ],
  });
  assert.equal(review.required, false);
  assert.equal(review.uncovered, 0);
  assert.equal(review.partial, 0);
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
