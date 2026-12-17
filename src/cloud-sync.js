import fs from 'node:fs';
import path from 'node:path';
import { AUDIT_DATA_DIR } from './config.js';
import {
  getAudit, getEvents, getFindings, getManualChecks, getPages, getProposals, listAudits,
} from './db.js';

const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ENABLED = Boolean(SUPABASE_URL && SERVICE_KEY);
const EVIDENCE_BUCKET = 'evidence';
const SOURCES_BUCKET = 'sources';
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const inFlight = new Map();
const uploadedObjects = new Set();
let adminUserId = null;
let adminUserIdLoaded = false;

function log(message) {
  console.log(`[cloud-sync] ${message}`);
}

function warn(message) {
  console.warn(`[cloud-sync] ${message}`);
}

async function rest(pathname, { method = 'GET', body, prefer } = {}) {
  const headers = {
    apikey: SERVICE_KEY,
    authorization: `Bearer ${SERVICE_KEY}`,
    accept: 'application/json',
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (prefer) headers.prefer = prefer;
  const response = await fetch(`${SUPABASE_URL}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!response.ok) {
    const detail = typeof data === 'string' ? data : JSON.stringify(data);
    const error = new Error(`${method} ${pathname.split('?')[0]} -> ${response.status}: ${String(detail).slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function upsert(table, rows, conflict = 'id') {
  if (!Array.isArray(rows) || !rows.length) return;
  await rest(`/rest/v1/${table}?on_conflict=${conflict}`, {
    method: 'POST',
    body: rows,
    prefer: 'resolution=merge-duplicates,return=minimal',
  });
}

async function getAdminUserId() {
  if (adminUserIdLoaded) return adminUserId;
  adminUserIdLoaded = true;
  try {
    const rows = await rest('/rest/v1/profiles?role=eq.admin&select=id&limit=1');
    adminUserId = Array.isArray(rows) ? rows[0]?.id || null : null;
  } catch (error) {
    warn(`Could not resolve admin profile: ${error.message}`);
    adminUserId = null;
  }
  return adminUserId;
}

async function ownerFor(audit) {
  return audit.user_id || (await getAdminUserId());
}

function auditRow(audit, ownerId) {
  return {
    id: audit.id,
    user_id: ownerId,
    project_key: audit.options?.projectKey || null,
    created_at: audit.created_at || Date.now(),
    updated_at: audit.updated_at || audit.created_at || Date.now(),
    status: audit.status || 'queued',
    source_type: audit.source_type || 'url',
    source: audit.source || '',
    source_root: audit.source_root || null,
    project_name: audit.project_name || null,
    base_url: audit.base_url || null,
    standard: audit.standard || 'wcag22aa',
    profile: audit.profile || null,
    options: audit.options || {},
    progress: audit.progress || [],
    summary: audit.summary || null,
    error: audit.error || null,
    verification_of: audit.verification_of || null,
    worker_id: 'oracle-worker',
    started_at: audit.created_at || null,
    completed_at: ['complete', 'failed'].includes(audit.status) ? (audit.updated_at || Date.now()) : null,
  };
}

async function syncAuditRow(audit, ownerOverride = null) {
  const owner = ownerOverride || (await ownerFor(audit));
  if (!owner) throw new Error('No Supabase owner or admin profile is available.');
  await upsert('audits', [auditRow(audit, owner)], 'id');
  return owner;
}

function mimeFor(file) {
  const ext = path.extname(file).toLowerCase();
  return {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.json': 'application/json',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript',
  }[ext] || 'application/octet-stream';
}

async function uploadObject(bucket, objectPath, absolutePath) {
  if (!fs.existsSync(absolutePath)) return false;
  const key = `${bucket}/${objectPath}`;
  if (uploadedObjects.has(key)) return false;
  let bytes;
  try { bytes = fs.readFileSync(absolutePath); } catch { return false; }
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) return false;
  const encodedPath = objectPath.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${encodedPath}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      'content-type': mimeFor(absolutePath),
      'x-upsert': 'true',
      'cache-control': '3600',
    },
    body: bytes,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Storage upload failed (${response.status}) for ${objectPath}: ${text.slice(0, 200)}`);
  }
  uploadedObjects.add(key);
  return true;
}

async function uploadArtifacts(audit, ownerId, pages, nodes) {
  const auditDir = path.join(AUDIT_DATA_DIR, audit.id);
  const artifacts = new Set();
  for (const page of pages) {
    if (page.screenshot) artifacts.add(page.screenshot);
    if (page.annotated_screenshot) artifacts.add(page.annotated_screenshot);
  }
  for (const node of nodes) {
    if (node.crop) artifacts.add(node.crop);
  }
  for (const relative of artifacts) {
    const absolute = path.isAbsolute(relative) ? relative : path.join(AUDIT_DATA_DIR, relative);
    if (!absolute.startsWith(AUDIT_DATA_DIR) || !fs.existsSync(absolute)) continue;
    let rel = path.relative(auditDir, absolute).replaceAll('\\', '/');
    if (rel.startsWith('..')) rel = path.basename(absolute);
    await uploadObject(EVIDENCE_BUCKET, `${ownerId}/${audit.id}/${rel}`, absolute);
  }

  const sourceRoot = audit.source_root || path.join(auditDir, 'source');
  const sourceIndex = path.join(sourceRoot, 'index.html');
  if (sourceIndex.startsWith(AUDIT_DATA_DIR) && fs.existsSync(sourceIndex)) {
    await uploadObject(SOURCES_BUCKET, `${ownerId}/${audit.id}/source/index.html`, sourceIndex);
  }
}

async function runSync(auditId) {
  const audit = getAudit(auditId);
  if (!audit) return;
  const owner = await syncAuditRow(audit);
  const pages = getPages(auditId);
  const findings = getFindings(auditId);
  const manual = getManualChecks(auditId);
  const proposals = getProposals(auditId);
  const events = getEvents(auditId, 5000);

  // Make sure verification scans exist before proposals reference them.
  for (const proposal of proposals) {
    if (!proposal.verification_audit_id) continue;
    const verificationAudit = getAudit(proposal.verification_audit_id);
    if (verificationAudit) {
      await syncAuditRow(verificationAudit, verificationAudit.user_id || owner);
    }
  }

  await upsert('pages', pages.map((page) => ({
    id: page.id,
    audit_id: page.audit_id || auditId,
    url: page.url || audit.source || '',
    route: page.route || null,
    title: page.title || '',
    viewport: page.viewport || 'desktop',
    width: page.width ?? null,
    height: page.height ?? null,
    screenshot: page.screenshot || null,
    annotated_screenshot: page.annotated_screenshot || null,
    meta: page.meta || {},
    created_at: page.created_at || Date.now(),
  })), 'id');

  await upsert('findings', findings.map((finding) => ({
    id: finding.id,
    audit_id: finding.audit_id || auditId,
    page_id: finding.page_id,
    layer: finding.layer || 'axe',
    rule_id: finding.rule_id || finding.ruleId || '',
    impact: finding.impact || null,
    severity: finding.severity || 'moderate',
    title: finding.title || '',
    description: finding.description || '',
    help_url: finding.help_url || finding.helpUrl || null,
    wcag: finding.wcag || [],
    tags: finding.tags || [],
    node_count: finding.nodes?.length || finding.node_count || 0,
    recipe_id: finding.recipe_id || finding.recipeId || null,
    meta: finding.meta || {},
    created_at: finding.created_at || Date.now(),
  })), 'id');

  const nodes = findings.flatMap((finding) => (finding.nodes || []).map((node) => ({
    id: node.id,
    finding_id: node.finding_id || finding.id,
    page_id: node.page_id || finding.page_id,
    selector: node.selector || '',
    html: node.html || '',
    bbox: node.bbox || null,
    failure_summary: node.failure_summary || node.failureSummary || '',
    crop: node.crop || null,
    marker: node.marker ?? null,
    created_at: node.created_at || Date.now(),
  })));
  await upsert('nodes', nodes, 'id');

  await upsert('manual_checks', manual.map((check) => ({
    audit_id: check.audit_id || auditId,
    criterion_id: check.criterion_id,
    status: check.status || 'not-reviewed',
    note: check.note || '',
    updated_at: check.updated_at || Date.now(),
  })), 'audit_id,criterion_id');

  await upsert('proposals', proposals.map((proposal) => ({
    id: proposal.id,
    audit_id: proposal.audit_id || auditId,
    status: proposal.status || 'draft',
    mode: proposal.mode || 'local',
    summary: proposal.summary || '',
    patches: proposal.patches || [],
    snippets: proposal.snippets || [],
    warnings: proposal.warnings || [],
    target: proposal.targets || [],
    verification_audit_id: proposal.verification_audit_id && getAudit(proposal.verification_audit_id)
      ? proposal.verification_audit_id
      : null,
    verification: proposal.verification || null,
    apply: proposal.apply || null,
    model: proposal.model || null,
    created_at: proposal.created_at || Date.now(),
    updated_at: proposal.updated_at || proposal.created_at || Date.now(),
  })), 'id');

  await upsert('audit_events', events.map((event) => ({
    id: event.id,
    audit_id: event.audit_id || auditId,
    time: event.time || Date.now(),
    level: event.level || 'info',
    message: event.message || '',
  })), 'id');

  await uploadArtifacts(audit, owner, pages, nodes);
}

export function syncAuditToCloud(auditId) {
  if (!ENABLED || !auditId) return Promise.resolve(false);
  if (inFlight.has(auditId)) return inFlight.get(auditId);
  const task = (async () => {
    try {
      await runSync(auditId);
      return true;
    } finally {
      inFlight.delete(auditId);
    }
  })();
  inFlight.set(auditId, task);
  return task;
}

export function scheduleAuditSync(auditId) {
  if (!ENABLED || !auditId) return;
  setTimeout(() => {
    syncAuditToCloud(auditId).catch((error) => warn(`${auditId}: ${error.message}`));
  }, 600);
}

async function collectStorageFiles(bucket, prefix) {
  const rows = await rest(`/storage/v1/object/list/${bucket}`, {
    method: 'POST',
    body: { prefix, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } },
  });
  const files = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const full = prefix ? `${prefix}/${row.name}` : row.name;
    if (row.id === null && row.metadata === null) {
      files.push(...await collectStorageFiles(bucket, full));
    } else {
      files.push(full);
    }
  }
  return files;
}

async function deleteStoragePrefix(bucket, prefix) {
  const files = await collectStorageFiles(bucket, prefix);
  for (let i = 0; i < files.length; i += 100) {
    await rest(`/storage/v1/object/${bucket}`, {
      method: 'DELETE',
      body: { prefixes: files.slice(i, i + 100) },
      prefer: 'return=minimal',
    });
  }
}

export async function deleteAuditFromCloud(auditId, ownerId = null) {
  if (!ENABLED || !auditId) return;
  try {
    await rest(`/rest/v1/audits?id=eq.${encodeURIComponent(auditId)}`, { method: 'DELETE', prefer: 'return=minimal' });
    const owner = ownerId || (await getAdminUserId());
    if (owner) {
      for (const bucket of [EVIDENCE_BUCKET, SOURCES_BUCKET]) {
        try {
          await deleteStoragePrefix(bucket, `${owner}/${auditId}`);
        } catch (error) {
          warn(`storage cleanup ${auditId}/${bucket}: ${error.message}`);
        }
      }
    }
    const prefixes = [...uploadedObjects].filter((key) => key.includes(`/${auditId}/`));
    for (const key of prefixes) uploadedObjects.delete(key);
  } catch (error) {
    warn(`delete ${auditId}: ${error.message}`);
  }
}

export function startCloudSync() {
  if (!ENABLED) {
    log('Supabase service credentials are not configured; cloud mirroring is off.');
    return;
  }
  setTimeout(async () => {
    try {
      const audits = listAudits(30);
      let synced = 0;
      for (const audit of audits) {
        try {
          await syncAuditToCloud(audit.id);
          synced += 1;
        } catch (error) {
          warn(`${audit.id}: ${error.message}`);
        }
      }
      log(`Mirrored ${synced}/${audits.length} audit(s) to Supabase.`);
    } catch (error) {
      warn(`Startup sync failed: ${error.message}`);
    }
  }, 2500);
}
