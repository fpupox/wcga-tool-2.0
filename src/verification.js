import { db, getAudit, getFindings, getPages, getProposal, updateProposal } from './db.js';

function routeOf(url) {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch { return String(url); }
}

function pageViewKey(page) {
  return `${routeOf(page?.url)}|${page?.viewport || ''}`;
}

function findingViewKey(finding, pagesById) {
  const page = pagesById.get(finding.page_id);
  return `${finding.rule_id}|${finding.layer || ''}|${finding.severity || ''}|${routeOf(page?.url)}|${page?.viewport || ''}`;
}

/**
 * After a verification audit finishes, compare the targeted findings on the
 * same page routes and viewports, and check that the verification scan actually
 * covered them. A patch is verified only when the patched source was rescanned,
 * every target page view was observed, all targeted issues are gone, and no new
 * critical/serious rule appears on any page view.
 */
export function evaluateVerification(proposalId) {
  const proposal = getProposal(proposalId);
  if (!proposal || !proposal.verification_audit_id) return null;
  const verificationAudit = getAudit(proposal.verification_audit_id);
  if (!verificationAudit) return null;
  if (verificationAudit.status !== 'complete') {
    return { proposal, pending: true };
  }

  const originalAudit = getAudit(proposal.audit_id);
  const originalPages = getPages(proposal.audit_id);
  const originalFindings = getFindings(proposal.audit_id);
  const afterPages = getPages(verificationAudit.id);
  const afterFindings = getFindings(verificationAudit.id);
  const beforePageById = new Map(originalPages.map((page) => [page.id, page]));
  const afterPageById = new Map(afterPages.map((page) => [page.id, page]));
  const originalById = new Map(originalFindings.map((finding) => [finding.id, finding]));

  const allTargets = Array.isArray(proposal.targets) ? proposal.targets : [];
  // A proposal may include guidance-only targets alongside source patches
  // (for example review-layer contrast hints that need a human decision).
  // Verification proves the applied source edits, so only patched findings
  // are required to disappear; guidance stays visible in the follow-up audit.
  const patchedFindingIds = new Set();
  for (const patch of proposal.patches || []) {
    if (patch.findingId) patchedFindingIds.add(patch.findingId);
    for (const findingId of patch.coversFindingIds || []) patchedFindingIds.add(findingId);
  }
  const targets = patchedFindingIds.size
    ? allTargets.filter((target) => !target.findingId || patchedFindingIds.has(target.findingId))
    : allTargets;
  const resolved = [];
  const remaining = [];
  const missingPageViews = [];
  const targetPageViews = new Set();

  for (const target of targets) {
    const beforeFinding = originalById.get(target.findingId);
    const beforePage = beforeFinding ? beforePageById.get(beforeFinding.page_id) : null;
    const expectedRoute = routeOf(beforePage?.url || target.pageUrl);
    const expectedViewport = beforePage?.viewport || null;
    if (beforePage) targetPageViews.add(pageViewKey(beforePage));

    const afterPage = afterPages.find((page) => (
      routeOf(page.url) === expectedRoute
      && (!expectedViewport || page.viewport === expectedViewport)
    ));

    if (!afterPage) {
      missingPageViews.push({
        route: expectedRoute,
        viewport: expectedViewport,
        target: target.title || target.ruleId,
      });
      remaining.push({ ...target, remainingNodes: null, reason: 'page view was not scanned' });
      continue;
    }

    const ruleId = beforeFinding?.rule_id || target.ruleId;
    // The same rule can appear in both the confirmed axe layer (serious) and
    // the heuristic review layer (review). Match the exact finding family so
    // resolving the confirmed contrast failure is not mistaken for leaving a
    // separate review-layer contrast hint behind.
    const afterFinding = afterFindings.find((finding) => (
      finding.rule_id === ruleId
      && finding.page_id === afterPage.id
      && (!beforeFinding || (
        (finding.layer || '') === (beforeFinding.layer || '')
        && (finding.severity || '') === (beforeFinding.severity || '')
      ))
    ));
    if (afterFinding) remaining.push({ ...target, remainingNodes: afterFinding.nodes?.length || 0 });
    else resolved.push(target);
  }

  // Treat a rule as pre-existing if it was recorded in the immediate before
  // audit or any ancestor audit in this verification chain. Scans can differ
  // on late-loading banners, so finding a rule that the root audit already
  // reported is not a new regression caused by this patch.
  const beforeViews = new Set(originalFindings.map((finding) => findingViewKey(finding, beforePageById)));
  const baselineViews = new Set(beforeViews);
  const seenBaseline = new Set([proposal.audit_id]);
  let cursor = originalAudit;
  while (cursor?.verificationOf && !seenBaseline.has(cursor.verificationOf)) {
    seenBaseline.add(cursor.verificationOf);
    const ancestor = getAudit(cursor.verificationOf);
    if (!ancestor) break;
    const ancestorPages = getPages(ancestor.id);
    const ancestorPageById = new Map(ancestorPages.map((page) => [page.id, page]));
    for (const finding of getFindings(ancestor.id)) {
      baselineViews.add(findingViewKey(finding, ancestorPageById));
    }
    cursor = ancestor;
  }
  const newCritical = afterFindings
    .filter((finding) => ['critical', 'serious'].includes(finding.severity))
    .filter((finding) => !baselineViews.has(findingViewKey(finding, afterPageById)))
    .map((finding) => {
      const page = afterPageById.get(finding.page_id);
      return {
        ruleId: finding.rule_id,
        title: finding.title,
        severity: finding.severity,
        route: routeOf(page?.url),
        viewport: page?.viewport || null,
        count: finding.nodes?.length || 0,
      };
    });

  const failedPages = Array.isArray(verificationAudit.summary?.failedPages)
    ? verificationAudit.summary.failedPages
    : [];
  const appliedAt = proposal.apply?.appliedAt || proposal.apply?.backedUpAt || proposal.updated_at || 0;
  const scanAfterPatch = !appliedAt || Number(verificationAudit.created_at) >= Number(appliedAt);
  const linkedToPatch = verificationAudit.options?.verificationOfProposal === proposal.id;
  const coverageComplete = targets.length > 0
    && missingPageViews.length === 0
    && failedPages.length === 0
    && scanAfterPatch
    && linkedToPatch;
  const checksPassed = coverageComplete && remaining.length === 0 && newCritical.length === 0;
  const scope = proposal.verification?.scope
    || (originalAudit?.source_type === 'url' ? 'local-preview' : 'local-target');
  const localPreview = scope === 'local-preview';
  const localPreviewVerified = localPreview && checksPassed;
  const verified = checksPassed && !localPreview;

  let message;
  if (!linkedToPatch) {
    message = 'The verification scan is not linked to this proposal. This patch is not proven.';
  } else if (!scanAfterPatch) {
    message = 'The verification scan started before the patch was recorded. Re-scan the patched source.';
  } else if (failedPages.length) {
    message = `The verification scan did not complete ${failedPages.length} page view${failedPages.length === 1 ? '' : 's'}. This patch is not proven.`;
  } else if (missingPageViews.length) {
    message = `${missingPageViews.length} target page view${missingPageViews.length === 1 ? ' was' : 's were'} not scanned. This patch is not proven.`;
  } else if (!targets.length) {
    message = 'The proposal has no target page views to verify. This patch is not proven.';
  } else if (localPreviewVerified) {
    message = 'The targeted checks passed in the local preview. The live URL has not been verified; deploy the change and run a live audit.';
  } else if (verified) {
    message = `${resolved.length === 1 ? 'The targeted finding is' : `All ${resolved.length} targeted findings are`} gone on the scanned page views, and no new critical or serious rule appeared.`;
  } else {
    message = `${remaining.length} targeted issue${remaining.length === 1 ? '' : 's'} ${remaining.length === 1 ? 'remains' : 'remain'}; ${newCritical.length} new critical/serious rule${newCritical.length === 1 ? '' : 's'} appeared. Review before calling this fixed.`;
  }

  const verification = {
    auditId: verificationAudit.id,
    scope,
    causal: coverageComplete && scanAfterPatch,
    coverageComplete,
    scanAfterPatch,
    linkedToPatch,
    localPreviewVerified,
    resolved,
    remaining,
    newCritical,
    missingPageViews,
    failedPages,
    beforeCount: originalFindings.length,
    afterCount: afterFindings.length,
    targetPageViews: targetPageViews.size,
    checkedAt: Date.now(),
    verified,
    message,
  };

  updateProposal(proposal.id, {
    status: verified ? 'verified' : 'needs-review',
    verification,
  });
  return { proposal: getProposal(proposal.id), verification, pending: false };
}

export function finalizeVerificationForAudit(auditId) {
  const rows = db.prepare('SELECT id FROM proposals WHERE verification_audit_id = ?').all(auditId);
  for (const row of rows) {
    try {
      evaluateVerification(row.id);
    } catch (error) {
      const proposal = getProposal(row.id);
      if (!proposal) continue;
      updateProposal(row.id, {
        status: 'needs-review',
        verification: {
          ...(proposal.verification || {}),
          auditId,
          verified: false,
          pending: false,
          message: `Verification could not be evaluated: ${error.message}`,
        },
      });
    }
  }
}

export function failVerificationForAudit(auditId, reason = 'The verification scan did not complete.') {
  const rows = db.prepare('SELECT id FROM proposals WHERE verification_audit_id = ?').all(auditId);
  for (const row of rows) {
    const proposal = getProposal(row.id);
    if (!proposal) continue;
    updateProposal(row.id, {
      status: 'needs-review',
      verification: {
        ...(proposal.verification || {}),
        auditId,
        verified: false,
        pending: false,
        message: `The verification scan failed: ${reason}`,
      },
    });
  }
}
