import test from 'node:test';
import assert from 'node:assert/strict';
import { uniqueCrossEngineFindings } from '../src/cross-engine.js';

test('drops a cross-engine review finding whose generated ID already exists', () => {
  const existing = [
    { id: 'f_page_css-orientation-lock_review', ruleId: 'css-orientation-lock', severity: 'review' },
  ];
  const candidates = [
    { id: 'f_page_css-orientation-lock_review', ruleId: 'css-orientation-lock', severity: 'review' },
    { id: 'f_page_new-rule_axe', ruleId: 'new-rule', severity: 'serious' },
  ];
  const unique = uniqueCrossEngineFindings(candidates, existing);
  assert.equal(unique.length, 1);
  assert.equal(unique[0].ruleId, 'new-rule');
});

test('drops a candidate rule already found by Chromium even with a different ID', () => {
  const existing = [{ id: 'chromium-image-alt', ruleId: 'image-alt', severity: 'critical' }];
  const candidates = [{ id: 'firefox-image-alt', ruleId: 'image-alt', severity: 'critical' }];
  assert.deepEqual(uniqueCrossEngineFindings(candidates, existing), []);
});

test('keeps a genuinely new cross-engine rule', () => {
  const existing = [{ id: 'f_page_image-alt_axe', ruleId: 'image-alt', severity: 'critical' }];
  const candidates = [{ id: 'f_page_label_axe', ruleId: 'label', severity: 'serious' }];
  const unique = uniqueCrossEngineFindings(candidates, existing);
  assert.equal(unique.length, 1);
  assert.equal(unique[0].id, 'f_page_label_axe');
});
