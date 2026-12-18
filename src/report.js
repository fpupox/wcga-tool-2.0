import path from 'node:path';
import { AUDIT_DATA_DIR } from './config.js';
import { launchBrowser, newPage } from './browser.js';
import { dataUri, escapeHtml, formatDate, slugify, truncate } from './util.js';
import { getProfile } from './profiles.js';

const SEVERITY_LABEL = {
  critical: 'Critical', serious: 'Serious', moderate: 'Moderate', minor: 'Minor', review: 'Needs review',
};

const SEVERITY_ORDER = ['critical', 'serious', 'moderate', 'minor', 'review'];

function statusLabel(item) {
  if (item.status === 'pass') return 'Pass';
  if (item.status === 'fail') return 'Fail';
  if (item.status === 'na') return 'Not applicable';
  return 'Not reviewed';
}

function automatedStatusLabel(item) {
  if (item.autoStatus === 'fail') return 'Automated fail';
  if (item.autoStatus === 'review') return 'Needs review';
  if (item.autoStatus === 'auto-pass') return 'Automated checks clear';
  return 'Manual review required';
}

function manualRow(item) {
  const conflict = ['pass', 'na'].includes(item.status) && item.autoStatus === 'fail';
  return `<tr>
    <td><strong>${escapeHtml(item.id)}</strong> ${escapeHtml(item.name)}</td>
    <td>${escapeHtml(item.level)}</td>
    <td>${escapeHtml(statusLabel(item))}${conflict ? '<br><span class="conflict">Automated fail remains</span>' : ''}</td>
    <td>${escapeHtml(automatedStatusLabel(item))}</td>
    <td>${escapeHtml(item.note || '')}</td>
  </tr>`;
}

function targetLabel(audit) {
  if (audit.source_type === 'url') return audit.source;
  if (audit.source_type === 'html') return 'Pasted HTML';
  return audit.source;
}

function pageViewLabel(page) {
  const interaction = page?.meta?.interaction?.label;
  return interaction ? `${page.viewport} · ${interaction}` : (page?.viewport || 'page');
}

function embedImage(rel) {
  if (!rel) return null;
  const abs = path.join(AUDIT_DATA_DIR, rel);
  try { return dataUri(abs); } catch { return null; }
}

function codeBlock(code) {
  if (!code) return '';
  return `<pre class="code"><code>${escapeHtml(code)}</code></pre>`;
}

