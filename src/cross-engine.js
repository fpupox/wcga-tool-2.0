/**
 * Cross-engine findings are additive: a rule or finding already represented by
 * the primary Chromium scan must not be inserted again.
 *
 * Comparing only rule IDs is not enough because review/incomplete findings are
 * stored under the same rule ID. Comparing the generated finding ID closes that
 * gap and prevents the UNIQUE constraint collision.
 */
export function uniqueCrossEngineFindings(candidates, findings) {
  const knownRules = new Set(findings.map((finding) => finding.ruleId));
  const knownIds = new Set(findings.map((finding) => finding.id));
  return candidates.filter((finding) => (
    !knownRules.has(finding.ruleId) && !knownIds.has(finding.id)
  ));
}
