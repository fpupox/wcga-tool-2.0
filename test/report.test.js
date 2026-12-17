import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportCsv, buildReportHtml } from '../src/report.js';

function baseDetail() {
  const summary = {
    standardLabel: 'WCAG 2.2 AA',
    technicalLabel: 'WCAG 2.2 AA',
    profileLabel: 'WCAG 2.2 AA',
    legalReference: 'W3C Web Content Accessibility Guidelines 2.2',
    scope: 'Web content and web applications',
    disclaimer: 'Automated results do not establish conformance.',
    coverage: { criteriaCovered: [], criteriaTotal: 55, rulesRun: 0 },
    pageCount: 1,
    pageViewCount: 1,
    findingsTotal: 0,
    interactionStates: 0,
    networkIssueCount: 0,
    engines: [],
    severity: { critical: 0, serious: 0, moderate: 0, minor: 0, review: 0 },
    durationMs: 1200,
  };
  return {
    audit: {
      id: 'aud_test',
      projectName: 'Test project',
      source: 'https://example.com',
      source_type: 'url',
      created_at: Date.now(),
      profile: 'wcag22aa',
      standard: 'wcag22aa',
      summary,
      options: {},
    },
    findings: [],
    pages: [],
    manual: { criteria: [], progress: { reviewed: 0, total: 55, percent: 0 } },
    stats: {
      pages: 1, pageViews: 1, findings: 0, rules: 0, nodes: 0,
      confirmed: 0, critical: 0, serious: 0, moderate: 0, minor: 0,
      review: 0, bestPractice: 0,
    },
    proposals: [],
  };
}

test('report exposes manual and automated status separately and flags a conflict', () => {
  const detail = baseDetail();
  detail.manual.criteria = [{
    id: '1.1.1',
    name: 'Non-text Content',
    level: 'A',
    status: 'pass',
    autoStatus: 'fail',
    note: 'Reviewed by auditor',
  }];
  const html = buildReportHtml(detail);
  assert.match(html, /Manual status/);
  assert.match(html, /Automated status/);
  assert.match(html, /Automated fail remains/);
  assert.match(html, /<td>Automated fail<\/td>/);
  assert.match(html, /Reviewed by auditor/);
});

test('CSV export includes the axe help URL', () => {
  const detail = baseDetail();
  detail.findings = [{
    id: 'f_1',
    severity: 'critical',
    layer: 'axe',
    rule_id: 'image-alt',
    title: 'Images must have alternative text',
    wcag: ['1.1.1'],
    page: null,
    nodes: [{ selector: 'img', html: '<img>', failure_summary: 'Missing alt' }],
    recipe: { summary: 'Add alt text', steps: ['Write useful alt text'] },
    help_url: 'https://example.test/help/image-alt',
  }];
  const csv = buildReportCsv(detail);
  assert.match(csv, /help_url/);
  assert.match(csv, /https:\/\/example\.test\/help\/image-alt/);
});
