import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AUDIT_DATA_DIR, BACKUP_DIR, PROJECTS_DIR } from './config.js';
import {
  appendEvent, getAudit, getAuditOutcome, getFindingSolutionHistory, getFindingSolutions, getFindings, getManualChecks,
  getPages, getProposals, listAudits, updateAudit,
} from './db.js';
import { slugify } from './util.js';
import { createZip } from './zip.js';

const PROJECT_FILE = 'project.json';

function canonicalUrl(value) {
  try {
    const url = new URL(String(value || ''));
    url.hash = '';
    url.search = '';
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    return `url:${url.origin.toLowerCase()}${pathname}`;
  } catch {
    return `url:${String(value || '').toLowerCase()}`;
  }
}

export function projectKeyForAudit(audit, seen = new Set()) {
  if (!audit) return '';
  if (audit.verificationOf && !seen.has(audit.id)) {
    seen.add(audit.id);
    const parent = getAudit(audit.verificationOf);
    if (parent) return projectKeyForAudit(parent, seen);
  }
  if (audit.source_type === 'url') return canonicalUrl(audit.source);
  if (audit.source_type === 'html') return `html:${audit.options?.projectKey || audit.id}`;
  return `${audit.source_type}:${String(audit.source || '').toLowerCase()}`;
}

export function rootAuditFor(audit) {
  let current = audit;
  const seen = new Set();
  while (current?.verificationOf && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = getAudit(current.verificationOf);
    if (!parent) break;
    current = parent;
  }
  return current;
}

function projectDisplayName(audit) {
  return String(audit.projectName || audit.project_name || 'Project').trim() || 'Project';
}

function projectHash(key) {
  return crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 8);
}

function readProject(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, PROJECT_FILE), 'utf8'));
  } catch {
    return null;
  }
}

