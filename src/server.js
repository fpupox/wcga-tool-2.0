import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  APP_VERSION, AUDIT_DATA_DIR, DATA_DIR, HOST, PORT, PUBLIC_DIR, ROOT,
} from './config.js';
import {
  appendEvent, appendFindingSolutionHistory, clearAuditOutcome, createAuditRecord, deleteAuditRecord,
  deleteFindingSolution, getAudit, getAuditSolveProgress, getFindingSolutions, getFindings,
  getManualChecks, getProposal, getSetting, listAudits, markAuditSolved, saveFindingSolution,
  saveManualCheck, setSetting, updateAudit,
} from './db.js';
import { startAudit, auditStatusPayload, jobs } from './audit.js';
import { BROWSER_ENGINES, getEngineAvailability } from './browser.js';
import { discoverPages } from './discovery.js';
import { buildAuditDetail } from './detail.js';
import { pickFolder } from './folder-picker.js';
import {
  acceptProposal, agentChat, applyAllFixes, applyProposal, assignProposalToBot, draftProposal,
  getAgentConfig, getAgentWorkspace, getProposalDetail, rejectProposal, rollbackProposal,
  saveAgentSettings, testAgentConnection,
} from './agent.js';
import { buildReportCsv, buildReportHtml, buildReportJson, buildReportPdf, reportFilename } from './report.js';
import { authenticateRequest, authConfigured, authRequired, canAccessAudit } from './auth.js';
import { deleteAuditFromCloud, scheduleAuditSync, startCloudSync } from './cloud-sync.js';
import {
  ensureUrlAuditSnapshot, getProjectData, getProjectFile, getProjectZip, getSourceZip, rootAuditFor, syncAllProjects,
  syncProjectForAudit, syncProjectOutputFile, syncProjectPageFiles,
} from './project-store.js';
import { failVerificationForAudit } from './verification.js';
import { CRITERIA_BY_ID } from './wcag.js';
import { AUDIT_PROFILES, getProfile, getRequirementById } from './profiles.js';
import { getAdaSection, getAdaStatus, listAdaSections, refreshAdaStandards, searchAda } from './ada-standards.js';
import { RECIPES, getRecipe } from './recipes.js';
import {
  assertPublicHttpUrl, clampNumber, deriveProjectName, mimeType, now, readJsonBody, readJsonBodyAllowGzip, resolveInside, safeFilename,
  sendError, sendJson, sendText, slugify, uid,
} from './util.js';

const require = createRequire(import.meta.url);
const axeVersion = require('axe-core/package.json').version;

const DEFAULT_ACCOUNT = {
  ownerName: '', email: '', phone: '', paymentMethod: '', paymentReference: '', billingEmail: '',
  username: '', firstName: '', lastName: '', avatar: '',
};

const TOOL_IDS = [
  'contrast', 'typography', 'vision', 'monitoring',
  'alt-text', 'headings', 'language', 'touch-targets', 'focus-order', 'landmarks',
];

function sanitizeToolIds(value) {
  if (!Array.isArray(value)) return [...TOOL_IDS];
  return [...new Set(value.map(String).filter((id) => TOOL_IDS.includes(id)))];
}

function sanitizeAvatar(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 900_000) return '';
  return /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(raw) ? raw : '';
}

// A previous process may have died mid-scan. Be honest about interrupted work.
for (const audit of listAudits(200)) {
  if (!audit.projectName) {
    updateAudit(audit.id, { project_name: deriveProjectName(audit.source_type, audit.source) });
  }
  if (!audit.profile) {
    updateAudit(audit.id, { profile: getProfile(null, audit.standard).id });
  }
  if (['queued', 'running'].includes(audit.status)) {
    const message = 'The server restarted while this audit was running.';
    updateAudit(audit.id, { status: 'failed', error: message });
    failVerificationForAudit(audit.id, message);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url, pathname);
      return;
    }

    if (pathname.startsWith('/evidence/')) {
      serveEvidence(req, res, pathname.slice('/evidence/'.length));
      return;
    }

    servePublic(req, res, pathname);
  } catch (error) {
    if (res.headersSent) { res.destroy(); return; }
    const status = error.statusCode || 500;
    if (status >= 500) console.error(error);
    sendError(res, status, error.message || 'Unexpected server error');
  }
});

