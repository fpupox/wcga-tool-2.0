import fs from 'node:fs';
import path from 'node:path';
import { AUDIT_DATA_DIR, BACKUP_DIR } from './config.js';
import {
  appendEvent, getAudit, getEvents, getFindings, getPages, insertFinding, insertNode,
  insertPage, updateAudit,
} from './db.js';
import {
  BROWSER_ENGINES, buildAxeFindings, captureEvidence, getAxeCoverage, launchBrowser, loadPage,
  newPage, resolveNodeEvidence, runAxe, summarizeAxe, collectLinks,
} from './browser.js';
import {
  buildNetworkFinding, collectInspectionSnapshot, collectTypography, countVisibleDialogs, discoverInteractionTargets,
  readInteractionState, runAccessibilityTreeChecks, runDomChecks, runReflowCheck,
} from './checks.js';
import { criteriaForStandard } from './wcag.js';
import { uniqueCrossEngineFindings } from './cross-engine.js';
import { getProfile } from './profiles.js';
import { clampNumber, isPathInside, now, parseJson, uid } from './util.js';

export const jobs = new Map();

const STANDARD_LABELS = {
  wcag20aa: 'WCAG 2.0 A/AA',
  wcag21aa: 'WCAG 2.1 AA',
  wcag22aa: 'WCAG 2.2 AA',
};

const SEVERITY_ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3, review: 4 };
const EXTRA_ENGINES = ['firefox', 'webkit'];

function normalizeExtraEngines(value) {
  const requested = Array.isArray(value) ? value.map(String) : [];
  return [...new Set(requested)].filter((engine) => EXTRA_ENGINES.includes(engine));
}

export function startAudit(audit, { verification = false } = {}) {
  jobs.set(audit.id, {
    status: audit.status || 'queued',
    percent: 0,
    step: 'Queued',
    message: 'Waiting to start',
    startedAt: now(),
    verification,
  });
  runAuditJob(audit, { verification })
    .then(() => { /* status persisted by the runner */ })
    .catch((error) => {
      const message = error?.message || String(error);
      jobs.set(audit.id, { ...(jobs.get(audit.id) || {}), status: 'failed', percent: 100, step: 'Failed', message });
      try {
        updateAudit(audit.id, { status: 'failed', error: message, progress_json: JSON.stringify([]) });
        appendEvent(audit.id, message, 'error');
      } catch { /* database may be unavailable */ }
    });
  return audit;
}

export function getJob(auditId) {
  return jobs.get(auditId) || null;
}

function setProgress(auditId, percent, step, message, level = 'info') {
  const job = jobs.get(auditId);
  if (job) jobs.set(auditId, { ...job, percent: Math.max(job.percent || 0, percent), step, message, status: 'running' });
  try { appendEvent(auditId, message, level); } catch { /* ignore */ }
}

async function prepareSource(audit) {
  const opts = audit.options || {};
  if (audit.source_type === 'url') {
    let sourceRoot = opts.agentSourceRoot ? path.resolve(opts.agentSourceRoot) : null;
    if (sourceRoot && !fs.existsSync(sourceRoot)) sourceRoot = null;
    return {
      entryUrl: audit.source,
      sourceRoot,
      close: async () => {},
    };
  }

  let root;
  let entryFile;
  if (audit.source_type === 'html') {
    root = path.join(AUDIT_DATA_DIR, audit.id, 'source');
    fs.mkdirSync(root, { recursive: true });
    entryFile = path.join(root, 'index.html');
    if (!fs.existsSync(entryFile)) {
      const html = typeof opts.html === 'string' && opts.html.trim()
        ? opts.html
        : '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pasted page</title></head><body><p>No HTML supplied.</p></body></html>';
      fs.writeFileSync(entryFile, html, 'utf8');
    }
  } else {
    const resolved = path.resolve(audit.source);
    const stat = fs.statSync(resolved);
    if (audit.source_type === 'file' || stat.isFile()) {
      root = path.dirname(resolved);
      entryFile = resolved;
    } else {
      root = resolved;
      entryFile = findEntryFile(root, opts.entry);
      if (!entryFile) throw new Error('No HTML entry file found. Add an index.html or specify an entry path.');
    }
  }

  const server = await createStaticServerFor(root);
  const relative = path.relative(root, entryFile).replaceAll('\\', '/');
  const entryUrl = `${server.url}/${relative.split('/').map(encodeURIComponent).join('/')}`;
  return {
    entryUrl,
    sourceRoot: root,
    staticServer: server,
    close: async () => server.close(),
  };
}