function writeProject(folder, project) {
  const file = path.join(folder, PROJECT_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(project, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function findProjectFolder(key) {
  if (!fs.existsSync(PROJECTS_DIR)) return null;
  for (const entry of fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(PROJECTS_DIR, entry.name);
    const project = readProject(folder);
    if (project?.key === key) return folder;
  }
  return null;
}

function ensureProjectFolder(audit) {
  const key = projectKeyForAudit(audit);
  const existing = findProjectFolder(key);
  if (existing) return existing;
  const base = slugify(projectDisplayName(audit)) || 'project';
  let folder = path.join(PROJECTS_DIR, `${base}-${projectHash(key)}`);
  if (fs.existsSync(folder)) folder = path.join(PROJECTS_DIR, `${base}-${projectHash(key)}-${Date.now()}`);
  fs.mkdirSync(path.join(folder, 'source'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'audits'), { recursive: true });
  return folder;
}

function entryFileFor(audit) {
  if (!audit?.source_root) return null;
  const root = path.resolve(audit.source_root);
  if (!fs.existsSync(root)) return null;
  const candidates = [];
  if (audit.options?.entry) candidates.push(path.resolve(root, audit.options.entry));
  if (audit.source_type === 'file') candidates.push(path.resolve(audit.source));
  candidates.push(path.join(root, 'index.html'), path.join(root, 'index.htm'));
  for (const candidate of candidates) {
    if (!candidate.startsWith(root + path.sep)) continue;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function versionFileName(sourceFile, version) {
  const ext = path.extname(sourceFile);
  const base = path.basename(sourceFile, ext);
  return `${base}.${version}${ext}`;
}

function auditSnapshot(audit, projectKey) {
  const { html, ...options } = audit.options || {};
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    projectKey,
    audit: {
      id: audit.id,
      projectName: projectDisplayName(audit),
      sourceType: audit.source_type,
      source: audit.source_type === 'html' ? 'Pasted HTML' : audit.source,
      sourceRoot: audit.source_root || null,
      baseUrl: audit.base_url || null,
      standard: audit.standard,
      profile: audit.profile || null,
      status: audit.status,
      createdAt: audit.created_at,
      options: { ...options, htmlLength: html ? String(html).length : undefined },
      summary: audit.summary || null,
    },
    pages: getPages(audit.id),
    findings: getFindings(audit.id),
    manual: getManualChecks(audit.id),
    proposals: getProposals(audit.id),
  };
}

function walkFiles(root, base = root, out = []) {
  if (!fs.existsSync(root)) return out;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) walkFiles(abs, base, out);
    else if (entry.isFile()) out.push({ abs, rel: path.relative(base, abs).replaceAll('\\', '/') });
  }
  return out;
}

function syncAudit(folder, project, audit, audits) {
  const existingAudit = project.audits.find((item) => item.id === audit.id);
  const snapshotRel = `audits/${audit.id}.json`;
  fs.writeFileSync(
    path.join(folder, snapshotRel),
    JSON.stringify(auditSnapshot(audit, project.key), null, 2),
    'utf8',
  );
  const entry = {
    id: audit.id,
    standard: audit.standard,
    profile: audit.profile || null,
    status: audit.status,
    createdAt: audit.created_at,
    completedAt: audit.summary?.completedAt || null,
    findingsTotal: audit.summary?.findingsTotal ?? null,
    profileLabel: audit.summary?.profileLabel || null,
    tools: Array.isArray(audit.options?.tools) ? audit.options.tools : null,
    snapshot: snapshotRel,
    dataFolder: path.join(AUDIT_DATA_DIR, audit.id),
    verificationOf: audit.verificationOf || null,
  };
  if (existingAudit) Object.assign(existingAudit, entry);
  else project.audits.push(entry);

  if (audit.verificationOf || project.sourceVersions.some((item) => item.auditId === audit.id)) return;
  const sourceFile = entryFileFor(audit);
  if (!sourceFile) return;
  const nextVersion = project.sourceVersions.reduce((max, item) => Math.max(max, Number(item.version) || 0), 0) + 1;
  const file = `source/${versionFileName(sourceFile, nextVersion)}`;
  fs.copyFileSync(sourceFile, path.join(folder, file));
  project.sourceVersions.push({
    auditId: audit.id,
    version: nextVersion,
    file,
    originalName: path.basename(sourceFile),
    createdAt: new Date().toISOString(),
  });
}

export function syncProjectForAudit(auditId) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  const owner = rootAuditFor(audit);
  const key = projectKeyForAudit(audit);
  const folder = ensureProjectFolder(owner);
  const project = readProject(folder) || {
    schemaVersion: 1,
    key,
    name: projectDisplayName(owner),
    sourceType: owner.source_type,
    source: owner.source === 'Pasted HTML' ? 'Pasted HTML' : owner.source,
    sourceRoot: owner.source_root || null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceVersions: [],
    audits: [],
  };
  project.name = projectDisplayName(owner);
  project.sourceType = owner.source_type;
  project.source = owner.source === 'Pasted HTML' ? 'Pasted HTML' : owner.source;
  project.sourceRoot = owner.source_root || project.sourceRoot || null;
  project.updatedAt = new Date().toISOString();
  const audits = listAudits(10000)
    .filter((item) => projectKeyForAudit(item) === key)
    .sort((a, b) => a.created_at - b.created_at);
  for (const run of audits) syncAudit(folder, project, run, audits);
  project.audits.sort((a, b) => a.createdAt - b.createdAt);
  writeProject(folder, project);
  return projectView(folder, project, owner);
}

function projectView(folder, project, audit) {
  const files = walkFiles(folder).map((file) => ({
    rel: file.rel,
    bytes: fs.statSync(file.abs).size,
  }));
  return {
    key: project.key,
    name: project.name,
    folder,
    projectFolder: folder,
    sourceFolder: audit.source_type === 'html' ? audit.source_root : (project.sourceRoot || null),
    sourceType: project.sourceType,
    sourceRoot: project.sourceRoot,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    sourceVersions: project.sourceVersions,
    audits: project.audits,
    files,
  };
}

export function getProjectData(auditId) {
  const project = syncProjectForAudit(auditId);
  const audit = getAudit(auditId);
  if (!audit) return project;
  const auditedRel = `audited/${audit.id}/index.html`;
  const outputRel = `output/${audit.id}/index.html`;
  const auditedPath = path.join(project.folder, 'audited', audit.id, 'index.html');
  const outputPath = path.join(project.folder, 'output', audit.id, 'index.html');
  const manifestPath = path.join(project.folder, 'output', audit.id, 'manifest.json');
  const historyPath = path.join(project.folder, 'output', audit.id, 'history.json');
  const solutionsDir = path.join(project.folder, 'output', audit.id, 'solutions');
  return {
    ...project,
    pageFiles: {
      auditId: audit.id,
      audited: auditedRel,
      output: outputRel,
      manifest: `output/${audit.id}/manifest.json`,
      history: `output/${audit.id}/history.json`,
      auditedPath,
      outputPath,
      manifestPath,
      historyPath,
      solutionsDir,
      auditedExists: fs.existsSync(auditedPath),
      outputExists: fs.existsSync(outputPath),
      manifestExists: fs.existsSync(manifestPath),
      historyExists: fs.existsSync(historyPath),
    },
  };
}

export function saveAuditSourceSnapshot(auditId, html) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  const markup = String(html || '');
  if (!markup.trim()) throw new Error('The audited page returned no HTML to archive.');
  const root = path.join(AUDIT_DATA_DIR, auditId, 'source');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'index.html'), markup, 'utf8');
  updateAudit(auditId, { source_root: root });
  appendEvent(auditId, `Saved the complete audited page locally at ${root}/index.html.`, 'info');
  return root;
}

