import {
  getAudit, getAuditOutcome, getFindingSolutionHistory, getFindingSolutions, getFindings, getManualChecks, getPages,
  getProposals,
} from './db.js';
import { getAgentConfig } from './agent.js';
import { getRecipe } from './recipes.js';
import { getProfile, getProfileRequirements } from './profiles.js';
import { buildManualReview } from './wcag.js';

const SEVERITY_ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3, review: 4 };

export function buildAuditDetail(auditId) {
  const audit = getAudit(auditId);
  if (!audit) return null;
  const pages = getPages(auditId);
  const rawFindings = getFindings(auditId);
  const proposals = getProposals(auditId);
  const savedChecks = getManualChecks(auditId);
  const solutions = getFindingSolutions(auditId);
  const solutionHistory = getFindingSolutionHistory(auditId);
  const solutionHistoryByFinding = new Map();
  for (const row of solutionHistory) {
    if (!solutionHistoryByFinding.has(row.finding_id)) solutionHistoryByFinding.set(row.finding_id, []);
    solutionHistoryByFinding.get(row.finding_id).push({
      id: row.id,
      action: row.action || 'saved',
      status: row.status || 'solved',
      solution: row.solution || '',
      createdAt: row.created_at,
    });
  }
  const outcome = getAuditOutcome(auditId);
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const summary = audit.summary || {};
  const profile = getProfile(audit.profile, audit.standard);

  const fixRank = { applied: 1, verifying: 2, 'needs-review': 3, verified: 4 };
  const fixByFinding = new Map();
  for (const proposal of proposals) {
    const rank = fixRank[proposal.status] || 0;
    if (!rank) continue;
    for (const patch of proposal.patches || []) {
      const findingIds = [...new Set([patch.findingId, ...(patch.coversFindingIds || [])].filter(Boolean))];
      for (const findingId of findingIds) {
        const current = fixByFinding.get(findingId);
        if (!current || rank > current.rank) {
          fixByFinding.set(findingId, { rank, status: proposal.status, proposalId: proposal.id });
        }
      }
    }
  }

  const findings = rawFindings.map((finding) => {
    const page = pageById.get(finding.page_id) || null;
    const recipe = getRecipe(finding.rule_id, finding);
    const fix = fixByFinding.get(finding.id) || null;
    const solution = solutions.get(finding.id) || null;
    const manuallySolved = solution?.status === 'solved';
    const verified = fix?.status === 'verified';
    return {
      ...finding,
      manualSolution: solution ? {
        solution: solution.solution || '',
        status: solution.status,
        updatedAt: solution.updated_at,
      } : null,
      solutionHistory: solutionHistoryByFinding.get(finding.id) || [],
      solved: verified || manuallySolved,
      workflowStatus: verified ? 'fixed-verified' : manuallySolved ? 'manual-solved' : (fix?.status || 'open'),
      fixStatus: fix?.status || null,
      fixProposalId: fix?.proposalId || null,
      helpUrl: finding.help_url || recipe.learnMore || '',
      page: page ? {
        id: page.id, url: page.url, route: page.route, title: page.title,
        viewport: page.viewport, screenshot: page.screenshot, meta: page.meta,
      } : null,
      recipe,
      evidence: (finding.nodes || []).map((node) => ({
        ...node,
        cropUrl: node.crop ? `/evidence/${node.crop}` : null,
      })),
    };
  }).sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || b.nodes.length - a.nodes.length);

  const ruleCount = new Set(findings.map((f) => f.rule_id)).size;
  const manual = buildManualReview({
    standard: audit.standard,
    findings,
    pages,
    savedChecks,
    ruleCoverage: summary.coverage?.criteriaCovered || [],
    extraCriteria: getProfileRequirements(profile.id),
  });

  return {
    audit,
    profile,
    pagePlan: audit.options?.pagePlan || [],
    pages: pages.map((p) => ({
      ...p,
      screenshotUrl: p.screenshot ? `/evidence/${p.screenshot}` : null,
      annotatedUrl: p.annotated_screenshot ? `/evidence/${p.annotated_screenshot}` : null,
    })),
    findings,
    proposals,
    workflow: {
      total: findings.length,
      solved: findings.filter((finding) => finding.solved).length,
      remaining: findings.filter((finding) => !finding.solved).length,
      allResolved: findings.every((finding) => finding.solved),
      completed: Boolean(outcome?.solved_at),
      outcome: outcome ? {
        solvedAt: outcome.solved_at,
        updatedAt: outcome.updated_at,
        note: outcome.note || '',
      } : null,
    },
    manual,
    stats: {
      pages: summary.pageCount ?? new Set(pages.map((p) => p.url)).size,
      pageViews: pages.length,
      findings: findings.length,
      rules: ruleCount,
      confirmed: findings.filter((f) => f.severity !== 'review').length,
      review: findings.filter((f) => f.severity === 'review').length,
      bestPractice: findings.filter((f) => f.layer === 'best-practice').length,
      critical: findings.filter((f) => f.severity === 'critical').length,
      serious: findings.filter((f) => f.severity === 'serious').length,
      moderate: findings.filter((f) => f.severity === 'moderate').length,
      minor: findings.filter((f) => f.severity === 'minor').length,
      nodes: findings.reduce((sum, f) => sum + (f.nodes?.length || 0), 0),
    },
    agent: getAgentConfig(),
    savedChecks,
  };
}

export function findingById(detail, findingId) {
  return detail.findings.find((f) => f.id === findingId) || null;
}
