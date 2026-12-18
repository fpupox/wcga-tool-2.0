import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from './config.js';
import { now, parseJson, uid } from './util.js';

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS audits (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  source_type TEXT NOT NULL,
  source TEXT NOT NULL,
  source_root TEXT,
  project_name TEXT,
  base_url TEXT,
  standard TEXT NOT NULL DEFAULT 'wcag22aa',
  profile TEXT,
  options_json TEXT NOT NULL DEFAULT '{}',
  progress_json TEXT NOT NULL DEFAULT '[]',
  summary_json TEXT,
  error TEXT,
  verification_of TEXT
);
CREATE INDEX IF NOT EXISTS idx_audits_created ON audits(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audits_status ON audits(status);

CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  route TEXT,
  title TEXT,
  viewport TEXT NOT NULL DEFAULT 'desktop',
  width INTEGER,
  height INTEGER,
  screenshot TEXT,
  annotated_screenshot TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pages_audit ON pages(audit_id);

CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  layer TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  impact TEXT,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  help_url TEXT,
  wcag_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  node_count INTEGER NOT NULL DEFAULT 0,
  recipe_id TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_findings_audit ON findings(audit_id);
CREATE INDEX IF NOT EXISTS idx_findings_rule ON findings(audit_id, rule_id);
CREATE INDEX IF NOT EXISTS idx_findings_severity ON findings(audit_id, severity);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  selector TEXT,
  html TEXT,
  bbox_json TEXT,
  failure_summary TEXT,
  crop TEXT,
  marker INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodes_finding ON nodes(finding_id);

CREATE TABLE IF NOT EXISTS manual_checks (
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  criterion_id TEXT NOT NULL,
  status TEXT NOT NULL,
  note TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (audit_id, criterion_id)
);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft',
  mode TEXT NOT NULL,
  summary TEXT,
  patches_json TEXT NOT NULL DEFAULT '[]',
  snippets_json TEXT NOT NULL DEFAULT '[]',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  target_json TEXT NOT NULL DEFAULT '[]',
  verification_audit_id TEXT,
  verification_json TEXT,
  apply_json TEXT,
  model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proposals_audit ON proposals(audit_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  time INTEGER NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_audit ON audit_events(audit_id, time);

CREATE TABLE IF NOT EXISTS finding_solutions (
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  user_id TEXT,
  solution TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'solved',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (audit_id, finding_id)
);

CREATE TABLE IF NOT EXISTS audit_outcomes (
  audit_id TEXT PRIMARY KEY REFERENCES audits(id) ON DELETE CASCADE,
  user_id TEXT,
  solved_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS finding_solution_history (
  id TEXT PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL,
  user_id TEXT,
  solution TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'solved',
  action TEXT NOT NULL DEFAULT 'saved',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_solution_history_audit ON finding_solution_history(audit_id, created_at DESC);
`);

// Additive migrations for databases created before project names were introduced.
try {
  const auditColumns = db.prepare('PRAGMA table_info(audits)').all();
  if (!auditColumns.some((column) => column.name === 'project_name')) {
    db.exec('ALTER TABLE audits ADD COLUMN project_name TEXT');
  }
  if (!auditColumns.some((column) => column.name === 'profile')) {
    db.exec('ALTER TABLE audits ADD COLUMN profile TEXT');
  }
  if (!auditColumns.some((column) => column.name === 'user_id')) {
    db.exec('ALTER TABLE audits ADD COLUMN user_id TEXT');
  }
} catch { /* the table may be created by an older schema; keep startup resilient */ }

// Applied-change metadata: file list, backups and timestamps used by checkpoints.
try {
  const proposalColumns = db.prepare('PRAGMA table_info(proposals)').all();
  if (!proposalColumns.some((column) => column.name === 'apply_json')) {
    db.exec('ALTER TABLE proposals ADD COLUMN apply_json TEXT');
  }
} catch { /* keep startup resilient for older databases */ }

const AUDIT_FIELDS = new Set(['status', 'updated_at', 'progress_json', 'summary_json', 'error', 'base_url', 'source_root', 'options_json', 'project_name', 'profile', 'verification_of']);

export function createAuditRecord(data) {
  const t = now();
  const id = data.id || uid('aud');
  db.prepare(`INSERT INTO audits
    (id, user_id, created_at, updated_at, status, source_type, source, source_root, project_name, base_url, standard, profile, options_json, progress_json, verification_of)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id, data.userId || null, t, t, data.status || 'queued', data.sourceType, data.source,
      data.sourceRoot || null, data.projectName || null, data.baseUrl || null, data.standard || 'wcag22aa',
      data.profile || null, JSON.stringify(data.options || {}), JSON.stringify([]), data.verificationOf || null,
    );
  return getAudit(id);
}

export function updateAudit(id, fields) {
  const entries = Object.entries(fields).filter(([key]) => AUDIT_FIELDS.has(key));
  if (!entries.length) return;
  if (!('updated_at' in fields)) entries.push(['updated_at', now()]);
  const sql = `UPDATE audits SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`;
  db.prepare(sql).run(...entries.map(([, value]) => value), id);
}

export function getAudit(id) {
  const row = db.prepare('SELECT * FROM audits WHERE id = ?').get(id);
  return row ? hydrateAudit(row) : null;
}

export function listAudits(limit = 30, userId = null) {
  if (userId) {
    return db.prepare('SELECT * FROM audits WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit).map(hydrateAudit);
  }
  return db.prepare('SELECT * FROM audits ORDER BY created_at DESC LIMIT ?').all(limit).map(hydrateAudit);
}

function hydrateAudit(row) {
  return {
    ...row,
    options: parseJson(row.options_json, {}),
    progress: parseJson(row.progress_json, []),
    summary: parseJson(row.summary_json, null),
    projectName: row.project_name || null,
    profile: row.profile || null,
    verificationOf: row.verification_of,
  };
}

export function insertPage(page) {
  db.prepare(`INSERT INTO pages
    (id, audit_id, url, route, title, viewport, width, height, screenshot, annotated_screenshot, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      page.id, page.auditId, page.url, page.route || null, page.title || '',
      page.viewport || 'desktop', page.width || null, page.height || null,
      page.screenshot || null, page.annotatedScreenshot || null,
      JSON.stringify(page.meta || {}), now(),
    );
}

export function insertFinding(finding) {
  db.prepare(`INSERT INTO findings
    (id, audit_id, page_id, layer, rule_id, impact, severity, title, description, help_url, wcag_json, tags_json, node_count, recipe_id, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      finding.id, finding.auditId, finding.pageId, finding.layer, finding.ruleId,
      finding.impact || null, finding.severity, finding.title, finding.description || '',
      finding.helpUrl || null, JSON.stringify(finding.wcag || []), JSON.stringify(finding.tags || []),
      finding.nodes?.length || 0, finding.recipeId || finding.ruleId,
      JSON.stringify(finding.meta || {}), now(),
    );
}

export function insertNode(node) {
  db.prepare(`INSERT INTO nodes
    (id, finding_id, page_id, selector, html, bbox_json, failure_summary, crop, marker, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      node.id, node.findingId, node.pageId, node.selector || '', node.html || '',
      JSON.stringify(node.bbox || null), node.failureSummary || '', node.crop || null,
      node.marker || null, now(),
    );
}

export function appendEvent(auditId, message, level = 'info') {
  db.prepare('INSERT INTO audit_events (id, audit_id, time, level, message) VALUES (?, ?, ?, ?, ?)')
    .run(uid('evt'), auditId, now(), level, message);
}

export function getEvents(auditId, limit = 100) {
  return db.prepare('SELECT * FROM audit_events WHERE audit_id = ? ORDER BY time ASC LIMIT ?').all(auditId, limit);
}

export function getPages(auditId) {
  return db.prepare('SELECT * FROM pages WHERE audit_id = ? ORDER BY created_at ASC').all(auditId)
    .map((row) => ({ ...row, meta: parseJson(row.meta_json, {}) }));
}

export function getFindings(auditId) {
  const findings = db.prepare('SELECT * FROM findings WHERE audit_id = ? ORDER BY created_at ASC').all(auditId);
  const nodes = db.prepare(`SELECT n.* FROM nodes n JOIN findings f ON f.id = n.finding_id WHERE f.audit_id = ? ORDER BY n.marker ASC`).all(auditId);
  const byFinding = new Map();
  for (const node of nodes) {
    if (!byFinding.has(node.finding_id)) byFinding.set(node.finding_id, []);
    byFinding.get(node.finding_id).push({
      ...node,
      bbox: parseJson(node.bbox_json, null),
    });
  }
  return findings.map((row) => ({
    ...row,
    wcag: parseJson(row.wcag_json, []),
    tags: parseJson(row.tags_json, []),
    meta: parseJson(row.meta_json, {}),
    nodes: byFinding.get(row.id) || [],
  }));
}

export function getManualChecks(auditId) {
  return db.prepare('SELECT * FROM manual_checks WHERE audit_id = ?').all(auditId);
}

export function saveManualCheck(auditId, criterionId, status, note) {
  db.prepare(`INSERT INTO manual_checks (audit_id, criterion_id, status, note, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(audit_id, criterion_id) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`)
    .run(auditId, criterionId, status, note || '', now());
}

export function getAuditSolveProgress(auditIds = []) {
  const ids = [...new Set(auditIds.filter(Boolean))];
  const result = new Map();
  if (!ids.length) return result;
  const placeholders = ids.map(() => '?').join(',');
  const findings = db.prepare(`SELECT audit_id, id FROM findings WHERE audit_id IN (${placeholders})`).all(...ids);
  for (const id of ids) result.set(id, { total: 0, solvedIds: new Set() });
  for (const row of findings) {
    const entry = result.get(row.audit_id);
    if (!entry) continue;
    entry.total += 1;
  }
  const validFindings = new Map();
  for (const row of findings) {
    if (!validFindings.has(row.audit_id)) validFindings.set(row.audit_id, new Set());
    validFindings.get(row.audit_id).add(row.id);
  }
  const solutions = db.prepare(`SELECT audit_id, finding_id FROM finding_solutions WHERE status = 'solved' AND audit_id IN (${placeholders})`).all(...ids);
  for (const row of solutions) {
    if (validFindings.get(row.audit_id)?.has(row.finding_id)) result.get(row.audit_id)?.solvedIds.add(row.finding_id);
  }
  const proposals = db.prepare(`SELECT audit_id, patches_json FROM proposals WHERE status = 'verified' AND audit_id IN (${placeholders})`).all(...ids);
  for (const row of proposals) {
    const entry = result.get(row.audit_id);
    if (!entry) continue;
    let patches = [];
    try { patches = JSON.parse(row.patches_json || '[]'); } catch { patches = []; }
    for (const patch of patches) {
      for (const findingId of [patch.findingId, ...(patch.coversFindingIds || [])].filter(Boolean)) {
        if (validFindings.get(row.audit_id)?.has(findingId)) entry.solvedIds.add(findingId);
      }
    }
  }
  return new Map([...result.entries()].map(([id, entry]) => [id, {
    total: entry.total,
    solved: entry.solvedIds.size,
    remaining: Math.max(0, entry.total - entry.solvedIds.size),
  }]));
}

export function getFindingSolutions(auditId) {
  const rows = db.prepare('SELECT * FROM finding_solutions WHERE audit_id = ?').all(auditId);
  return new Map(rows.map((row) => [row.finding_id, row]));
}

export function saveFindingSolution({ auditId, findingId, userId = null, solution = '', status = 'solved' }) {
  const t = now();
  db.prepare(`INSERT INTO finding_solutions
    (audit_id, finding_id, user_id, solution, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(audit_id, finding_id) DO UPDATE SET
      user_id = excluded.user_id,
      solution = excluded.solution,
      status = excluded.status,
      updated_at = excluded.updated_at`)
    .run(auditId, findingId, userId, String(solution || '').slice(0, 8000), status === 'dismissed' ? 'dismissed' : 'solved', t, t);
  return db.prepare('SELECT * FROM finding_solutions WHERE audit_id = ? AND finding_id = ?').get(auditId, findingId);
}

export function deleteFindingSolution(auditId, findingId) {
  db.prepare('DELETE FROM finding_solutions WHERE audit_id = ? AND finding_id = ?').run(auditId, findingId);
}

export function appendFindingSolutionHistory({
  auditId, findingId, userId = null, solution = '', status = 'solved', action = 'saved',
}) {
  const id = uid('solh');
  db.prepare(`INSERT INTO finding_solution_history
    (id, audit_id, finding_id, user_id, solution, status, action, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, auditId, findingId, userId, String(solution || '').slice(0, 8000), status, action, now());
  return id;
}

export function getFindingSolutionHistory(auditId) {
  return db.prepare('SELECT * FROM finding_solution_history WHERE audit_id = ? ORDER BY created_at DESC LIMIT 300').all(auditId);
}

export function getAuditOutcome(auditId) {
  const row = db.prepare('SELECT * FROM audit_outcomes WHERE audit_id = ?').get(auditId);
  return row || null;
}

export function markAuditSolved({ auditId, userId = null, note = '' }) {
  const t = now();
  db.prepare(`INSERT INTO audit_outcomes (audit_id, user_id, solved_at, note, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(audit_id) DO UPDATE SET
      user_id = excluded.user_id,
      solved_at = COALESCE(audit_outcomes.solved_at, excluded.solved_at),
      note = excluded.note,
      updated_at = excluded.updated_at`)
    .run(auditId, userId, t, String(note || '').slice(0, 4000), t);
  return getAuditOutcome(auditId);
}

export function clearAuditOutcome(auditId) {
  db.prepare('DELETE FROM audit_outcomes WHERE audit_id = ?').run(auditId);
}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? parseJson(row.value, row.value) : fallback;
}

export function setSetting(key, value) {
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(key, JSON.stringify(value));
}

export function createProposal(data) {
  const t = now();
  const id = data.id || uid('prop');
  db.prepare(`INSERT INTO proposals
    (id, audit_id, status, mode, summary, patches_json, snippets_json, warnings_json, target_json, model, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id, data.auditId, data.status || 'draft', data.mode || 'local', data.summary || '',
      JSON.stringify(data.patches || []), JSON.stringify(data.snippets || []),
      JSON.stringify(data.warnings || []), JSON.stringify(data.targets || []),
      data.model || null, t, t,
    );
  return getProposal(id);
}

export function updateProposal(id, fields) {
  const allowed = {
    status: 'status', summary: 'summary', patches: 'patches_json', snippets: 'snippets_json',
    warnings: 'warnings_json', targets: 'target_json', verificationAuditId: 'verification_audit_id',
    verification: 'verification_json', apply: 'apply_json', mode: 'mode', model: 'model',
  };
  const entries = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed[key]) continue;
    entries.push([allowed[key], ['patches_json', 'snippets_json', 'warnings_json', 'target_json', 'verification_json', 'apply_json'].includes(allowed[key]) ? JSON.stringify(value) : value]);
  }
  if (!entries.length) return;
  entries.push(['updated_at', now()]);
  db.prepare(`UPDATE proposals SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .run(...entries.map(([, v]) => v), id);
}

export function getProposal(id) {
  const row = db.prepare('SELECT * FROM proposals WHERE id = ?').get(id);
  return row ? hydrateProposal(row) : null;
}

export function getProposals(auditId) {
  return db.prepare('SELECT * FROM proposals WHERE audit_id = ? ORDER BY created_at DESC').all(auditId).map(hydrateProposal);
}

export function deleteProposal(id) {
  db.prepare('DELETE FROM proposals WHERE id = ?').run(id);
}

function hydrateProposal(row) {
  return {
    ...row,
    patches: parseJson(row.patches_json, []),
    snippets: parseJson(row.snippets_json, []),
    warnings: parseJson(row.warnings_json, []),
    targets: parseJson(row.target_json, []),
    verification: parseJson(row.verification_json, null),
    apply: parseJson(row.apply_json, null),
  };
}

export function deleteAuditRecord(id) {
  db.prepare('DELETE FROM audits WHERE id = ?').run(id);
}