const pendingUrlSnapshots = new Map();

/**
 * Archive a fetched URL page locally so every project has an editable page file
 * even when it was not uploaded. Existing completed URL audits are backfilled
 * lazily when opened.
 */
export async function ensureUrlAuditSnapshot(audit) {
  if (!audit || audit.source_type !== 'url') return audit?.source_root || null;
  if (audit.source_root && fs.existsSync(path.join(audit.source_root, 'index.html'))) return audit.source_root;
  const existingPath = path.join(AUDIT_DATA_DIR, audit.id, 'source', 'index.html');
  if (fs.existsSync(existingPath)) {
    const root = path.dirname(existingPath);
    updateAudit(audit.id, { source_root: root });
    return root;
  }
  if (pendingUrlSnapshots.has(audit.id)) return pendingUrlSnapshots.get(audit.id);
  const task = (async () => {
    let html = '';
    let fetchError = null;
    try {
      const response = await fetch(audit.source, {
        redirect: 'follow',
        headers: {
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'user-agent': 'Mozilla/5.0 (compatible; WCGA-Tool/2.0; +https://wcag-daxsoft.vercel.app)',
        },
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error(`The page returned HTTP ${response.status} while archiving.`);
      html = await response.text();
    } catch (error) {
      fetchError = error;
    }
    if (!html.trim()) {
      // Some sites block simple HTTP clients but allow the real Chromium audit
      // session. Fall back to loading the page with Playwright and archive the
      // rendered DOM so the project still gets a local editable page file.
      let browser = null;
      try {
        const { launchBrowser, loadPage, newPage } = await import('./browser.js');
        browser = await launchBrowser({ headless: true });
        const { context, page } = await newPage(browser, { viewport: { width: 1440, height: 900 } });
        try {
          const response = await loadPage(page, audit.source, { waitMs: 120 });
          const status = response?.status() || 0;
          if (status === 401 || status === 403) throw new Error(`The page returned HTTP ${status} in Chromium while archiving.`);
          html = await page.content();
        } finally {
          await context.close().catch(() => {});
        }
      } catch (browserError) {
        const message = fetchError?.message || browserError?.message || String(fetchError || browserError);
        appendEvent(audit.id, `Could not archive the audited page locally: ${message}`, 'warn');
        throw browserError || fetchError || new Error(message);
      } finally {
        await browser?.close().catch(() => {});
      }
    }
    const markup = /^\s*<!doctype/i.test(html) ? html : `<!DOCTYPE html>\n${html}`;
    const root = saveAuditSourceSnapshot(audit.id, markup);
    return root;
  })().finally(() => pendingUrlSnapshots.delete(audit.id));
  pendingUrlSnapshots.set(audit.id, task);
  return task;
}

/**
 * Create the per-audit local page folders inside the project folder:
 *   audited/<auditId>/index.html  — exact page/source snapshot that was audited
 *   output/<auditId>/index.html   — solutions-applied file ready for a repository
 * Existing files are never overwritten here; output is updated after applying fixes.
 */
export function syncProjectPageFiles(auditId) {
  const audit = getAudit(auditId);
  if (!audit) return null;
  if (audit.verificationOf || audit.verification_of) return null;
  const project = syncProjectForAudit(auditId);
  const entry = entryFileFor(audit);
  if (!entry) return null;
  const auditedDir = path.join(project.folder, 'audited', audit.id);
  const outputDir = path.join(project.folder, 'output', audit.id);
  fs.mkdirSync(auditedDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });
  const auditedFile = path.join(auditedDir, 'index.html');
  const outputFile = path.join(outputDir, 'index.html');
  if (!fs.existsSync(auditedFile)) {
    fs.copyFileSync(entry, auditedFile);
    fs.writeFileSync(path.join(auditedDir, 'manifest.json'), JSON.stringify({
      projectName: projectDisplayName(rootAuditFor(audit) || audit),
      auditId: audit.id,
      sourceType: audit.source_type,
      source: audit.source,
      archivedAt: new Date().toISOString(),
      entry: path.basename(entry),
      file: 'index.html',
      note: 'Complete audited page snapshot archived locally before solutions were applied.',
    }, null, 2), 'utf8');
  }
  if (!fs.existsSync(outputFile)) fs.copyFileSync(auditedFile, outputFile);
  syncProjectOutputFile(auditId);
  return {
    audited: `audited/${audit.id}/index.html`,
    output: `output/${audit.id}/index.html`,
    auditedPath: auditedFile,
    outputPath: outputFile,
    folder: project.folder,
  };
}

/** Refresh the repository-ready output file and its manifest with applied solutions. */
export function syncProjectOutputFile(auditId) {
  const audit = getAudit(auditId);
  if (!audit) return null;
  if (audit.verificationOf || audit.verification_of) return null;
  const entry = entryFileFor(audit);
  const project = syncProjectForAudit(auditId);
  const outputDir = path.join(project.folder, 'output', audit.id);
  fs.mkdirSync(outputDir, { recursive: true });
  const outputFile = path.join(outputDir, 'index.html');
  if (entry) fs.copyFileSync(entry, outputFile);
  const solutionsDir = path.join(outputDir, 'solutions');
  fs.mkdirSync(solutionsDir, { recursive: true });
  const solutionFiles = [];
  const solutions = [...getFindingSolutions(audit.id).values()].map((row) => {
    const safeName = `${slugify(row.finding_id) || 'finding'}-${String(row.status || 'solved')}.txt`;
    fs.writeFileSync(path.join(solutionsDir, safeName), String(row.solution || ''), 'utf8');
    solutionFiles.push(`solutions/${safeName}`);
    return {
      findingId: row.finding_id,
      status: row.status,
      solution: row.solution || '',
      updatedAt: row.updated_at,
      file: `solutions/${safeName}`,
    };
  });
  const history = getFindingSolutionHistory(audit.id).map((row) => ({
    id: row.id,
    findingId: row.finding_id,
    action: row.action,
    status: row.status,
    solution: row.solution || '',
    createdAt: row.created_at,
  }));
  const outcome = getAuditOutcome(audit.id);
  const proposals = getProposals(audit.id)
    .filter((proposal) => ['applied', 'verifying', 'verified', 'needs-review', 'rolled-back'].includes(proposal.status))
    .map((proposal) => ({
      id: proposal.id,
      status: proposal.status,
      summary: proposal.summary || '',
      appliedAt: proposal.apply?.appliedAt || null,
      rolledBackAt: proposal.apply?.rolledBackAt || null,
      changeSet: proposal.apply?.changeSet?.relative || null,
    }));
  fs.writeFileSync(path.join(outputDir, 'manifest.json'), JSON.stringify({
    projectName: projectDisplayName(rootAuditFor(audit) || audit),
    auditId: audit.id,
    sourceType: audit.source_type,
    source: audit.source,
    generatedAt: new Date().toISOString(),
    outputFile: entry ? 'index.html' : null,
    auditedSnapshot: `../../audited/${audit.id}/index.html`,
    manualSolutions: solutions,
    solutionFiles,
    solutionHistory: history,
    outcome: outcome ? { solvedAt: outcome.solved_at, note: outcome.note || '' } : null,
    changes: proposals,
    note: entry
      ? 'index.html is the repository-ready page with approved source solutions applied. Manual solutions, code snippets and their commit-style history are stored beside it in solutions/ and this manifest.'
      : 'The original page could not be archived automatically because the site blocked access. DAXA assessments and manual solutions are still stored in solutions/ and history.json; upload/re-audit the HTML to create index.html.',
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(outputDir, 'history.json'), JSON.stringify({
    auditId: audit.id,
    generatedAt: new Date().toISOString(),
    commits: history,
  }, null, 2), 'utf8');
  return {
    output: entry ? `output/${audit.id}/index.html` : null,
    manifest: `output/${audit.id}/manifest.json`,
    history: `output/${audit.id}/history.json`,
    outputPath: entry ? outputFile : null,
    solutionsDir: solutionsDir,
    folder: project.folder,
  };
}

function dateFolderStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

/**
 * Save a reviewable snapshot for every applied change set:
 *   <project folder>/change-sets/<project-name>-<date>/reviewed/  (before)
 *   <project folder>/change-sets/<project-name>-<date>/updated/   (after)
 * Both folders contain the full reviewed source tree, with the touched files
 * restored from backups in `reviewed` and the patched source left in `updated`.
 */
export function createChangeSetSnapshot({ audit, proposal, result }) {
  if (!audit?.source_root || !fs.existsSync(audit.source_root)) throw new Error('The source folder is unavailable for a change-set snapshot.');
  const project = syncProjectForAudit(audit.id);
  const owner = rootAuditFor(audit) || audit;
  const projectName = projectDisplayName(owner);
  const base = slugify(projectName) || 'project';
  const changeSetsRoot = path.join(project.folder, 'change-sets');
  fs.mkdirSync(changeSetsRoot, { recursive: true });
  let folderName = `${base}-${dateFolderStamp()}`;
  let setAbs = path.join(changeSetsRoot, folderName);
  let counter = 2;
  while (fs.existsSync(setAbs)) {
    folderName = `${base}-${dateFolderStamp()}-${counter}`;
    setAbs = path.join(changeSetsRoot, folderName);
    counter += 1;
  }
  const reviewedDir = path.join(setAbs, 'reviewed');
  const updatedDir = path.join(setAbs, 'updated');
  fs.mkdirSync(setAbs, { recursive: true });
  fs.cpSync(audit.source_root, updatedDir, { recursive: true });
  fs.cpSync(audit.source_root, reviewedDir, { recursive: true });
  for (const backup of result.backups || []) {
    const backupAbs = path.resolve(BACKUP_DIR, backup.backup);
    if (!fs.existsSync(backupAbs)) continue;
    const target = path.resolve(reviewedDir, backup.file);
    if (!target.startsWith(path.resolve(reviewedDir) + path.sep)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(backupAbs, target);
  }
  const createdAt = new Date().toISOString();
  const relative = path.relative(project.folder, setAbs).replaceAll('\\', '/');
  const manifest = {
    projectName,
    projectKey: project.key,
    auditId: audit.id,
    proposalId: proposal.id,
    createdAt,
    appliedAt: proposal.apply?.appliedAt || result.backedUpAt || Date.now(),
    filesChanged: result.files || [],
    patches: (proposal.patches || []).map((patch) => ({
      id: patch.id,
      findingId: patch.findingId || null,
      ruleId: patch.ruleId || null,
      file: patch.file,
      explanation: patch.explanation || '',
      confidence: patch.confidence || 'medium',
    })),
    folders: { reviewed: 'reviewed', updated: 'updated' },
    note: 'reviewed contains the source before this change set; updated contains the source after the change set.',
  };
  fs.writeFileSync(path.join(setAbs, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  let outputInfo = null;
  try { outputInfo = syncProjectOutputFile(audit.id); } catch { /* output refresh is best-effort after the change is written */ }
  return {
    name: folderName,
    folder: setAbs,
    relative,
    reviewed: `${relative}/reviewed`,
    updated: `${relative}/updated`,
    manifest: `${relative}/manifest.json`,
    output: outputInfo?.output || null,
    outputPath: outputInfo?.outputPath || null,
    filesChanged: result.files || [],
    createdAt,
  };
}

export function syncAllProjects() {
  const seen = new Set();
  for (const audit of listAudits(10000)) {
    const key = projectKeyForAudit(audit);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    try { syncProjectForAudit(audit.id); } catch { /* keep one bad project from blocking the rest */ }
  }
  return seen.size;
}

export function getProjectFile(auditId, relativePath) {
  const project = syncProjectForAudit(auditId);
  const file = path.resolve(project.folder, relativePath);
  if (!file.startsWith(path.resolve(project.folder) + path.sep)) throw new Error('Invalid project file path.');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('Project file not found.');
  return { file, project };
}

export function getProjectZip(auditId) {
  const project = syncProjectForAudit(auditId);
  const files = walkFiles(project.folder).map((file) => ({
    name: file.rel,
    data: fs.readFileSync(file.abs),
  }));
  for (const audit of project.audits) {
    const dataFolder = path.join(AUDIT_DATA_DIR, audit.id);
    if (!fs.existsSync(dataFolder)) continue;
    for (const file of walkFiles(dataFolder)) {
      files.push({
        name: `audit-data/${audit.id}/${file.rel}`,
        data: fs.readFileSync(file.abs),
      });
    }
  }
  return {
    filename: `${slugify(project.name) || 'project'}-project.zip`,
    buffer: createZip(files),
    project,
  };
}

export function getSourceZip(auditId) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  if (audit.source_type !== 'html') throw new Error('The source folder export is only available for pasted HTML audits.');
  if (!audit.source_root || !fs.existsSync(audit.source_root)) throw new Error('Source folder not found.');
  const files = walkFiles(audit.source_root).map((file) => ({
    name: file.rel,
    data: fs.readFileSync(file.abs),
  }));
  return {
    filename: `${slugify(audit.projectName || 'pasted-source') || 'pasted-source'}-source.zip`,
    buffer: createZip(files),
    sourceFolder: audit.source_root,
  };
}