async function handleApi(req, res, url, pathname) {
  const method = req.method || 'GET';
  const publicApi = pathname === '/api/health' || pathname === '/api/system/capabilities';

  if (!publicApi) {
    if (authRequired() && !authConfigured()) {
      sendError(res, 503, 'Authentication is not configured on the server.');
      return;
    }
    const user = await authenticateRequest(req);
    if (authRequired() && !user) {
      sendError(res, 401, 'Sign in to continue.');
      return;
    }
    req.user = user;
    if (user && user.role !== 'admin') {
      const accessMatch = /^\/api\/audits\/([^/]+)/.exec(pathname);
      if (accessMatch) {
        const candidate = getAudit(decodeURIComponent(accessMatch[1]));
        if (candidate && !canAccessAudit(candidate, user)) {
          sendError(res, 404, 'Audit not found');
          return;
        }
      }
      const proposalAccessMatch = /^\/api\/proposals\/([^/]+)/.exec(pathname);
      if (proposalAccessMatch) {
        const proposal = getProposal(decodeURIComponent(proposalAccessMatch[1]));
        const candidate = proposal ? getAudit(proposal.audit_id) : null;
        if (candidate && !canAccessAudit(candidate, user)) {
          sendError(res, 404, 'Proposal not found');
          return;
        }
      }
    }
  }

  if (pathname === '/api/health' && method === 'GET') {
    sendJson(res, 200, {
      ok: true, tool: 'WCAG Tool', version: APP_VERSION, node: process.version,
      axe: axeVersion, now: now(),
    });
    return;
  }

  if (pathname === '/api/system/capabilities' && method === 'GET') {
    sendJson(res, 200, { ok: true, engines: getEngineAvailability() });
    return;
  }

  if (pathname === '/api/system/pick-folder' && method === 'GET') {
    sendJson(res, 200, { ok: true, platform: process.platform });
    return;
  }

  if (pathname === '/api/system/pick-folder' && method === 'POST') {
    const selectedPath = await pickFolder();
    sendJson(res, 200, { path: selectedPath });
    return;
  }

  if (pathname === '/api/audits' && method === 'GET') {
    const limit = clampNumber(url.searchParams.get('limit'), 1, 100, 30);
    const scopeUserId = req.user && req.user.role !== 'admin' ? req.user.id : null;
    const rows = listAudits(limit, scopeUserId);
    const solveProgress = getAuditSolveProgress(rows.map((audit) => audit.id));
    const audits = rows.map((audit) => ({
      ...audit,
      options: stripLargeOptions(audit.options),
      liveStatus: jobs.get(audit.id)?.status || audit.status,
      progress: solveProgress.get(audit.id) || { total: 0, solved: 0, remaining: 0 },
    }));
    sendJson(res, 200, { audits });
    return;
  }

  if (pathname === '/api/audits' && method === 'POST') {
    const body = await readJsonBodyAllowGzip(req, { limit: 32 * 1024 * 1024, maxDecompressed: 64 * 1024 * 1024 });
    const created = await createAuditFromRequest(body, req.user?.id || null);
    startAudit(created);
    sendJson(res, 201, { audit: { ...created, options: stripLargeOptions(created.options) }, auditId: created.id });
    return;
  }

  if (pathname === '/api/discovery' && method === 'POST') {
    const body = await readJsonBody(req);
    const target = await assertPublicHttpUrl(String(body.url || '').trim());
    const maxPages = clampNumber(body.maxPages, 1, 30, 30);
    const result = await discoverPages(target, { maxPages, maxDepth: 2 });
    sendJson(res, 200, result);
    return;
  }

  const reauditMatch = /^\/api\/audits\/([^/]+)\/reaudit$/.exec(pathname);
  if (reauditMatch && method === 'POST') {
    const requestedAudit = getAudit(reauditMatch[1]);
    if (!requestedAudit) { sendError(res, 404, 'Audit not found'); return; }
    // A verification scan is tied to the source of its root audit. Re-auditing
    // it creates a separate, normal full audit from the patched source instead
    // of nesting another "verification" run.
    const audit = rootAuditFor(requestedAudit) || requestedAudit;
    const active = [requestedAudit, audit].find((item) => (
      item && ['queued', 'running'].includes(jobs.get(item.id)?.status || item.status)
    ));
    if (active) {
      sendError(res, 409, 'Wait for the current audit to finish before re-auditing.'); return;
    }
    const options = audit.options || {};
    const projectName = String(audit.projectName || deriveProjectName(audit.source_type, audit.source))
      .replace(/(?:\s*·\s*verification)+$/i, '')
      .trim();
    const body = {
      sourceType: audit.source_type,
      target: audit.source,
      standard: audit.standard,
      profile: audit.profile || getProfile(null, audit.standard).id,
      projectName: projectName || deriveProjectName(audit.source_type, audit.source),
      maxPages: options.maxPages || 1,
      viewports: Array.isArray(options.viewports) && options.viewports.length ? options.viewports : ['desktop', 'tablet', 'mobile'],
      includeBestPractices: options.includeBestPractices !== false,
      interactionStates: options.interactionStates !== false,
      engines: Array.isArray(options.engines) ? options.engines : ['chromium'],
      crawl: Boolean(options.crawl),
      tools: Array.isArray(options.tools) ? options.tools : undefined,
    };
    if (audit.source_type === 'html') {
      const sourceFile = path.join(audit.source_root || '', 'index.html');
      if (!audit.source_root || !fs.existsSync(sourceFile)) {
        sendError(res, 409, 'The original pasted HTML is no longer stored for this project.'); return;
      }
      body.target = fs.readFileSync(sourceFile, 'utf8');
      body.sourceType = 'html';
      body.projectKey = options.projectKey || audit.id;
    }
    if (audit.source_type === 'folder' && options.entry) body.entry = options.entry;
    if (audit.source_type === 'url' && options.agentSourceRoot) body.agentSourceRoot = options.agentSourceRoot;
    if (options.uploaded) {
      body.uploaded = true;
      body.originalName = options.originalName || audit.projectName || audit.source;
    }
    const created = await createAuditFromRequest(body, audit.user_id || req.user?.id || null);
    startAudit(created);
    sendJson(res, 201, {
      audit: { ...created, options: stripLargeOptions(created.options) },
      auditId: created.id,
      rootAuditId: audit.id,
      source: requestedAudit.verificationOf ? 'verification' : 'full',
    });
    return;
  }

  const auditMatch = /^\/api\/audits\/([^/]+)$/.exec(pathname);
  if (auditMatch && method === 'GET') {
    const existing = getAudit(auditMatch[1]);
    if (!existing) { sendError(res, 404, 'Audit not found'); return; }
    await snapshotAuditIfNeeded(existing);
    const detail = buildAuditDetail(auditMatch[1]);
    if (!detail) { sendError(res, 404, 'Audit not found'); return; }
    const status = auditStatusPayload(auditMatch[1]);
    sendJson(res, 200, { ...detail, live: status });
    return;
  }

  if (auditMatch && method === 'PATCH') {
    const audit = getAudit(auditMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    const body = await readJsonBody(req);
    const fields = {};
    if (typeof body.projectName === 'string') {
      const name = body.projectName.trim();
      if (!name) { sendError(res, 400, 'Project name cannot be empty'); return; }
      fields.project_name = name.slice(0, 120);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'agentSourceRoot')) {
      const active = ['queued', 'running'].includes(jobs.get(audit.id)?.status || audit.status);
      if (active) { sendError(res, 409, 'Wait for the current audit to finish before changing its source folder.'); return; }
      const raw = String(body.agentSourceRoot || '').trim();
      if (!raw) {
        fields.source_root = null;
        fields.options_json = JSON.stringify({ ...(audit.options || {}), agentSourceRoot: undefined });
      } else {
        const root = path.resolve(raw);
        if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
          sendError(res, 400, 'That source folder does not exist on this machine.'); return;
        }
        fields.source_root = root;
        fields.options_json = JSON.stringify({ ...(audit.options || {}), agentSourceRoot: root });
      }
    }
    if (!Object.keys(fields).length) { sendError(res, 400, 'Nothing to update'); return; }
    updateAudit(audit.id, fields);
    scheduleAuditSync(audit.id);
    sendJson(res, 200, { audit: getAudit(audit.id) });
    return;
  }

  if (auditMatch && method === 'DELETE') {
    const audit = getAudit(auditMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    const verificationScans = listAudits(500).filter((item) => item.verificationOf === audit.id);
    const activeScans = [audit, ...verificationScans].filter((item) =>
      ['queued', 'running'].includes(jobs.get(item.id)?.status || item.status));
    if (activeScans.length) {
      sendError(res, 409, 'This audit or its verification scan is still running. Wait for it to finish before deleting it.');
      return;
    }
    deleteAuditRecord(audit.id);
    try { fs.rmSync(path.join(AUDIT_DATA_DIR, audit.id), { recursive: true, force: true }); } catch { /* ignore */ }
    for (const child of verificationScans) {
      deleteAuditRecord(child.id);
      try { fs.rmSync(path.join(AUDIT_DATA_DIR, child.id), { recursive: true, force: true }); } catch { /* ignore */ }
    }
    deleteAuditFromCloud(audit.id, audit.user_id || null).catch(() => {});
    for (const child of verificationScans) deleteAuditFromCloud(child.id, child.user_id || audit.user_id || null).catch(() => {});
    sendJson(res, 200, { deleted: true, verificationScansDeleted: verificationScans.length });
    return;
  }

  const statusMatch = /^\/api\/audits\/([^/]+)\/status$/.exec(pathname);
  if (statusMatch && method === 'GET') {
    const payload = auditStatusPayload(statusMatch[1]);
    if (!payload) { sendError(res, 404, 'Audit not found'); return; }
    sendJson(res, 200, payload);
    return;
  }

  const projectFileMatch = /^\/api\/audits\/([^/]+)\/project\/file$/.exec(pathname);
  if (projectFileMatch && method === 'GET') {
    const audit = getAudit(projectFileMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    const relative = String(url.searchParams.get('path') || '');
    if (!relative) { sendError(res, 400, 'Missing project file path'); return; }
    try {
      const file = getProjectFile(audit.id, relative);
      sendBuffer(res, 200, fs.readFileSync(file.file), mimeType(file.file), path.basename(file.file));
    } catch (error) {
      sendError(res, 404, error.message);
    }
    return;
  }

  const projectZipMatch = /^\/api\/audits\/([^/]+)\/project\.zip$/.exec(pathname);
  if (projectZipMatch && method === 'GET') {
    const audit = getAudit(projectZipMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    try {
      const zip = getProjectZip(audit.id);
      sendBuffer(res, 200, zip.buffer, 'application/zip', zip.filename);
    } catch (error) {
      sendError(res, 500, error.message);
    }
    return;
  }

  const projectMatch = /^\/api\/audits\/([^/]+)\/project$/.exec(pathname);
  if (projectMatch && method === 'GET') {
    let audit = getAudit(projectMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    audit = await snapshotAuditIfNeeded(audit);
    try {
      if (!audit.verificationOf) syncProjectPageFiles(audit.id);
      sendJson(res, 200, { project: getProjectData(audit.id) });
    } catch (error) {
      sendError(res, 500, error.message);
    }
    return;
  }

  const sourceZipMatch = /^\/api\/audits\/([^/]+)\/source\.zip$/.exec(pathname);
  if (sourceZipMatch && method === 'GET') {
    const audit = getAudit(sourceZipMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    try {
      const zip = getSourceZip(audit.id);
      sendBuffer(res, 200, zip.buffer, 'application/zip', zip.filename);
    } catch (error) {
      sendError(res, 400, error.message);
    }
    return;
  }

  const sourceMatch = /^\/api\/audits\/([^/]+)\/source$/.exec(pathname);
  if (sourceMatch && method === 'GET') {
    let audit = getAudit(sourceMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    audit = await snapshotAuditIfNeeded(audit);
    if (!audit.source_root) { sendError(res, 404, 'Source not found'); return; }
    let file;
    try {
      file = resolveInside(audit.source_root, audit.options?.entry || 'index.html');
    } catch {
      sendError(res, 404, 'Source not found');
      return;
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { sendError(res, 404, 'Source not found'); return; }
    const filename = `${slugify(audit.projectName || 'audited-page')}.html`;
    sendBuffer(res, 200, fs.readFileSync(file), 'text/html; charset=utf-8', filename);
    return;
  }

  const outputMatch = /^\/api\/audits\/([^/]+)\/output$/.exec(pathname);
  if (outputMatch && method === 'GET') {
    let audit = getAudit(outputMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    audit = await snapshotAuditIfNeeded(audit);
    try {
      const output = syncProjectOutputFile(audit.id);
      if (!output) { sendError(res, 404, 'No output file is available for this audit.'); return; }
      const file = getProjectFile(audit.id, output.output);
      const filename = `${slugify(audit.projectName || 'updated-page')}-updated.html`;
      sendBuffer(res, 200, fs.readFileSync(file.file), 'text/html; charset=utf-8', filename);
    } catch (error) {
      sendError(res, 404, error.message);
    }
    return;
  }

  const findingSolutionMatch = /^\/api\/audits\/([^/]+)\/findings\/([^/]+)\/solution$/.exec(pathname);
  if (findingSolutionMatch && (method === 'POST' || method === 'DELETE')) {
    const audit = getAudit(findingSolutionMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    const finding = getFindings(audit.id).find((item) => item.id === findingSolutionMatch[2]);
    if (!finding) { sendError(res, 404, 'Finding not found'); return; }
    if (method === 'DELETE') {
      const previous = getFindingSolutions(audit.id).get(finding.id);
      deleteFindingSolution(audit.id, finding.id);
      appendFindingSolutionHistory({
        auditId: audit.id, findingId: finding.id, userId: req.user?.id || null,
        solution: previous?.solution || '', status: 'cleared', action: 'cleared',
      });
      appendEvent(audit.id, `Cleared the manual solution for ${finding.rule_id}.`, 'info');
    } else {
      const body = await readJsonBody(req);
      const rawSolution = String(body.solution || '').trim().slice(0, 8000);
      const solution = rawSolution || 'Marked solved manually.';
      const status = body.status === 'dismissed' ? 'dismissed' : 'solved';
      saveFindingSolution({ auditId: audit.id, findingId: finding.id, userId: req.user?.id || null, solution, status });
      appendFindingSolutionHistory({
        auditId: audit.id, findingId: finding.id, userId: req.user?.id || null,
        solution, status, action: 'saved',
      });
      appendEvent(audit.id, `Recorded a manual solution for ${finding.rule_id}.`, 'info');
    }
    const refreshed = buildAuditDetail(audit.id);
    if (refreshed?.workflow?.completed && !refreshed.workflow.allResolved) clearAuditOutcome(audit.id);
    const workflow = refreshed?.workflow || null;
    try { syncProjectOutputFile(audit.id); } catch { /* output manifest refresh is best-effort */ }
    scheduleAuditSync(audit.id);
    sendJson(res, 200, { saved: method !== 'DELETE', findingId: finding.id, workflow });
    return;
  }

  const outcomeMatch = /^\/api\/audits\/([^/]+)\/outcome$/.exec(pathname);
  if (outcomeMatch && (method === 'POST' || method === 'DELETE')) {
    const audit = getAudit(outcomeMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    if (method === 'DELETE') {
      clearAuditOutcome(audit.id);
      appendEvent(audit.id, 'Reopened the audit workflow.', 'info');
    } else {
      const body = await readJsonBody(req).catch(() => ({}));
      const detail = buildAuditDetail(audit.id);
      if (!detail?.workflow?.allResolved) {
        sendError(res, 409, 'Resolve every finding first: verify a fix or record a manual solution for each remaining finding.');
        return;
      }
      markAuditSolved({ auditId: audit.id, userId: req.user?.id || null, note: String(body.note || '') });
      appendEvent(audit.id, 'Marked every finding as resolved in the review workflow.', 'info');
    }
    const workflow = buildAuditDetail(audit.id)?.workflow || null;
    try { syncProjectOutputFile(audit.id); } catch { /* output manifest refresh is best-effort */ }
    scheduleAuditSync(audit.id);
    sendJson(res, 200, { workflow });
    return;
  }

  const manualMatch = /^\/api\/audits\/([^/]+)\/manual$/.exec(pathname);
  if (manualMatch && method === 'POST') {
    const audit = getAudit(manualMatch[1]);
    if (!audit) { sendError(res, 404, 'Audit not found'); return; }
    const body = await readJsonBody(req);
    const criterion = CRITERIA_BY_ID.get(String(body.criterionId || '')) || getRequirementById(String(body.criterionId || ''));
    if (!criterion) { sendError(res, 400, 'Unknown WCAG criterion'); return; }
    const detail = buildAuditDetail(audit.id);
    const inProfile = detail?.manual?.criteria?.some((item) => item.id === criterion.id);
    if (!inProfile) { sendError(res, 400, 'That criterion is not part of this audit profile.'); return; }
    const allowed = new Set(['not-reviewed', 'pass', 'fail', 'na']);
    if (!allowed.has(body.status)) { sendError(res, 400, 'Invalid review status'); return; }
    saveManualCheck(audit.id, criterion.id, body.status, String(body.note || '').slice(0, 4000));
    scheduleAuditSync(audit.id);
    sendJson(res, 200, { saved: true, criterionId: criterion.id, status: body.status });
    return;
  }

  const reportMatch = /^\/api\/audits\/([^/]+)\/report\.(html|json|csv|pdf)$/.exec(pathname);
  if (reportMatch && method === 'GET') {
    const detail = buildAuditDetail(reportMatch[1]);
    if (!detail) { sendError(res, 404, 'Audit not found'); return; }
    const format = reportMatch[2];
    const filename = reportFilename(detail, format === 'html' ? 'html' : format);
    if (format === 'json') {
      sendBuffer(res, 200, Buffer.from(buildReportJson(detail), 'utf8'), 'application/json; charset=utf-8', filename);
      return;
    }
    if (format === 'csv') {
      sendBuffer(res, 200, Buffer.from(buildReportCsv(detail), 'utf8'), 'text/csv; charset=utf-8', filename);
      return;
    }
    if (format === 'pdf') {
      const pdf = await buildReportPdf(detail);
      sendBuffer(res, 200, pdf, 'application/pdf', filename);
      return;
    }
    const html = buildReportHtml(detail);
    const disposition = url.searchParams.get('download') === '1' ? 'attachment' : 'inline';
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(html),
      'cache-control': 'no-store',
      'content-disposition': `${disposition}; filename="${filename}"`,
    });
    res.end(html);
    return;
  }

  const proposalMatch = /^\/api\/proposals\/([^/]+)$/.exec(pathname);
  if (proposalMatch && method === 'GET') {
    const proposal = getProposalDetail(proposalMatch[1]);
    if (!proposal) { sendError(res, 404, 'Proposal not found'); return; }
    sendJson(res, 200, { proposal });
    return;
  }

  const applyMatch = /^\/api\/proposals\/([^/]+)\/apply$/.exec(pathname);
  if (applyMatch && method === 'POST') {
    const proposal = requireProposal(res, applyMatch[1]);
    if (!proposal) return;
    if (proposal.status !== 'draft') {
      sendError(res, 409, `This proposal is already ${proposal.status}.`);
      return;
    }
    if (!proposal.patches?.length) {
      sendError(res, 400, 'This proposal contains guidance only; there are no source patches to apply.');
      return;
    }
    const body = await readJsonBody(req).catch(() => ({}));
    const result = await applyProposal(applyMatch[1], { acknowledgeReview: body?.acknowledgeReview === true });
    sendJson(res, 200, result);
    return;
  }

  const rejectMatch = /^\/api\/proposals\/([^/]+)\/reject$/.exec(pathname);
  if (rejectMatch && method === 'POST') {
    const existing = requireProposal(res, rejectMatch[1]);
    if (!existing) return;
    if (['verified', 'applied'].includes(existing.status)) {
      sendError(res, 409, 'This proposal has already been applied.');
      return;
    }
    const proposal = rejectProposal(rejectMatch[1]);
    sendJson(res, 200, { proposal });
    return;
  }

  const assignMatch = /^\/api\/proposals\/([^/]+)\/assign$/.exec(pathname);
  if (assignMatch && method === 'POST') {
    if (!requireProposal(res, assignMatch[1])) return;
    const body = await readJsonBody(req);
    const proposal = await assignProposalToBot(assignMatch[1], {
      skillIds: Array.isArray(body.skillIds) ? body.skillIds.map(String) : [],
    });
    sendJson(res, 200, { proposal });
    return;
  }

  const acceptMatch = /^\/api\/proposals\/([^/]+)\/accept$/.exec(pathname);
  if (acceptMatch && method === 'POST') {
    if (!requireProposal(res, acceptMatch[1])) return;
    const proposal = acceptProposal(acceptMatch[1]);
    sendJson(res, 200, { proposal });
    return;
  }

  const workspaceMatch = /^\/api\/audits\/([^/]+)\/agent\/workspace$/.exec(pathname);
  if (workspaceMatch && method === 'GET') {
    if (!requireAudit(res, workspaceMatch[1])) return;
    sendJson(res, 200, { workspace: getAgentWorkspace(workspaceMatch[1]) });
    return;
  }

  const fixAllMatch = /^\/api\/audits\/([^/]+)\/agent\/fix-all$/.exec(pathname);
  if (fixAllMatch && method === 'POST') {
    if (!requireAudit(res, fixAllMatch[1])) return;
    const body = await readJsonBody(req);
    const result = await applyAllFixes({
      auditId: fixAllMatch[1],
      skillIds: Array.isArray(body.skillIds) ? body.skillIds.map(String) : [],
      mode: body.mode === 'llm' || body.mode === 'local' ? body.mode : null,
    });
    sendJson(res, 200, result);
    return;
  }

  const rollbackMatch = /^\/api\/audits\/([^/]+)\/agent\/rollback$/.exec(pathname);
  if (rollbackMatch && method === 'POST') {
    if (!requireAudit(res, rollbackMatch[1])) return;
    const body = await readJsonBody(req);
    const proposalId = String(body.proposalId || '');
    if (!proposalId) { sendError(res, 400, 'proposalId is required'); return; }
    if (!requireProposal(res, proposalId)) return;
    const result = await rollbackProposal({
      auditId: rollbackMatch[1],
      proposalId,
    });
    sendJson(res, 200, result);
    return;
  }

  const draftMatch = /^\/api\/audits\/([^/]+)\/agent\/proposals$/.exec(pathname);
  if (draftMatch && method === 'POST') {
    if (!requireAudit(res, draftMatch[1])) return;
    const body = await readJsonBody(req);
    const findingIds = Array.isArray(body.findingIds) ? body.findingIds.map(String) : [];
    const proposal = await draftProposal({
      auditId: draftMatch[1],
      findingIds,
      preferLlm: body.useLlm === true ? true : body.useLlm === false ? false : null,
      skillIds: Array.isArray(body.skillIds) ? body.skillIds.map(String) : [],
      instructions: typeof body.instructions === 'string' ? body.instructions.slice(0, 4000) : '',
    });
    sendJson(res, 201, { proposal });
    return;
  }

  const chatMatch = /^\/api\/audits\/([^/]+)\/agent\/chat$/.exec(pathname);
  if (chatMatch && method === 'POST') {
    if (!requireAudit(res, chatMatch[1])) return;
    const body = await readJsonBody(req);
    const messages = Array.isArray(body.messages) ? body.messages.slice(-10) : [];
    const answer = await agentChat(chatMatch[1], messages, {
      skillIds: Array.isArray(body.skillIds) ? body.skillIds.map(String) : [],
      mode: body.mode === 'llm' || body.mode === 'local' ? body.mode : null,
    });
    sendJson(res, 200, answer);
    return;
  }

  if (pathname === '/api/settings/agent' && method === 'GET') {
    sendJson(res, 200, { config: getAgentConfig() });
    return;
  }
  if (pathname === '/api/settings/agent' && method === 'PUT') {
    const body = await readJsonBody(req);
    const config = saveAgentSettings(body);
    sendJson(res, 200, { config });
    return;
  }
  if (pathname === '/api/settings/agent/test' && method === 'POST') {
    const result = await testAgentConnection();
    sendJson(res, 200, result);
    return;
  }

  if (pathname === '/api/settings/account' && method === 'GET') {
    const account = { ...DEFAULT_ACCOUNT, ...(getSetting('account.profile', {}) || {}) };
    sendJson(res, 200, { account });
    return;
  }
  if (pathname === '/api/settings/account' && method === 'DELETE') {
    const account = { ...DEFAULT_ACCOUNT };
    setSetting('account.profile', account);
    sendJson(res, 200, { account });
    return;
  }
  if (pathname === '/api/settings/account' && method === 'PUT') {
    const body = await readJsonBody(req);
    const current = { ...DEFAULT_ACCOUNT, ...(getSetting('account.profile', {}) || {}) };
    const text = (value, fallback, max) => (value === undefined ? fallback : String(value || '').trim().slice(0, max));
    const paymentMethods = ['', 'card', 'invoice', 'purchase-order', 'other'];
    const account = {
      ...current,
      ownerName: text(body.ownerName, current.ownerName, 120),
      email: text(body.email, current.email, 200),
      phone: text(body.phone, current.phone, 60),
      paymentMethod: body.paymentMethod === undefined ? current.paymentMethod : (paymentMethods.includes(body.paymentMethod) ? body.paymentMethod : ''),
      paymentReference: text(body.paymentReference, current.paymentReference, 120),
      billingEmail: text(body.billingEmail, current.billingEmail, 200),
      username: text(body.username, current.username, 60),
      firstName: text(body.firstName, current.firstName, 80),
      lastName: text(body.lastName, current.lastName, 80),
      avatar: body.avatar === undefined ? current.avatar : sanitizeAvatar(body.avatar),
    };
    setSetting('account.profile', account);
    sendJson(res, 200, { account });
    return;
  }

  if (pathname === '/api/recipes' && method === 'GET') {
    const query = String(url.searchParams.get('q') || '').toLowerCase();
    const recipes = Object.entries(RECIPES).map(([ruleId, recipe]) => ({ ruleId, ...recipe }))
      .filter((r) => !query || `${r.title} ${r.category} ${r.summary}`.toLowerCase().includes(query));
    sendJson(res, 200, { recipes });
    return;
  }

  const recipeMatch = /^\/api\/recipes\/([^/]+)$/.exec(pathname);
  if (recipeMatch && method === 'GET') {
    if (!RECIPES[recipeMatch[1]]) { sendError(res, 404, 'Recipe not found'); return; }
    const recipe = getRecipe(recipeMatch[1]);
    sendJson(res, 200, { recipe: { ruleId: recipeMatch[1], ...recipe } });
    return;
  }

  if (pathname === '/api/ada' && method === 'GET') {
    sendJson(res, 200, getAdaStatus());
    return;
  }

  if (pathname === '/api/ada/search' && method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim();
    const limit = clampNumber(url.searchParams.get('limit'), 1, 40, 20);
    const chapterId = String(url.searchParams.get('chapter') || '').trim() || null;
    sendJson(res, 200, {
      query,
      chapterId,
      results: searchAda(query, { limit, chapterId }),
    });
    return;
  }

  if (pathname === '/api/ada/refresh' && method === 'POST') {
    try {
      const status = await refreshAdaStandards();
      sendJson(res, 200, { refreshed: true, ...status });
    } catch (error) {
      sendError(res, 502, `Could not refresh the ADA Standards: ${error.message}`);
    }
    return;
  }

  const adaChapterMatch = /^\/api\/ada\/chapters\/([^/]+)$/.exec(pathname);
  if (adaChapterMatch && method === 'GET') {
    const status = getAdaStatus();
    const chapter = status.chapters.find((item) => item.id === adaChapterMatch[1]);
    if (!chapter) { sendError(res, 404, 'ADA chapter not found'); return; }
    sendJson(res, 200, { chapter, sections: listAdaSections(chapter.id) });
    return;
  }

  const adaSectionMatch = /^\/api\/ada\/sections\/([^/]+)$/.exec(pathname);
  if (adaSectionMatch && method === 'GET') {
    const section = getAdaSection(adaSectionMatch[1]);
    if (!section) { sendError(res, 404, 'ADA section not found'); return; }
    sendJson(res, 200, { section });
    return;
  }

  if (pathname === '/api/system' && method === 'GET') {
    sendJson(res, 200, {
      version: APP_VERSION,
      node: process.version,
      axe: axeVersion,
      dataDir: DATA_DIR,
      root: ROOT,
      agent: getAgentConfig(),
      audits: listAudits(1).length,
    });
    return;
  }

  sendError(res, 404, 'API route not found');
}

function stripLargeOptions(options = {}) {
  const { html, ...rest } = options || {};
  return { ...rest, htmlLength: html ? String(html).length : undefined };
}

const MAX_HTML_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_FILES = 600;
const MAX_UPLOAD_FILE_BYTES = 16 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 20 * 1024 * 1024;

function uploadError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function normalizeUploadPath(value) {
  const raw = String(value || '').replaceAll('\\', '/').replace(/^\.\/+/, '');
  if (!raw || raw.includes('\0') || raw.length > 400 || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    throw uploadError('Invalid uploaded file path.');
  }
  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw uploadError('Invalid uploaded file path.');
  }
  return normalized;
}

function decodeUploadedFolderFiles(body) {
  if (!Array.isArray(body.files) || !body.files.length) throw uploadError('The uploaded folder is empty.');
  if (body.files.length > MAX_UPLOAD_FILES) {
    throw uploadError(`The uploaded folder contains too many files (${MAX_UPLOAD_FILES} limit).`, 413);
  }
  const seen = new Set();
  const files = [];
  let total = 0;
  for (const item of body.files) {
    const rel = normalizeUploadPath(item?.path);
    if (seen.has(rel)) continue;
    const data = typeof item?.data === 'string' ? item.data : '';
    if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw uploadError(`Invalid file content for ${rel}.`);
    }
    const buffer = Buffer.from(data, 'base64');
    if (buffer.length > MAX_UPLOAD_FILE_BYTES) {
      throw uploadError(`The uploaded file ${rel} is too large (${MAX_UPLOAD_FILE_BYTES / (1024 * 1024)} MB limit).`, 413);
    }
    total += buffer.length;
    if (total > MAX_UPLOAD_TOTAL_BYTES) {
      throw uploadError(`The uploaded folder is too large (${MAX_UPLOAD_TOTAL_BYTES / (1024 * 1024)} MB limit).`, 413);
    }
    seen.add(rel);
    files.push({ rel, buffer });
  }
  return files;
}

function findUploadedEntry(files) {
  const html = files
    .map((file) => file.rel)
    .filter((rel) => /\.html?$/i.test(rel));
  if (!html.length) return null;
  const rootIndex = html.find((rel) => rel.toLowerCase() === 'index.html')
    || html.find((rel) => rel.toLowerCase() === 'index.htm');
  if (rootIndex) return rootIndex;
  return html.sort((a, b) => (a.split('/').length - b.split('/').length) || a.localeCompare(b))[0];
}

async function createAuditFromRequest(body, userId = null) {
  const sourceType = String(body.sourceType || '').toLowerCase();
  const profile = getProfile(String(body.profile || body.standard || 'wcag22aa'), String(body.standard || 'wcag22aa'));
  const standard = profile.technicalStandard;
  const maxPages = clampNumber(body.maxPages, 1, 25, body.crawl ? 5 : 1);
  const allViewports = ['desktop', 'tablet', 'mobile'];
  const requestedViewports = Array.isArray(body.viewports)
    ? [...new Set(body.viewports.map(String).filter((v) => allViewports.includes(v)))]
    : [];
  const viewports = requestedViewports.length ? requestedViewports : allViewports;
  if (!viewports.includes('desktop')) viewports.unshift('desktop');
  const includeBestPractices = body.includeBestPractices !== false;
  const crawl = Boolean(body.crawl) || maxPages > 1;
  const requestedEngines = Array.isArray(body.engines) ? body.engines.map(String) : [];
  const engines = ['chromium', ...new Set(requestedEngines.filter((engine) => BROWSER_ENGINES[engine] && engine !== 'chromium'))];
  const interactionStates = body.interactionStates !== false;
  const headed = body.headed === true || body.headed === 'true';
  const tools = sanitizeToolIds(body.tools);
  const id = uid('aud');

  if (!['url', 'folder', 'file', 'html'].includes(sourceType)) {
    throw withStatus(new Error('Choose a live URL, local folder, local HTML file, or pasted HTML.'), 400);
  }

  let source;
  let sourceRoot = null;
  let options = { maxPages, viewports, includeBestPractices, crawl, engines, interactionStates, headed, tools };

  if (sourceType === 'url') {
    source = await assertPublicHttpUrl(String(body.target || body.url || '').trim());
    if (body.agentSourceRoot) {
      const root = path.resolve(String(body.agentSourceRoot));
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        throw withStatus(new Error('The linked source folder does not exist.'), 400);
      }
      sourceRoot = root;
      options.agentSourceRoot = root;
    }
  } else if (sourceType === 'folder') {
    const uploaded = Array.isArray(body.files) ? decodeUploadedFolderFiles(body) : null;
    if (uploaded) {
      const entry = findUploadedEntry(uploaded);
      if (!entry) throw uploadError('The uploaded folder does not contain an index.html or other HTML file to audit.');
      sourceRoot = path.join(AUDIT_DATA_DIR, id, 'source');
      try {
        fs.mkdirSync(sourceRoot, { recursive: true });
        for (const file of uploaded) {
          const absolute = resolveInside(sourceRoot, ...file.rel.split('/'));
          fs.mkdirSync(path.dirname(absolute), { recursive: true });
          fs.writeFileSync(absolute, file.buffer);
        }
      } catch (error) {
        try { fs.rmSync(path.join(AUDIT_DATA_DIR, id), { recursive: true, force: true }); } catch { /* best effort */ }
        throw error;
      }
      source = sourceRoot;
      options = {
        ...options,
        entry,
        uploaded: true,
        originalName: String(body.originalName || body.projectName || 'Uploaded folder').slice(0, 160),
      };
    } else {
      source = path.resolve(String(body.target || '').trim());
      if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {
        throw withStatus(new Error('That folder does not exist on this machine.'), 400);
      }
      sourceRoot = source;
      if (body.entry) {
        const entry = String(body.entry).trim();
        const abs = path.resolve(source, entry);
        if (!abs.startsWith(source + path.sep) || !fs.existsSync(abs)) {
          throw withStatus(new Error('The entry file does not exist inside that folder.'), 400);
        }
        options.entry = entry;
      }
    }
  } else if (sourceType === 'file') {
    source = path.resolve(String(body.target || '').trim());
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
      throw withStatus(new Error('That file does not exist on this machine.'), 400);
    }
    if (!/\.html?$/i.test(source)) {
      throw withStatus(new Error('Choose an .html or .htm file, or select a folder.'), 400);
    }
    sourceRoot = path.dirname(source);
    options.entry = path.basename(source);
  } else {
    const html = String(body.target || body.html || '');
    if (!html.trim()) throw withStatus(new Error('Paste some HTML first.'), 400);
    if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
      throw withStatus(new Error(`The HTML file is too large (${MAX_HTML_BYTES / (1024 * 1024)} MB limit).`), 413);
    }
    source = 'Pasted HTML';
    sourceRoot = path.join(AUDIT_DATA_DIR, id, 'source');
    fs.mkdirSync(sourceRoot, { recursive: true });
    fs.writeFileSync(path.join(sourceRoot, 'index.html'), html, 'utf8');
    options = {
      ...options,
      entry: 'index.html',
      pasted: true,
      htmlLength: Buffer.byteLength(html, 'utf8'),
      projectKey: body.projectKey ? String(body.projectKey).slice(0, 80) : uid('proj'),
      ...(body.uploaded === true ? {
        uploaded: true,
        originalName: String(body.originalName || body.projectName || 'Uploaded HTML').slice(0, 160),
      } : {}),
    };
  }

  if (body.uploaded === true && !options.uploaded) {
    options = {
      ...options,
      uploaded: true,
      originalName: String(body.originalName || deriveProjectName(sourceType, source)).slice(0, 160),
    };
  }

  const audit = createAuditRecord({
    id,
    userId,
    sourceType,
    source,
    sourceRoot,
    projectName: body.projectName ? String(body.projectName).trim().slice(0, 120) : deriveProjectName(sourceType, source),
    standard,
    profile: profile.id,
    options,
    status: 'queued',
  });
  try { syncProjectForAudit(audit.id); } catch { /* project snapshots are best-effort */ }
  return audit;
}

function withStatus(error, statusCode) {
  error.statusCode = statusCode;
  return error;
}

async function snapshotAuditIfNeeded(audit) {
  if (!audit || audit.source_type !== 'url' || audit.status !== 'complete' || audit.source_root) return audit;
  try {
    const root = await ensureUrlAuditSnapshot(audit);
    if (!root) return audit;
    try {
      syncProjectForAudit(audit.id);
      if (!audit.verificationOf) syncProjectPageFiles(audit.id);
    } catch { /* project folder sync is best-effort */ }
    return getAudit(audit.id) || { ...audit, source_root: root };
  } catch {
    return audit;
  }
}

function requireAudit(res, id) {
  const audit = getAudit(id);
  if (!audit) { sendError(res, 404, 'Audit not found'); return null; }
  return audit;
}

function requireProposal(res, id) {
  const proposal = getProposal(id);
  if (!proposal) { sendError(res, 404, 'Proposal not found'); return null; }
  return proposal;
}

function serveEvidence(req, res, relative) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { sendError(res, 405, 'Method not allowed'); return; }
  let file;
  try {
    file = resolveInside(AUDIT_DATA_DIR, relative);
  } catch {
    sendError(res, 400, 'Invalid evidence path');
    return;
  }
  let stat;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (!stat?.isFile()) { sendError(res, 404, 'Evidence not found'); return; }
  res.writeHead(200, {
    'content-type': mimeType(file),
    'content-length': stat.size,
    'cache-control': 'private, max-age=3600',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

function servePublic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { sendError(res, 405, 'Method not allowed'); return; }
  let relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let file;
  try {
    file = resolveInside(PUBLIC_DIR, relative);
  } catch {
    sendError(res, 400, 'Invalid path');
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    // Support the app's hash router; unknown paths get the shell.
    file = path.join(PUBLIC_DIR, 'index.html');
    if (!fs.existsSync(file)) {
      sendText(res, 404, 'WCAG Tool UI is not installed. Run npm start from the project folder.');
      return;
    }
  }
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'content-type': mimeType(file),
    'content-length': stat.size,
    'cache-control': 'no-store',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

function sendBuffer(res, status, buffer, contentType, filename) {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': buffer.length,
    'cache-control': 'no-store',
    'content-disposition': `attachment; filename="${safeFilename(filename)}"`,
  });
  res.end(buffer);
}

server.listen(PORT, HOST, () => {
  console.log(`\n  WCAG Tool  ·  http://${HOST}:${PORT}\n  Local accessibility audit workbench. Press Ctrl+C to stop.\n`);
  setTimeout(() => {
    try { syncAllProjects(); } catch { /* project backfill is best-effort */ }
  }, 750);
  startCloudSync();
  if (process.env.npm_lifecycle_event === 'dev') {
    console.warn('  Dev mode: a source change restarts the server and cancels any running audits. Use npm start for real scans.\n');
  }
});

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
