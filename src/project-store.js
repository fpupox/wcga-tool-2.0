import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AUDIT_DATA_DIR, BACKUP_DIR, PROJECTS_DIR } from './config.js';
import { getAudit, getFindings, getManualChecks, getPages, getProposals, listAudits } from './db.js';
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
  return syncProjectForAudit(auditId);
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
  return {
    name: folderName,
    folder: setAbs,
    relative,
    reviewed: `${relative}/reviewed`,
    updated: `${relative}/updated`,
    manifest: `${relative}/manifest.json`,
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