function findingCard(finding, index) {
  const recipe = finding.recipe || {};
  const crops = (finding.evidence || []).filter((n) => n.cropUrl).slice(0, 3);
  const page = finding.page;
  return `
  <article class="finding" id="finding-${escapeHtml(finding.id)}">
    <header class="finding-head">
      <div class="finding-title">
        <span class="badge sev-${escapeHtml(finding.severity)}">${escapeHtml(SEVERITY_LABEL[finding.severity] || finding.severity)}</span>
        <h3>${index}. ${escapeHtml(finding.title)}${page ? ` — ${escapeHtml(pageViewLabel(page))}` : ''}</h3>
      </div>
      <span class="rule">${escapeHtml(finding.rule_id)}</span>
    </header>
    <p class="meta">
      ${finding.wcag?.length ? `WCAG ${finding.wcag.map(escapeHtml).join(', ')}` : 'Best practice / heuristic'}
      · ${escapeHtml(finding.layer)}
      · ${escapeHtml(pageViewLabel(page))}
      ${page?.route ? ` · ${escapeHtml(page.route)}` : ''}
      · ${(finding.nodes || []).length} instance${(finding.nodes || []).length === 1 ? '' : 's'}
    </p>
    <p>${escapeHtml(finding.description || '')}</p>
    <div class="impact"><strong>Who it affects:</strong> ${escapeHtml(recipe.affected || 'People using assistive technology, keyboard navigation or magnification.')}</div>
    <h4>What to do</h4>
    <p>${escapeHtml(recipe.summary || '')}</p>
    ${Array.isArray(recipe.steps) ? `<ol>${recipe.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>` : ''}
    ${recipe.warning ? `<p class="warning"><strong>Check:</strong> ${escapeHtml(recipe.warning)}</p>` : ''}
    ${recipe.code ? `<h4>${escapeHtml(recipe.codeLabel || 'Example')}</h4>${codeBlock(recipe.code)}` : ''}
    <h4>Evidence</h4>
    ${crops.length ? `<div class="evidence-grid">${crops.map((n) => {
      const src = embedImage(n.crop);
      return src ? `<figure><img src="${src}" alt="Evidence for ${escapeHtml(finding.title)}"><figcaption>Pin ${n.marker ?? ''} · <code>${escapeHtml(truncate(n.selector, 120))}</code></figcaption></figure>` : '';
    }).join('')}</div>` : '<p class="muted">The affected element was not visible for a crop. See the page evidence and selector below.</p>'}
    ${(finding.nodes || []).slice(0, 5).map((n) => `<div class="node"><code>${escapeHtml(truncate(n.selector, 200))}</code>${n.html ? codeBlock(truncate(n.html, 1400)) : ''}${(n.failure_summary || n.failureSummary) ? `<p class="failure">${escapeHtml(n.failure_summary || n.failureSummary)}</p>` : ''}</div>`).join('')}
    ${page?.screenshot ? (() => { const src = embedImage(page.screenshot); return src ? `<figure class="page-shot"><img src="${src}" alt="Annotated page evidence"><figcaption>Page evidence · ${escapeHtml(page.route || page.url)}</figcaption></figure>` : ''; })() : ''}
  </article>`;
}

export function buildReportHtml(detail) {
  const { audit, findings, pages, manual, stats, proposals } = detail;
  const target = targetLabel(audit);
  const projectName = audit.projectName || target;
  const date = formatDate(audit.created_at);
  const summary = audit.summary || {};
  const profileInfo = getProfile(audit.profile, audit.standard);
  const standard = summary.technicalLabel || summary.standardLabel || profileInfo.technicalLabel;
  const profile = summary.profileLabel || profileInfo.label;
  const legalReference = summary.legalReference || profileInfo.legalReference;
  const scope = summary.scope || profileInfo.scope;
  const reportDisclaimer = summary.disclaimer || profileInfo.disclaimer;
  const duration = summary.durationMs ? `${Math.round(summary.durationMs / 1000)}s` : '—';
  const bySeverity = SEVERITY_ORDER.map((sev) => ({
    sev, items: findings.filter((f) => f.severity === sev),
  })).filter((g) => g.items.length);
  const manualRows = manual.criteria.map(manualRow).join('');

  const covered = audit.summary?.coverage?.criteriaCovered?.length || 0;
  const totalCriteria = audit.summary?.coverage?.criteriaTotal || manual.criteria.length;
  const proposalRows = proposals.filter((p) => ['applied', 'verifying', 'verified', 'needs-review'].includes(p.status)).map((p) => `<tr>
    <td>${escapeHtml(p.summary || '')}</td>
    <td>${escapeHtml(p.status)}</td>
    <td>${escapeHtml(p.verification?.message || '')}</td>
  </tr>`).join('');
  const engineLabels = ['Chromium', ...(summary.engines || []).filter((item) => item.status === 'checked').map((item) => item.label)];
  const engineWarnings = (summary.engines || []).filter((item) => item.status !== 'checked');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(profile)} - ${escapeHtml(projectName)}</title>
<style>
:root{--ink:#171a1f;--muted:#5b6270;--line:#dedbd3;--paper:#f7f5f0;--white:#fff;--accent:#2f4bff;--critical:#b42318;--serious:#d92d20;--moderate:#b54708;--minor:#475467;--review:#6941b6}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 "Segoe UI",system-ui,-apple-system,sans-serif}
.cover{background:#11151b;color:#fff;padding:56px 8vw 42px}.cover .kicker{font:700 12px/1.2 ui-monospace,Consolas,monospace;letter-spacing:.16em;text-transform:uppercase;color:#9ee7c1}.cover h1{font:600 clamp(32px,5vw,58px)/1.05 Georgia,serif;max-width:1000px;margin:18px 0 12px}.cover .target{font-size:17px;color:#c9d2df;word-break:break-word}.cover .meta{display:flex;gap:24px;flex-wrap:wrap;margin-top:26px;color:#c9d2df;font-size:13px}.cover .meta strong{display:block;color:#fff;font-size:14px;margin-top:2px}
.wrap{max-width:1180px;margin:0 auto;padding:42px 28px 80px}.lede{font-size:18px;color:#3d4450;max-width:850px}.notice{border:1px solid #e4bf7a;background:#fff8e8;border-radius:12px;padding:16px 18px;margin:24px 0}.notice strong{color:#7a4b00}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:28px 0}.kpi{background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px}.kpi b{display:block;font:600 28px/1 Georgia,serif}.kpi span{display:block;color:var(--muted);font-size:12px;margin-top:8px;text-transform:uppercase;letter-spacing:.08em}
h2{font:600 30px/1.1 Georgia,serif;margin:48px 0 12px;border-top:2px solid var(--ink);padding-top:18px}h3{font-size:18px;margin:0}h4{font-size:13px;text-transform:uppercase;letter-spacing:.08em;margin:20px 0 8px;color:#3d4450}
.finding{background:#fff;border:1px solid var(--line);border-radius:16px;padding:24px;margin:18px 0;break-inside:avoid}.finding-head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.finding-title{display:flex;gap:12px;align-items:flex-start}.rule{font:12px ui-monospace,Consolas,monospace;color:var(--muted);white-space:nowrap}.badge{display:inline-block;padding:4px 8px;border-radius:999px;color:#fff;font:700 10px/1.1 ui-monospace,Consolas,monospace;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}.sev-critical{background:var(--critical)}.sev-serious{background:var(--serious)}.sev-moderate{background:var(--moderate)}.sev-minor{background:var(--minor)}.sev-review{background:var(--review)}
.meta{color:var(--muted);font-size:12px;margin:8px 0 14px;font-family:ui-monospace,Consolas,monospace}.impact{background:#f2f6ff;border-left:3px solid var(--accent);padding:10px 12px;border-radius:4px;margin:14px 0}.warning{background:#fff8e8;border-left:3px solid #b54708;padding:10px 12px;border-radius:4px}.conflict{color:#b42318;font-weight:700;font-size:11px}
.code{background:#151a22;color:#e7edf7;border-radius:10px;padding:14px 16px;overflow:auto;font:12px/1.55 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word}.node{margin:10px 0;padding:8px 0;border-top:1px dashed var(--line)}.node code{font:12px ui-monospace,Consolas,monospace;color:#364152;word-break:break-all}.failure{color:#7a271a;font-size:12px}.muted{color:var(--muted)}
.evidence-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.evidence-grid figure,.page-shot{margin:0;background:#f7f7f5;border:1px solid var(--line);border-radius:10px;overflow:hidden}.evidence-grid img,.page-shot img{display:block;max-width:100%;height:auto}.evidence-grid figcaption,.page-shot figcaption{padding:8px 10px;font-size:11px;color:var(--muted);word-break:break-word}.page-shot{margin:16px 0;max-height:560px;overflow:hidden}.page-shot img{width:100%;height:auto}
table{width:100%;border-collapse:collapse;background:#fff;font-size:13px}th,td{text-align:left;border-bottom:1px solid var(--line);padding:10px 12px;vertical-align:top}th{background:#efede7;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#3d4450}
.scope-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.scope-card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px}.scope-card h3{font-size:14px;margin-bottom:8px}.scope-card ul{margin:8px 0 0;padding-left:18px;font-size:13px;color:var(--muted)}
footer{margin-top:50px;border-top:1px solid var(--line);padding-top:20px;color:var(--muted);font-size:12px}
@media print{body{background:#fff}.cover{padding:28px 32px}h2{break-after:avoid}.finding{break-inside:avoid}.page-shot{max-height:none}.wrap{padding:24px 32px}.notice{break-inside:avoid}}
</style>
</head>
<body>
<header class="cover">
  <div class="kicker">${escapeHtml(profile)} · accessibility evidence report</div>
  <h1>${escapeHtml(audit.projectName || `${profile} review`)}</h1>
  <p class="target">${escapeHtml(target)}</p>
  <div class="meta">
    <div>Audit profile<strong>${escapeHtml(profile)}</strong></div>
    <div>Technical standard<strong>${escapeHtml(standard)}</strong></div>
    <div>Legal reference<strong>${escapeHtml(legalReference)}</strong></div>
    <div>Scope<strong>${escapeHtml(scope)}</strong></div>
    <div>Audit date<strong>${escapeHtml(date)}</strong></div>
    <div>Pages<strong>${stats.pages} unique · ${stats.pageViews} render${stats.pageViews === 1 ? '' : 's'}</strong></div>
    <div>Findings<strong>${stats.findings} across ${stats.rules} rules</strong></div>
    <div>Engines<strong>${escapeHtml(engineLabels.join(' · '))}</strong></div>
    <div>Scan time<strong>${escapeHtml(duration)}</strong></div>
    <div>Evidence<strong>${stats.nodes} affected element${stats.nodes === 1 ? '' : 's'}</strong></div>
  </div>
</header>
<div class="wrap">
  <p class="lede">This report records what the automated and heuristic layers detected, the solution attached to each finding, and the judgement calls that remain. It is not a certificate of compliance and cannot replace testing with disabled users and assistive technology.</p>
  <div class="notice"><strong>Scope and limitations.</strong> ${escapeHtml(reportDisclaimer)} ${covered} of ${totalCriteria} technical success criteria have at least one automated rule in this scan. Keyboard-only operation, screen readers, cognitive load, content quality, authentication and real user tasks still require manual review. <em>This is not legal advice.</em></div>

  <div class="kpis">
    <div class="kpi"><b>${stats.confirmed}</b><span>Confirmed findings</span></div>
    <div class="kpi"><b>${stats.critical + stats.serious}</b><span>Critical + serious</span></div>
    <div class="kpi"><b>${stats.review}</b><span>Needs review</span></div>
    <div class="kpi"><b>${manual.progress.reviewed}/${manual.progress.total}</b><span>Manual criteria reviewed</span></div>
    <div class="kpi"><b>${stats.bestPractice}</b><span>Best-practice items</span></div>
  </div>

  <h2>Findings and solutions</h2>
  ${bySeverity.length ? bySeverity.map((group) => `
    <section>
      <h2 style="border-top:1px solid var(--line);font-size:22px;margin-top:28px">${escapeHtml(SEVERITY_LABEL[group.sev])} <span style="font-family:ui-monospace,Consolas,monospace;font-size:13px;color:var(--muted)">${group.items.length}</span></h2>
      ${group.items.map((f, i) => findingCard(f, i + 1)).join('')}
    </section>`).join('') : '<p>No findings were recorded. Verify that the page loaded and that axe-core ran; absence of findings is not proof of accessibility.</p>'}

  ${proposalRows ? `<h2>Fix agent activity</h2><table><thead><tr><th>Proposal</th><th>Status</th><th>Verification</th></tr></thead><tbody>${proposalRows}</tbody></table>` : ''}

  <h2>Manual review record</h2>
  <p class="lede">The automated layer can clear a criterion only in the narrow sense that its mapped rule ran without a finding. Use this record to document keyboard, screen-reader, content and task-based checks.</p>
  <table><thead><tr><th>Criterion</th><th>Level</th><th>Manual status</th><th>Automated status</th><th>Notes</th></tr></thead><tbody>${manualRows}</tbody></table>

  <h2>Method and scope</h2>
  <div class="scope-grid">
    <div class="scope-card"><h3>What was rendered</h3><ul>${pages.slice(0, 24).map((p) => `<li>${escapeHtml(p.route || p.url)} · ${escapeHtml(pageViewLabel(p))}</li>`).join('')}</ul></div>
    <div class="scope-card"><h3>Automated layer</h3><ul><li>Playwright + ${escapeHtml(engineLabels.join(' · '))}</li><li>axe-core 4.14.1</li><li>${audit.summary?.coverage?.rulesRun || 0} axe rules considered</li><li>${covered} success criteria with automated coverage</li>${summary.interactionStates ? `<li>${summary.interactionStates} opened interaction state${summary.interactionStates === 1 ? '' : 's'} rescanned</li>` : ''}${summary.networkIssueCount ? `<li>${summary.networkIssueCount} failed resource request${summary.networkIssueCount === 1 ? '' : 's'} recorded</li>` : ''}<li>Custom reflow, focus, skip-link, name-quality, network and media heuristics</li>${engineWarnings.map((item) => `<li>${escapeHtml(item.label)} ${item.status === 'error' ? 'check failed' : 'unavailable'}: ${escapeHtml(item.error || 'not installed')}</li>`).join('')}</ul></div>
    <div class="scope-card"><h3>What remains manual</h3><ul><li>Keyboard and focus order</li><li>Screen-reader task testing</li><li>Cognitive load and plain language</li><li>Media captions and audio description</li><li>Authentication and error recovery</li><li>Content quality and user research</li></ul></div>
    <div class="scope-card"><h3>Verification</h3><ul><li>Source patches require explicit approval</li><li>Files are backed up before editing</li><li>Local targets are re-scanned after a patch</li><li>“Verified” means the targeted rule is gone and no new critical/serious rule appeared — not full compliance</li></ul></div>
  </div>

  <footer>
    Generated by WCAG Tool on ${escapeHtml(date)}. Target: ${escapeHtml(target)}. Profile: ${escapeHtml(profile)}. Technical standard: ${escapeHtml(standard)}. Legal reference: ${escapeHtml(legalReference)}. ${audit.error ? `Scan warning: ${escapeHtml(audit.error)}.` : ''}
    <br>This report is an accessibility screening and remediation record, not a legal certification or conformance statement.
  </footer>
</div>
</body>
</html>`;
}

export function buildReportJson(detail) {
  return JSON.stringify({
    generatedAt: new Date().toISOString(),
    tool: 'WCAG Tool',
    version: '0.1.0',
    disclaimer: detail.audit.summary?.disclaimer || 'This is an accessibility screening, not a compliance certificate or legal advice.',
    profile: detail.profile || detail.audit.profile || null,
    technicalStandard: detail.audit.summary?.technicalStandard || detail.audit.standard,
    legalReference: detail.audit.summary?.legalReference || null,
    scope: detail.audit.summary?.scope || null,
    audit: detail.audit,
    stats: detail.stats,
    pages: detail.pages,
    findings: detail.findings,
    manualReview: detail.manual,
    agentProposals: detail.proposals,
  }, null, 2);
}

function csvCell(value) {
  const s = value == null ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function buildReportCsv(detail) {
  const rows = [[
    'severity', 'layer', 'rule_id', 'title', 'wcag', 'page', 'viewport', 'instances',
    'selector', 'html', 'failure_summary', 'solution_summary', 'solution_steps', 'help_url', 'audit_profile',
    'technical_standard', 'legal_reference', 'audit_target', 'audit_date',
  ]];
  for (const finding of detail.findings) {
    for (const node of finding.nodes.length ? finding.nodes : [null]) {
      rows.push([
        finding.severity, finding.layer, finding.rule_id, finding.title,
        (finding.wcag || []).join(' '), finding.page?.route || finding.page?.url || '',
        finding.page?.viewport || '', finding.nodes.length,
        node?.selector || '', node?.html || '', node?.failure_summary || node?.failureSummary || '',
        finding.recipe?.summary || '', (finding.recipe?.steps || []).join(' | '),
        finding.helpUrl || finding.help_url || '',
        detail.audit.summary?.profileLabel || detail.audit.profile || '',
        detail.audit.summary?.technicalLabel || detail.audit.standard,
        detail.audit.summary?.legalReference || '',
        targetLabel(detail.audit), new Date(detail.audit.created_at).toISOString(),
      ]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export function reportFilename(detail, ext) {
  const label = detail.audit.projectName || (detail.audit.source_type === 'url'
    ? (() => { try { const u = new URL(detail.audit.source); return `${u.hostname}${u.pathname}`; } catch { return 'audit'; } })()
    : (detail.audit.source_type === 'html' ? 'pasted-html' : detail.audit.source.split(/[\\/]/).pop()));
  return `wcag-${slugify(label || 'audit')}-${new Date(detail.audit.created_at).toISOString().slice(0, 10)}.${ext}`;
}

export async function buildReportPdf(detail) {
  const html = buildReportHtml(detail);
  const browser = await launchBrowser();
  try {
    const { context, page } = await newPage(browser, { viewport: { width: 1200, height: 900 } });
    try {
      await page.setContent(html, { waitUntil: 'load' });
      await page.waitForTimeout(500);
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '14mm', right: '12mm', bottom: '14mm', left: '12mm' },
        preferCSSPageSize: true,
      });
      return pdf;
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}