async function createStaticServerFor(root) {
  const { createStaticServer } = await import('./static-server.js');
  return createStaticServer(root, { spaFallback: true });
}

function findEntryFile(root, configured) {
  if (configured) {
    const candidate = path.resolve(root, configured);
    if (isPathInside(root, candidate) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    throw new Error('The configured entry path does not exist inside the selected folder.');
  }
  for (const name of ['index.html', 'index.htm', 'Index.html']) {
    const p = path.join(root, name);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  const queue = [{ dir: root, depth: 0 }];
  const found = [];
  while (queue.length && found.length < 20) {
    const { dir, depth } = queue.shift();
    if (depth > 2) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push({ dir: p, depth: depth + 1 });
      else if (/\.html?$/i.test(entry.name)) found.push(p);
    }
  }
  return found.sort()[0] || null;
}

async function runAuditJob(audit, { verification = false } = {}) {
  const started = now();
  updateAudit(audit.id, { status: 'running', error: null });
  setProgress(audit.id, 2, 'Preparing', 'Preparing the audit target');

  const options = audit.options || {};
  const extraEngines = normalizeExtraEngines(options.engines);
  let source = null;
  let browser = null;
  try {
    source = await prepareSource(audit);
    updateAudit(audit.id, { base_url: source.entryUrl, source_root: source.sourceRoot || null });
    setProgress(audit.id, 6, 'Launching Chromium', options.headed ? 'Launching Chromium with a visible browser window' : 'Launching headless Chromium');
    browser = await launchBrowser({ headless: options.headed !== true });
    const standard = audit.standard || 'wcag22aa';
    const coverage = getAxeCoverage(standard);
    const maxPages = clampNumber(options.maxPages, 1, 25, 1);
    const viewports = Array.isArray(options.viewports) && options.viewports.length ? options.viewports : ['desktop'];
    const includeBestPractices = options.includeBestPractices !== false;
    const crawl = options.crawl === true && maxPages > 1;
    const interactionStates = options.interactionStates !== false;

    const queue = [source.entryUrl];
    const seen = new Set(queue);
    const scannedUrls = [];
    const failedPages = [];
    const skippedPages = [];
    const pageRows = [];
    const allFindings = [];
    let capturedSourceHtml = '';

    while (queue.length && scannedUrls.length < maxPages) {
      const url = queue.shift();
      const pageNumber = scannedUrls.length + 1;
      setProgress(audit.id, 12 + Math.min(58, (pageNumber - 1) / maxPages * 58), 'Scanning', `Scanning page ${pageNumber}: ${url}`);
      try {
        const scanned = await scanPage({
          browser, audit, url, standard, coverage, includeBestPractices,
          viewports, interactionStates: verification ? false : interactionStates,
          verification,
        });
        scannedUrls.push(url);
        if (!capturedSourceHtml && scanned.sourceHtml) capturedSourceHtml = scanned.sourceHtml;
        pageRows.push(...scanned.pageRows);
        allFindings.push(...scanned.findings);
        setProgress(
          audit.id,
          12 + Math.min(58, pageNumber / maxPages * 58),
          'Scanned',
          `${scanned.title || url} — ${scanned.findings.length} issue${scanned.findings.length === 1 ? '' : 's'} across ${scanned.pageRows.length} page view${scanned.pageRows.length === 1 ? '' : 's'}`,
        );

        if (crawl && scannedUrls.length < maxPages) {
          pruneQueue(queue, seen, scanned.links, maxPages, scannedUrls.length);
        }
      } catch (error) {
        if (error.accessDenied) {
          // Access-denied pages (401/403) are not public audit targets. Skip
          // them instead of producing misleading findings for a login wall or
          // forbidden error document. If the seed itself is denied, stop with
          // a clear explanation because there is nothing public to audit.
          if (!scannedUrls.length) {
            throw new Error(`The target returned HTTP ${error.statusCode} (access denied). It was not audited because the page is not publicly accessible.`);
          }
          skippedPages.push({ url, status: error.statusCode, message: error.message });
          appendEvent(audit.id, `Skipped ${url}: HTTP ${error.statusCode} access denied (page is not publicly accessible).`, 'info');
          continue;
        }
        failedPages.push({ url, error: error.message });
        appendEvent(audit.id, `Could not scan ${url}: ${error.message}`, 'error');
      }
    }

    if (!scannedUrls.length) {
      throw new Error(failedPages[0]?.error || 'No pages could be scanned.');
    }

    // Every project, including web-fetched URL audits, gets a local editable
    // copy of the complete audited page. The project folder then stores both the
    // audited snapshot and a repository-ready solutions output file.
    if (audit.source_type === 'url' && !audit.source_root && capturedSourceHtml.trim()) {
      try {
        const { saveAuditSourceSnapshot } = await import('./project-store.js');
        const markup = /^\s*<!doctype/i.test(capturedSourceHtml)
          ? capturedSourceHtml
          : `<!DOCTYPE html>\n${capturedSourceHtml}`;
        audit.source_root = saveAuditSourceSnapshot(audit.id, markup);
      } catch (error) {
        appendEvent(audit.id, `Could not archive the audited page locally: ${error.message}`, 'warn');
      }
    }

    const engineResults = await runCrossEngineValidation({
      audit, source, standard, includeBestPractices, extraEngines,
      pages: pageRows, findings: allFindings,
    });

    setProgress(audit.id, 80, 'Building review', 'Summarizing findings and coverage');
    const summary = buildSummary({
      audit, pages: pageRows, findings: allFindings, standard, coverage,
      started, scannedUrls, failedPages, skippedPages, engines: engineResults,
    });
    updateAudit(audit.id, {
      status: 'complete',
      summary_json: JSON.stringify(summary),
      progress_json: JSON.stringify([]),
      error: failedPages.length ? `${failedPages.length} page(s) could not be scanned` : null,
    });
    setProgress(audit.id, 100, 'Complete', `Audit complete — ${summary.findingsTotal} findings across ${summary.pageViewCount || summary.pageCount} page view${(summary.pageViewCount || summary.pageCount) === 1 ? '' : 's'}`);

    try {
      const { syncProjectForAudit, syncProjectPageFiles } = await import('./project-store.js');
      syncProjectForAudit(audit.id);
      if (!verification) syncProjectPageFiles(audit.id);
    } catch (error) {
      appendEvent(audit.id, `Project snapshot failed: ${error.message}`, 'error');
    }

    try {
      const { finalizeVerificationForAudit } = await import('./verification.js');
      finalizeVerificationForAudit(audit.id);
    } catch (error) {
      appendEvent(audit.id, `Verification bookkeeping failed: ${error.message}`, 'error');
    }

    try {
      const { scheduleAuditSync } = await import('./cloud-sync.js');
      scheduleAuditSync(audit.id);
      if (audit.verification_of) scheduleAuditSync(audit.verification_of);
    } catch { /* cloud mirroring is best-effort */ }

    const finalJob = jobs.get(audit.id);
    if (finalJob) jobs.set(audit.id, { ...finalJob, status: 'complete', percent: 100, step: 'Complete' });
  } catch (error) {
    updateAudit(audit.id, { status: 'failed', error: error.message });
    appendEvent(audit.id, error.message, 'error');
    const job = jobs.get(audit.id);
    if (job) jobs.set(audit.id, { ...job, status: 'failed', percent: 100, step: 'Failed', message: error.message });
    if (verification) {
      try {
        const { failVerificationForAudit } = await import('./verification.js');
        failVerificationForAudit(audit.id, error.message);
      } catch { /* keep the proposal in review */ }
    }
    try {
      const { scheduleAuditSync } = await import('./cloud-sync.js');
      scheduleAuditSync(audit.id);
    } catch { /* cloud mirroring is best-effort */ }
    throw error;
  } finally {
    await browser?.close().catch(() => {});
    await source?.close?.().catch(() => {});
  }
}

function pruneQueue(queue, seen, links, maxPages, scannedCount) {
  for (const link of links) {
    if (seen.has(link)) continue;
    if (seen.size >= maxPages + 10) break;
    seen.add(link);
    if (queue.length + scannedCount < maxPages) queue.push(link);
  }
}

async function scanPage({ browser, audit, url, standard, coverage, includeBestPractices, viewports, interactionStates = true, verification = false }) {
  const { context, page } = await newPage(browser, { viewport: { width: 1440, height: 900 } });
  const pageRows = [];
  const findings = [];
  let links = [];
  const network = { failed: [], errors: [] };
  const seenNetwork = new Set();
  page.on('requestfailed', (request) => {
    if (request.resourceType() === 'websocket') return;
    const value = request.url();
    if (seenNetwork.has(value)) return;
    seenNetwork.add(value);
    network.failed.push({ url: value, type: request.resourceType(), error: request.failure()?.errorText || 'request failed' });
  });
  page.on('response', (response) => {
    if (response.status() < 400) return;
    let pathname = '';
    try { pathname = new URL(response.url()).pathname; } catch { /* keep the full URL */ }
    if (/\/favicon\.ico$/i.test(pathname)) return;
    const value = response.url();
    if (seenNetwork.has(value)) return;
    seenNetwork.add(value);
    network.errors.push({ url: value, type: response.request().resourceType(), status: response.status() });
  });
  try {
    const response = await loadPage(page, url);
    const responseStatus = response?.status() || 0;
    if (responseStatus === 401 || responseStatus === 403) {
      const error = new Error(`HTTP ${responseStatus} ${responseStatus === 401 ? 'Unauthorized' : 'Forbidden'} — access denied`);
      error.accessDenied = true;
      error.statusCode = responseStatus;
      throw error;
    }
    let sourceHtml = '';
    if (audit.source_type === 'url') {
      try { sourceHtml = await response?.text?.() || ''; } catch { sourceHtml = ''; }
      if (!sourceHtml.trim()) {
        try { sourceHtml = await page.content(); } catch { sourceHtml = ''; }
      }
    }
    const title = await page.title().catch(() => '');
    const linksCollected = await collectLinks(page, page.url()).catch(() => []);
    links = linksCollected;
    const finalUrl = page.url();

    const viewportEntries = ['desktop', 'tablet', 'mobile'].filter((name) => viewports.includes(name));
    if (!viewportEntries.length) viewportEntries.push('desktop');

    for (const viewportName of viewportEntries) {
      const pageId = uid('pg');
      const viewportSize = viewportName === 'mobile'
        ? { width: 390, height: 844 }
        : viewportName === 'tablet'
          ? { width: 834, height: 1112 }
          : { width: 1440, height: 900 };
      await page.setViewportSize(viewportSize);
      await page.waitForTimeout(150);

      const pageFindings = [];
      const meta = { finalUrl, requestedUrl: url, viewport: viewportName };
      let axeSummary = null;

      try {
        const results = await runAxe(page, { standard, includeBestPractices });
        axeSummary = summarizeAxe(results);
        pageFindings.push(...buildAxeFindings(results, pageId));
      } catch (error) {
        meta.axeError = error.message;
        appendEvent(audit.id, `axe-core failed on ${url} (${viewportName}): ${error.message}`, 'error');
      }

      try {
        pageFindings.push(...await runDomChecks(page, pageId, { profile: audit.profile }));
      } catch (error) {
        meta.customError = error.message;
      }

      try {
        const ax = await runAccessibilityTreeChecks(page, pageId);
        if (ax?.error) meta.a11yTreeError = ax.error;
        else if (ax) {
          if (ax.finding) pageFindings.push(ax.finding);
          meta.a11yTree = { checked: ax.checked, flagged: ax.flagged };
        }
      } catch (error) {
        meta.a11yTreeError = error.message;
      }

      if (!verification) {
        try {
          meta.typography = await collectTypography(page);
        } catch { /* typography review is best-effort */ }
        try {
          meta.inspection = await collectInspectionSnapshot(page);
        } catch { /* inspect-tool inventory is best-effort */ }
      }

      if (viewportName === 'desktop') {
        meta.network = {
          count: network.failed.length + network.errors.length,
          failed: network.failed.length,
          errors: network.errors.length,
        };
        const networkFinding = buildNetworkFinding(pageId, network);
        if (networkFinding) pageFindings.push(networkFinding);
        const reflow = await runReflowCheck(browser, url, pageId);
        if (reflow) pageFindings.push(reflow);
      }

      const unique = dedupeFindings(pageFindings);
      for (const finding of unique) finding.auditId = audit.id;
      // Verification only needs the re-scanned rules and node counts. Avoid
      // full-page screenshots, per-node crops and interaction replays so a
      // targeted fix check returns in seconds instead of minutes on large HTML.
      const evidence = verification
        ? { width: viewportSize.width, height: viewportSize.height, screenshot: null, annotatedScreenshot: null }
        : (await resolveNodeEvidence(page, unique), await captureEvidence(page, {
          auditId: audit.id, pageId, findings: unique, viewportName,
        }));

      meta.axe = axeSummary;
      meta.customChecks = unique.filter((f) => f.layer === 'custom').map((f) => f.ruleId);
      meta.coverage = coverage.standardCriteria;
      meta.scannedAt = now();

      insertPage({
        id: pageId, auditId: audit.id, url: finalUrl, route: safeRoute(finalUrl),
        title, viewport: viewportName, width: evidence.width, height: evidence.height,
        screenshot: evidence.screenshot, annotatedScreenshot: evidence.annotatedScreenshot, meta,
      });

      for (const finding of unique) {
        finding.pageId = pageId;
        finding.auditId = audit.id;
        insertFinding(finding);
        for (const node of finding.nodes || []) {
          node.findingId = finding.id;
          node.pageId = pageId;
          insertNode(node);
        }
      }

      pageRows.push({
        id: pageId, url: finalUrl, title, viewport: viewportName,
        screenshot: evidence.screenshot, annotatedScreenshot: evidence.annotatedScreenshot,
        width: evidence.width, height: evidence.height, meta,
      });
      findings.push(...unique);

      if (viewportName === 'desktop' && interactionStates) {
        const stateScan = await scanInteractionStates({
          page, audit, url, standard, includeBestPractices, baseFindings: unique,
        });
        pageRows.push(...stateScan.rows);
        findings.push(...stateScan.findings);
      }
    }

    return { title, links, findings, pageRows, sourceHtml };
  } finally {
    await context.close().catch(() => {});
  }
}

/** Open closed menus, dialogs and disclosures, then scan each opened state as its own page view. */
async function scanInteractionStates({ page, audit, url, standard, includeBestPractices, baseFindings }) {
  const findings = [];
  const rows = [];
  let targets = [];
  try {
    targets = await discoverInteractionTargets(page, { limit: 3 });
  } catch {
    return { findings, rows };
  }

  const baseKeys = new Set();
  for (const finding of baseFindings) {
    for (const node of finding.nodes || []) baseKeys.add(`${finding.ruleId}|${node.selector}`);
  }

  for (const target of targets) {
    try {
      const beforeUrl = page.url();
      const dialogsBefore = await countVisibleDialogs(page).catch(() => 0);
      const locator = page.locator(target.selector).first();
      if (await locator.count() === 0) continue;
      await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      await locator.click({ timeout: 2500, noWaitAfter: true }).catch(() => {});
      await page.waitForTimeout(450);
      if (page.url() !== beforeUrl) {
        appendEvent(audit.id, `Skipped interaction “${target.label}” because it navigated away`, 'info');
        continue;
      }
      const state = await readInteractionState(page, target);
      const dialogsAfter = await countVisibleDialogs(page).catch(() => 0);
      const opened = state.expanded || state.detailsOpen || dialogsAfter > dialogsBefore;
      if (!opened) {
        appendEvent(audit.id, `Interaction “${target.label}” did not reveal new content`, 'info');
        continue;
      }

      const pageId = uid('pg');
      const stateFindings = [];
      const meta = {
        finalUrl: page.url(), requestedUrl: url, viewport: 'desktop',
        interaction: { selector: target.selector, label: target.label, kind: target.kind },
        scannedAt: now(),
      };
      try {
        const results = await runAxe(page, { standard, includeBestPractices });
        meta.axe = summarizeAxe(results);
        stateFindings.push(...buildAxeFindings(results, pageId));
      } catch (error) {
        appendEvent(audit.id, `axe-core failed in interaction “${target.label}”: ${error.message}`, 'error');
      }
      try {
        const ax = await runAccessibilityTreeChecks(page, pageId);
        if (ax?.error) meta.a11yTreeError = ax.error;
        else if (ax) {
          if (ax.finding) stateFindings.push(ax.finding);
          meta.a11yTree = { checked: ax.checked, flagged: ax.flagged };
        }
      } catch (error) {
        meta.a11yTreeError = error.message;
      }

      const unique = dedupeFindings(stateFindings)
        .map((finding) => ({
          ...finding,
          nodes: (finding.nodes || []).filter((node) => !baseKeys.has(`${finding.ruleId}|${node.selector}`)),
        }))
        .filter((finding) => (finding.nodes || []).length);
      for (const finding of unique) finding.auditId = audit.id;
      await resolveNodeEvidence(page, unique);
      const stateTitle = await page.title().catch(() => '');
      const evidence = await captureEvidence(page, {
        auditId: audit.id, pageId, findings: unique, viewportName: 'desktop',
      });
      insertPage({
        id: pageId, auditId: audit.id, url: page.url(), route: safeRoute(page.url()),
        title: stateTitle, viewport: 'desktop', width: evidence.width, height: evidence.height,
        screenshot: evidence.screenshot, annotatedScreenshot: evidence.annotatedScreenshot, meta,
      });
      for (const finding of unique) {
        finding.pageId = pageId;
        finding.auditId = audit.id;
        insertFinding(finding);
        for (const node of finding.nodes || []) {
          node.findingId = finding.id;
          node.pageId = pageId;
          insertNode(node);
        }
      }
      rows.push({
        id: pageId, url: page.url(), title: stateTitle, viewport: 'desktop',
        screenshot: evidence.screenshot, annotatedScreenshot: evidence.annotatedScreenshot,
        width: evidence.width, height: evidence.height, meta,
      });
      findings.push(...unique);
      appendEvent(audit.id, `Checked ${target.kind} “${target.label}” — ${unique.length} new issue${unique.length === 1 ? '' : 's'}`, 'info');
    } catch (error) {
      appendEvent(audit.id, `Interaction state “${target.label}” could not be checked: ${error.message}`, 'error');
    } finally {
      await page.keyboard.press('Escape').catch(() => {});
      await loadPage(page, url, { waitMs: 300 }).catch(() => {});
    }
  }
  return { findings, rows };
}

/** Optional cross-engine pass: report only rules the primary Chromium scan did not find. */
async function runCrossEngineValidation({ audit, source, standard, includeBestPractices, extraEngines, pages, findings }) {
  const results = [];
  if (!extraEngines.length) return results;
  const primaryPage = pages.find((row) => !row.meta?.interaction && row.meta?.finalUrl === source.entryUrl)
    || pages.find((row) => !row.meta?.interaction)
    || null;

  for (const engine of extraEngines) {
    const label = BROWSER_ENGINES[engine]?.label || engine;
    let browser = null;
    try {
      setProgress(audit.id, 78, `Checking ${label}`, `Running a cross-browser axe pass in ${label}`);
      browser = await launchBrowser({ engine, headless: true });
      const { context, page } = await newPage(browser, { viewport: { width: 1440, height: 900 } });
      try {
        await loadPage(page, source.entryUrl, { waitMs: 400 });
        const resultsAxe = await runAxe(page, { standard, includeBestPractices });
        const candidates = buildAxeFindings(resultsAxe, primaryPage?.id || 'cross');
        const unique = uniqueCrossEngineFindings(candidates, findings);
        if (primaryPage) {
          for (const finding of unique) {
            finding.auditId = audit.id;
            finding.pageId = primaryPage.id;
            finding.meta = { ...(finding.meta || {}), engine };
            insertFinding(finding);
            for (const node of finding.nodes || []) {
              node.findingId = finding.id;
              node.pageId = primaryPage.id;
              insertNode(node);
            }
            findings.push(finding);
          }
        }
        results.push({
          engine, label, status: 'checked', url: source.entryUrl,
          ruleMatches: (resultsAxe.violations || []).length,
          uniqueRules: unique.map((finding) => finding.ruleId),
        });
        appendEvent(audit.id, `${label} validation found ${unique.length} rule${unique.length === 1 ? '' : 's'} not seen in Chromium`, 'info');
      } finally {
        await context.close().catch(() => {});
      }
    } catch (error) {
      const unavailable = /Executable doesn't exist|not found|install|browserType\.launch/i.test(error.message);
      const status = unavailable ? 'unavailable' : 'error';
      const userMessage = unavailable
        ? error.message
        : 'The cross-browser check failed. See the server log for details.';
      console.error(`[cross-engine:${engine}]`, error);
      results.push({ engine, label, status, url: source.entryUrl, error: userMessage });
      appendEvent(audit.id, `${label} validation ${unavailable ? 'could not run' : 'failed'}: ${userMessage}`, 'error');
    } finally {
      await browser?.close().catch(() => {});
    }
  }
  return results;
}

function dedupeFindings(findings) {
  const seen = new Set();
  const out = [];
  for (const finding of findings) {
    const key = `${finding.ruleId}|${finding.layer}|${finding.nodes?.map((n) => n.selector).join('~')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
  }
  return out;
}

function safeRoute(url) {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch { return url; }
}

function buildSummary({ audit, pages, findings, standard, coverage, started, scannedUrls, failedPages, skippedPages = [], engines = [] }) {
  const profile = getProfile(audit.profile, standard);
  const interactionStates = pages.filter((page) => page.meta?.interaction).length;
  const networkIssueCount = pages.reduce((total, page) => total + (page.meta?.network?.count || 0), 0);
  const severity = { critical: 0, serious: 0, moderate: 0, minor: 0, review: 0 };
  let nodeTotal = 0;
  const ruleMap = new Map();
  for (const finding of findings) {
    severity[finding.severity] = (severity[finding.severity] || 0) + 1;
    nodeTotal += finding.nodes?.length || 0;
    const key = `${finding.ruleId}|${finding.layer}|${finding.severity}`;
    if (!ruleMap.has(key)) {
      ruleMap.set(key, {
        ruleId: finding.ruleId, title: finding.title, severity: finding.severity,
        layer: finding.layer, count: 0, nodes: 0, pages: new Set(), wcag: finding.wcag || [],
      });
    }
    const entry = ruleMap.get(key);
    entry.count += 1;
    entry.nodes += finding.nodes?.length || 0;
    entry.pages.add(finding.pageId);
  }
  const topRules = [...ruleMap.values()]
    .map((r) => ({ ...r, pageCount: r.pages.size, pages: undefined }))
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || b.nodes - a.nodes)
    .slice(0, 8);

  const criteria = criteriaForStandard(standard);
  const covered = new Set(coverage.standardCriteria || []);
  const failedCriteria = new Set();
  for (const finding of findings) {
    for (const sc of finding.wcag || []) {
      if (['critical', 'serious', 'moderate', 'minor'].includes(finding.severity)) failedCriteria.add(sc);
    }
  }

  return {
    standard,
    standardLabel: STANDARD_LABELS[standard] || standard,
    profile: profile.id,
    profileLabel: profile.label,
    technicalStandard: profile.technicalStandard,
    technicalLabel: profile.technicalLabel,
    legalReference: profile.legalReference,
    legalCitation: profile.legalCitation,
    scope: profile.scope,
    disclaimer: profile.disclaimer,
    pageCount: new Set(pages.map((p) => p.url)).size,
    pageViewCount: pages.length,
    interactionStates,
    networkIssueCount,
    engines,
    scannedUrls,
    failedPages,
    skippedPages,
    skippedAccessDenied: skippedPages.length,
    findingsTotal: findings.length,
    confirmedFindings: findings.filter((f) => f.severity !== 'review').length,
    reviewFindings: findings.filter((f) => f.severity === 'review').length,
    bestPracticeFindings: findings.filter((f) => f.layer === 'best-practice').length,
    severity,
    nodeTotal,
    topRules,
    coverage: {
      rulesRun: coverage.rules?.length || 0,
      criteriaCovered: [...covered].filter((id) => criteria.some((c) => c.id === id)),
      criteriaFailed: [...failedCriteria],
      criteriaTotal: criteria.length,
      manualRemaining: criteria.length - [...covered].filter((id) => criteria.some((c) => c.id === id)).length,
    },
    startedAt: started,
    completedAt: now(),
    durationMs: now() - started,
    agentReady: Boolean(audit.source_root || audit.source_type !== 'url'),
  };
}

export function auditStatusPayload(auditId) {
  const job = jobs.get(auditId);
  const audit = getAudit(auditId);
  if (!audit) return null;
  const events = getEvents(auditId, 80).map((e) => ({ time: e.time, level: e.level, message: e.message }));
  return {
    id: audit.id,
    status: job?.status || audit.status,
    percent: job?.percent ?? (audit.status === 'complete' ? 100 : 0),
    step: job?.step || audit.status,
    message: job?.message || audit.error || '',
    error: audit.error,
    events,
    summary: audit.summary,
    startedAt: job?.startedAt || audit.created_at,
  };
}
