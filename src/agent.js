import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendEvent, appendFindingSolutionHistory, clearAuditOutcome, createAuditRecord, createProposal, deleteProposal,
  getAudit, getFindingSolutions, getFindings, getPages, getProposal, getProposals, getSetting, listAudits,
  saveFindingSolution, setSetting, updateProposal,
} from './db.js';
import { BACKUP_DIR } from './config.js';
import { startAudit } from './audit.js';
import { applyPatches, buildLocalProposal, collectSourceFiles } from './fix-engine.js';
import { getRecipe } from './recipes.js';
import { searchAda } from './ada-standards.js';
import { buildSkillPrompt, listAgentSkills, normalizeSkillIds } from './agent-skills.js';
import { createChangeSetSnapshot, getProjectData, projectKeyForAudit, rootAuditFor, syncProjectOutputFile } from './project-store.js';
import { isFreeOpenRouterModel, isOpenRouterUrl, requestChatCompletion } from './llm-http.js';
import { buildSourceContext } from './source-excerpts.js';
import { isPathInside, truncate, uid } from './util.js';

function routeLabel(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return String(url || '');
  }
}

const AGENT_SYSTEM = `You are DAXA, a senior accessibility engineer embedded in a local audit workbench.

Your job is to propose the smallest safe source change that resolves a specific WCAG/ADA finding. You are not a chatbot and you are not allowed to claim compliance.

Rules:
1. Use native HTML semantics first. Use ARIA only when native HTML cannot express the pattern.
2. Never propose an overlay, a runtime accessibility widget, or a CSS trick that hides the symptom.
3. Every patch must be a minimal, exact search/replace inside a source file supplied by the user. When sourceFiles are provided, the patch 'search' field must be copied character-for-character from the shown sourceFiles excerpt, which preserves the original unquoted, minified or JSX formatting. Findings intentionally omit browser-normalized HTML because it uses quoted/normalized syntax that often does not exist in the real source; never reconstruct markup from selectors or descriptions, and never use generated or normalized HTML as 'search'. Large files may be shown as excerpts; the search text still has to match the original source exactly once.
4. Preserve existing formatting, framework syntax and unrelated code.
5. Do not invent file paths, APIs, dependencies or design-system components.
6. If you cannot see enough exact source context in sourceFiles to patch safely, return a snippet and a clear explanation instead of a patch. Never reconstruct, normalize or guess source syntax, and never put ellipses ("...") in a search string.
7. Alt text, labels and error copy must be proposed with a warning that a human must confirm the meaning.
8. Do not claim that a fix is verified. Verification is performed by re-scanning the rendered page.
9. Accessibility is about disabled people, not just passing rules. Explain the user impact.
10. Ground every recommendation in the requested standard plus WCAG 2.2 AA, W3C WAI techniques, ADA Title II web accessibility requirements and Section 508 (WCAG 2.0 AA). Never invent a criterion, quote a guideline from memory without checking the supplied audit/ADA references, or claim a page is compliant.
11. Prefer deterministic, testable source changes over cosmetic overrides. If a source edit could be partial (for example opacity-only contrast tweaks), make the complete compliant change or leave it to the local deterministic engine and a human reviewer.

Return only JSON matching this shape:
{
  "summary": "one short paragraph",
  "patches": [
    {
      "findingId": "id from the finding list",
      "file": "relative/path.html",
      "search": "exact existing source text",
      "replace": "exact replacement text",
      "explanation": "what changed and why",
      "confidence": "high|medium|low",
      "warning": "what a human must check, or empty"
    }
  ],
  "snippets": [
    {
      "findingId": "id from the finding list",
      "title": "short title",
      "summary": "what to do when a source patch is not possible",
      "code": "optional code example",
      "warning": "what to check"
    }
  ],
  "warnings": ["global cautions"]
}`;

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function openCodeBaseUrl() {
  const explicit = process.env.WCGA_OPENCODE_URL || process.env.OPENCODE_SERVER_URL;
  if (explicit) return explicit.replace(/\/+$/, '');
  const logRoot = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'ai.opencode.desktop',
    'logs',
  );
  try {
    const dirs = fs.readdirSync(logRoot).sort().reverse().slice(0, 8);
    for (const dir of dirs) {
      const text = fs.readFileSync(path.join(logRoot, dir, 'main.log'), 'utf8');
      const matches = [...text.matchAll(/url:\s*'(http:\/\/127\.0\.0\.1:\d+)'/g)];
      if (matches.length) return matches.at(-1)[1].replace(/\/+$/, '');
    }
  } catch { /* fall back to the desktop default */ }
  return 'http://127.0.0.1:49374';
}

function getOpenCodeService() {
  const file = readJsonFile(path.join(os.homedir(), '.config', 'opencode', 'service.json')) || {};
  const password = process.env.WCGA_OPENCODE_PASSWORD || file.password || '';
  return {
    baseUrl: openCodeBaseUrl(),
    password,
    available: Boolean(password),
  };
}

export function getAgentConfig({ includeSecret = false } = {}) {
  const env = {
    mode: process.env.WCGA_AGENT_MODE,
    baseUrl: process.env.WCGA_AGENT_BASE_URL,
    apiKey: process.env.WCGA_AGENT_API_KEY,
    model: process.env.WCGA_AGENT_MODEL,
  };
  const storedMode = env.mode || getSetting('agent.mode', 'local');
  const provider = storedMode === 'opencode' ? 'opencode' : 'openai';
  const config = {
    mode: storedMode === 'local' ? 'local' : 'llm',
    baseUrl: env.baseUrl || getSetting('agent.baseUrl', ''),
    apiKey: env.apiKey || getSetting('agent.apiKey', ''),
    model: env.model || getSetting('agent.model', ''),
  };
  const openCode = provider === 'opencode' ? getOpenCodeService() : null;
  const openRouter = provider !== 'opencode' && isOpenRouterUrl(config.baseUrl);
  const freeModel = openRouter && isFreeOpenRouterModel(config.model);
  return {
    mode: config.mode,
    provider,
    baseUrl: provider === 'opencode' ? openCode.baseUrl : config.baseUrl,
    model: provider === 'opencode' ? 'OpenCode default' : config.model,
    hasApiKey: Boolean(config.apiKey),
    opencodeAvailable: Boolean(openCode?.available),
    openRouter,
    freeModel,
    ...(includeSecret ? { apiKey: config.apiKey } : {}),
    configured: config.mode === 'llm' && (provider === 'opencode'
      ? Boolean(openCode?.available)
      : Boolean(config.baseUrl && config.model && (!openRouter || config.apiKey))),
  };
}

export function saveAgentSettings(payload = {}) {
  if (payload.mode === 'llm' || payload.mode === 'local' || payload.mode === 'opencode') setSetting('agent.mode', payload.mode);
  if (typeof payload.baseUrl === 'string') setSetting('agent.baseUrl', payload.baseUrl.trim().replace(/\/+$/, ''));
  if (typeof payload.model === 'string') setSetting('agent.model', payload.model.trim());
  if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) setSetting('agent.apiKey', payload.apiKey.trim());
  if (payload.clearApiKey === true) setSetting('agent.apiKey', '');
  return getAgentConfig();
}

async function openCodeRequest(messages, { jsonMode = true } = {}) {
  const service = getOpenCodeService();
  if (!service.available) {
    throw new Error('OpenCode desktop is not available. Start OpenCode or configure an API model in Agent settings.');
  }
  const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
  const turns = messages
    .filter((message) => message.role !== 'system')
    .map((message) => `${message.role === 'assistant' ? 'Assistant' : 'User'}:\n${message.content}`)
    .join('\n\n');
  let prompt = [system, turns].filter(Boolean).join('\n\n');
  if (jsonMode) prompt += '\n\nReturn only a valid JSON object. Do not wrap it in Markdown fences.';
  const auth = Buffer.from(`opencode:${service.password}`).toString('base64');
  const response = await fetch(`${service.baseUrl}/api/experimental/generate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Basic ${auth}`,
    },
    body: JSON.stringify({ prompt }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`OpenCode API returned ${response.status}: ${truncate(text, 300)}`);
    error.status = response.status;
    throw error;
  }
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('The OpenCode API returned invalid JSON.'); }
  const content = json?.data?.text ?? json?.text;
  if (!content) throw new Error('The OpenCode API returned an empty response.');
  return String(content);
}

async function llmRequest(messages, { temperature = 0.15, jsonMode = true, maxTokens = 4000 } = {}) {
  const config = getAgentConfig({ includeSecret: true });
  if (!config.configured) {
    if (config.provider === 'opencode') {
      throw new Error('OpenCode desktop is not available. Start OpenCode or configure an API model in Agent settings.');
    }
    if (config.openRouter && !config.apiKey) {
      throw new Error('OpenRouter requires an API key. Add your OpenRouter key in Agent settings and test the connection.');
    }
    throw new Error('Configure an OpenAI-compatible endpoint and model first.');
  }
  if (config.provider === 'opencode') return openCodeRequest(messages, { jsonMode });
  return requestChatCompletion({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    messages,
    temperature,
    jsonMode,
    maxTokens,
  });
}

function parseAgentJson(text) {
  let clean = String(text).trim();
  clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(clean); } catch { /* try extracting an object */ }
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(clean.slice(start, end + 1)); } catch { /* fall through */ }
  }
  throw new Error('The agent response was not valid JSON. Re-draft the fix.');
}

function selectedContext(findings, selected) {
  return selected.map((finding) => ({
    findingId: finding.id,
    ruleId: finding.rule_id,
    severity: finding.severity,
    title: finding.title,
    description: finding.description,
    wcag: finding.wcag,
    solutionSummary: getRecipe(finding.rule_id, finding).summary,
    instances: (finding.nodes || []).slice(0, 4).map((node) => ({
      selector: node.selector,
      failure: truncate(node.failure_summary, 500),
    })),
  }));
}

function sourceContext(sourceRoot, { maxTotal = 90_000, maxFile = 24_000, findings = [], files = null } = {}) {
  if (!sourceRoot && !files) return '';
  const sourceFiles = files || collectSourceFiles(sourceRoot);
  return buildSourceContext(sourceFiles, { findings, maxTotal, maxFile });
}

function countOccurrences(text, needle, stopAfter = 2) {
  let count = 0;
  let index = text.indexOf(needle);
  while (index !== -1 && count <= stopAfter) {
    count += 1;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

async function buildLlmProposal({ audit, findings, pages, selected, sourceRoot, skillIds = [], instructions = '' }) {
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const targets = selected.map((finding) => ({
    findingId: finding.id,
    ruleId: finding.rule_id,
    title: finding.title,
    severity: finding.severity,
    pageUrl: pageById.get(finding.page_id)?.url || '',
    nodeCount: finding.nodes?.length || 0,
  }));
  const contextConfig = getAgentConfig();
  const contextOptions = contextConfig.provider === 'opencode'
    ? { maxTotal: 500_000, maxFile: 250_000 }
    : {};
  const sourceFiles = sourceRoot ? collectSourceFiles(sourceRoot) : [];
  const source = sourceContext(sourceRoot, { ...contextOptions, findings: selected, files: sourceFiles });
  const userPayload = {
    target: audit.source,
    standard: audit.standard,
    linkedSourceFolder: sourceRoot || null,
    userInstructions: instructions ? String(instructions).slice(0, 4000) : undefined,
    findings: selectedContext(findings, selected),
    ...(source ? { sourceFiles: source } : {}),
    instruction: sourceRoot
      ? 'Propose exact source patches for the findings you can fix safely. Findings omit browser-normalized HTML on purpose: reconstructing normalized markup produces searches that do not exist in real source. Copy patch.search character-for-character from the shown sourceFiles excerpt, which preserves the original unquoted, minified or JSX formatting. Source files may be shown as targeted excerpts; every search string must come from the shown source text and appear exactly once in that file. Search only the exact element/tag shown in sourceFiles; do not rely on selectors alone when the markup is not visible. If an exact safe patch is not visible, put a snippet and guidance in snippets instead of guessing; never use ellipses in search.'
      : 'No source folder is linked. Return snippets and guidance only; do not invent file paths.',
  };

  const skillPrompt = buildSkillPrompt(skillIds);
  const text = await llmRequest([
    { role: 'system', content: skillPrompt ? `${AGENT_SYSTEM}\n\n${skillPrompt}` : AGENT_SYSTEM },
    { role: 'user', content: JSON.stringify(userPayload) },
  ]);

  const parsed = parseAgentJson(text);
  const config = getAgentConfig({ includeSecret: true });
  const fileMap = new Map(sourceFiles.map((f) => [f.rel, f]));
  const findingIds = new Set(selected.map((f) => f.id));
  const apiPatches = [];
  const warnings = [...(Array.isArray(parsed.warnings) ? parsed.warnings : [])];

  for (const raw of Array.isArray(parsed.patches) ? parsed.patches.slice(0, 24) : []) {
    if (!raw || typeof raw.file !== 'string' || typeof raw.search !== 'string' || typeof raw.replace !== 'string') {
      warnings.push('Dropped a malformed patch from the agent.');
      continue;
    }
    const file = fileMap.get(raw.file);
    if (!file) {
      warnings.push(`Dropped a patch for unknown file “${raw.file}”.`);
      continue;
    }
    if (!raw.search.trim()) {
      warnings.push(`Dropped an empty patch for ${raw.file}.`);
      continue;
    }
    if (raw.search === raw.replace) {
      warnings.push(`Dropped a no-op patch for ${raw.file}.`);
      continue;
    }
    const count = countOccurrences(file.content, raw.search);
    if (count !== 1) {
      warnings.push(`Dropped an ambiguous patch for ${raw.file} (target text appears ${count > 2 ? 'more than twice' : `${count} time${count === 1 ? '' : 's'}`}).`);
      continue;
    }
    if (!findingIds.has(raw.findingId)) {
      warnings.push(`Dropped a patch that did not reference a selected finding (${raw.file}).`);
      continue;
    }
    const targetFinding = selected.find((finding) => finding.id === raw.findingId);
    if (targetFinding?.rule_id === 'color-contrast' && ['review'].includes(targetFinding.severity || targetFinding.layer)) {
      warnings.push('Skipped an API color override for a review-layer contrast hint that needs visual judgment.');
      continue;
    }
    apiPatches.push({
      id: uid('patch'),
      findingId: raw.findingId,
      ruleId: selected.find((f) => f.id === raw.findingId)?.rule_id || 'unknown',
      file: raw.file,
      search: raw.search,
      replace: raw.replace,
      explanation: String(raw.explanation || 'Agent-proposed source change.'),
      confidence: ['high', 'medium', 'low'].includes(raw.confidence) ? raw.confidence : 'low',
      warning: String(raw.warning || 'Review this diff before applying it.'),
      before: raw.search,
      after: raw.replace,
    });
  }

  // Deterministic local patches are the authority for known rules (for example
  // a shared contrast token or redundant alt markup). Free API models can
  // propose syntactically valid but incomplete edits (such as raising opacity
  // only to .8), so prefer the validated local edit for those findings and
  // use the model patches only where the local engine has no deterministic fix.
  let localPatches = [];
  let localProposal = null;
  if (sourceRoot) {
    try {
      localProposal = buildLocalProposal({
        audit,
        findings,
        pages,
        selectedFindingIds: selected.map((finding) => finding.id),
        sourceRoot,
      });
      localPatches = localProposal.patches || [];
      if (localProposal.warnings?.length) warnings.push(...localProposal.warnings);
    } catch (error) {
      warnings.push(`Local deterministic source checks unavailable: ${truncate(error?.message || String(error), 200)}`);
    }
  }
  const localCoveredIds = new Set();
  for (const patch of localPatches) {
    if (patch.findingId) localCoveredIds.add(patch.findingId);
    for (const findingId of patch.coversFindingIds || []) localCoveredIds.add(findingId);
  }
  const droppedForLocal = apiPatches.filter((patch) => localCoveredIds.has(patch.findingId)).length;
  if (droppedForLocal) {
    warnings.push(`Replaced ${droppedForLocal} API model patch${droppedForLocal === 1 ? '' : 'es'} with deterministic local fix${droppedForLocal === 1 ? '' : 'es'} for the same findings so the applied edit cannot be partial.`);
  }
  const patches = [];
  const existingByKey = new Map();
  const coveredFindingIds = new Set();
  const addPatch = (patch) => {
    const ids = [patch.findingId, ...(patch.coversFindingIds || [])].filter(Boolean);
    const key = `${patch.file}|${patch.search}|${patch.replace}`;
    const existing = existingByKey.get(key);
    if (existing) {
      existing.coversFindingIds = [...new Set([...(existing.coversFindingIds || []), ...ids])];
      for (const findingId of ids) coveredFindingIds.add(findingId);
      return false;
    }
    const next = { ...patch, findingId: patch.findingId || ids[0] || null, coversFindingIds: [...new Set(ids)] };
    existingByKey.set(key, next);
    patches.push(next);
    for (const findingId of ids) coveredFindingIds.add(findingId);
    return true;
  };
  for (const patch of localPatches) addPatch(patch);
  for (const patch of apiPatches) {
    if (localCoveredIds.has(patch.findingId)) continue;
    addPatch(patch);
  }
  const addedLocal = localPatches.length;
  if (addedLocal && droppedForLocal === 0 && localPatches.some((patch) => !apiPatches.some((api) => api.findingId === patch.findingId))) {
    warnings.push(`Local deterministic fix engine contributed ${addedLocal} verified patch${addedLocal === 1 ? '' : 'es'} alongside the API model. Review confidence and warnings.`);
  }

  const snippets = (Array.isArray(parsed.snippets) ? parsed.snippets.slice(0, 20) : [])
    .map((raw) => ({
      findingId: raw.findingId,
      title: String(raw.title || 'Remediation guidance'),
      summary: String(raw.summary || ''),
      code: raw.code ? String(raw.code) : null,
      warning: String(raw.warning || ''),
    }))
    .filter((snippet) => !snippet.findingId || !coveredFindingIds.has(snippet.findingId));

  const patchedFindingIds = new Set(coveredFindingIds);
  for (const finding of selected) {
    if (patchedFindingIds.has(finding.id)) continue;
    if (snippets.some((s) => s.findingId === finding.id)) continue;
    const recipe = getRecipe(finding.rule_id, finding);
    snippets.push({
      findingId: finding.id,
      title: finding.title,
      summary: recipe.summary,
      code: recipe.code,
      warning: recipe.warning || 'Review this guidance in context.',
    });
  }

  return {
    mode: 'llm',
    model: config.model,
    summary: String(parsed.summary || `Prepared ${patches.length} patch(es) and ${snippets.length} guidance item(s).`),
    patches,
    snippets,
    warnings: [...new Set(warnings)],
    targets,
    sourceRoot,
  };
}

export async function draftProposal({ auditId, findingIds = [], preferLlm = null, skillIds = [], instructions = '' }) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  if (audit.status !== 'complete') throw new Error('Wait for the audit to finish before asking for fixes.');
  const findings = getFindings(auditId);
  const pages = getPages(auditId);
  const selected = findingIds.length
    ? findings.filter((f) => findingIds.includes(f.id))
    : findings.filter((f) => ['critical', 'serious', 'moderate'].includes(f.severity));
  if (!selected.length) throw new Error('Select at least one finding to fix.');

  const config = getAgentConfig();
  const sourceRoot = audit.source_root || null;
  const wantsLlm = preferLlm === true || (preferLlm !== false && config.mode === 'llm' && config.configured);

  if (wantsLlm) {
    try {
      const result = await buildLlmProposal({ audit, findings, pages, selected, sourceRoot, skillIds: normalizeSkillIds(skillIds), instructions });
      return createProposal({
        auditId, mode: 'llm', summary: result.summary, patches: result.patches,
        snippets: result.snippets, warnings: result.warnings, targets: result.targets,
        model: result.model,
      });
    } catch (error) {
      const fallback = buildLocalProposal({ audit, findings, pages, selectedFindingIds: selected.map((f) => f.id), sourceRoot });
      const detail = String(error?.message || error).replace(/\.\s*$/, '');
      fallback.warnings.push(`LLM agent unavailable: ${detail}. Used the local fix engine instead.`);
      return createProposal({ auditId, ...fallback });
    }
  }

  const result = buildLocalProposal({ audit, findings, pages, selectedFindingIds: selected.map((f) => f.id), sourceRoot });
  return createProposal({ auditId, ...result });
}

/**
 * Assign a guidance-only proposal back to the bot. The bot re-drafts the same
 * findings with the selected skills (and an LLM when configured), then updates
 * the original card so the normal review/apply controls are still in one place.
 */
export async function assignProposalToBot(proposalId, { skillIds = [] } = {}) {
  const proposal = getProposal(proposalId);
  if (!proposal) throw new Error('Proposal not found.');
  if (proposal.status !== 'draft') throw new Error('Only draft proposals can be assigned to the bot.');
  const findingIds = [...new Set([
    ...(proposal.targets || []).map((target) => target.findingId),
    ...(proposal.snippets || []).map((snippet) => snippet.findingId),
  ].filter(Boolean))];
  if (!findingIds.length) throw new Error('This proposal has no findings to assign.');

  const drafted = await draftProposal({
    auditId: proposal.audit_id,
    findingIds,
    preferLlm: true,
    skillIds,
  });
  const warnings = [...new Set(drafted.warnings || [])];
  updateProposal(proposal.id, {
    summary: drafted.summary,
    patches: drafted.patches,
    snippets: drafted.snippets,
    warnings,
    targets: drafted.targets?.length ? drafted.targets : proposal.targets,
    mode: drafted.mode,
    model: drafted.model,
  });
  deleteProposal(drafted.id);
  appendEvent(proposal.audit_id, `DAXA re-drafted proposal ${proposal.id} with ${drafted.patches?.length || 0} patch(es).`, 'info');
  return getProposal(proposal.id);
}

function verificationSourceFor(audit) {
  if (!audit.source_root) return null;
  const root = audit.source_root;
  if (!fs.existsSync(root)) return null;
  if (audit.source_type === 'folder') {
    return { sourceType: 'folder', source: root, entry: audit.options?.entry || undefined };
  }
  if (audit.source_type === 'file') {
    return { sourceType: 'folder', source: root, entry: path.basename(audit.source) };
  }
  if (audit.source_type === 'html') {
    return { sourceType: 'folder', source: root, entry: 'index.html' };
  }
  // A live URL can only be verified against a local preview, not the deployed site.
  if (fs.existsSync(path.join(root, 'index.html'))) {
    return { sourceType: 'folder', source: root, entry: 'index.html', localPreview: true };
  }
  return null;
}

export function proposalReview(proposal) {
  const patches = Array.isArray(proposal?.patches) ? proposal.patches : [];
  const targets = Array.isArray(proposal?.targets) ? proposal.targets : [];
  const reasons = [];
  const lowConfidence = patches.filter((patch) => !['high'].includes(String(patch.confidence || '').toLowerCase()));
  if (lowConfidence.length) {
    reasons.push(`${lowConfidence.length} patch${lowConfidence.length === 1 ? ' is' : 'es are'} medium or low confidence.`);
  }
  const patchedFindings = new Set();
  for (const patch of patches) {
    if (patch.findingId) patchedFindings.add(patch.findingId);
    for (const findingId of patch.coversFindingIds || []) patchedFindings.add(findingId);
  }
  const uncovered = targets.filter((target) => target.findingId && !patchedFindings.has(target.findingId));
  if (uncovered.length) {
    reasons.push(`${uncovered.length} targeted finding${uncovered.length === 1 ? ' has' : 's have'} no source patch.`);
  }
  const patchCounts = new Map();
  for (const patch of patches) {
    const findingIds = [...new Set([patch.findingId, ...(patch.coversFindingIds || [])].filter(Boolean))];
    for (const findingId of findingIds) {
      patchCounts.set(findingId, (patchCounts.get(findingId) || 0) + (Number(patch.coversNodes) || 1));
    }
  }
  const partial = targets.filter((target) => (
    target.findingId
    && Number(target.nodeCount) > 0
    && (patchCounts.get(target.findingId) || 0) < Number(target.nodeCount)
  ));
  if (partial.length) {
    reasons.push(`${partial.length} targeted finding${partial.length === 1 ? ' has' : 's have'} fewer patches than affected instances.`);
  }
  return {
    required: reasons.length > 0,
    reasons,
    lowConfidence: lowConfidence.length,
    uncovered: uncovered.length,
    partial: partial.length,
  };
}

export async function applyProposal(proposalId, { acknowledgeReview = false } = {}) {
  const proposal = getProposal(proposalId);
  if (!proposal) throw new Error('Proposal not found.');
  if (proposal.status !== 'draft') throw new Error(`This proposal is already ${proposal.status}.`);
  if (!proposal.patches?.length) throw new Error('This proposal contains guidance only; there are no source patches to apply.');
  const review = proposalReview(proposal);
  if (review.required && !acknowledgeReview) {
    const error = new Error(`Review required before applying: ${review.reasons.join(' ')}`);
    error.statusCode = 409;
    error.code = 'REVIEW_REQUIRED';
    error.reasons = review.reasons;
    throw error;
  }
  const requestedAudit = getAudit(proposal.audit_id);
  if (!requestedAudit) throw new Error('Audit not found.');
  // Verification audits share their source with the original run. Attach the
  // patch and the new verification scan to the root audit so repeated fixes do
  // not build a nested "verification · verification" chain.
  const audit = rootAuditFor(requestedAudit) || requestedAudit;
  if (!audit.source_root) throw new Error('Link a local source folder before applying fixes.');

  const result = applyPatches(audit.source_root, proposal.patches, proposal.id);
  const patchedFindingIds = new Set();
  for (const patch of proposal.patches) {
    if (patch.findingId) patchedFindingIds.add(patch.findingId);
    for (const findingId of patch.coversFindingIds || []) patchedFindingIds.add(findingId);
  }
  const assessmentsApplied = applyProposalAssessments(proposal, { excludeFindingIds: patchedFindingIds });
  let changeSet = null;
  let snapshotError = null;
  try {
    changeSet = createChangeSetSnapshot({ audit, proposal, result });
  } catch (error) {
    // The source patch and its rollback backups are already safe; report a
    // snapshot failure instead of pretending the review folder exists.
    snapshotError = truncate(error?.message || String(error), 300);
    appendEvent(audit.id, `Source patched, but the local before/after review folder could not be created: ${snapshotError}`, 'warn');
  }
  const applyRecord = {
    ...result,
    appliedAt: Date.now(),
    sourceRoot: audit.source_root,
    proposalId: proposal.id,
    auditId: audit.id,
    projectKey: projectKeyForAudit(audit),
    scope: 'project',
    changeSet,
    snapshotError,
    assessmentsApplied,
    review: {
      required: review.required,
      acknowledged: review.required ? acknowledgeReview : false,
      reasons: review.reasons,
    },
  };
  updateProposal(proposal.id, { status: 'applied', apply: applyRecord });
  clearAuditOutcome(audit.id);
  if (requestedAudit.id !== audit.id) clearAuditOutcome(requestedAudit.id);
  appendEvent(audit.id, `Applied ${proposal.patches.length} patch(es) to ${result.files.length} source file(s).${changeSet ? ` Review folder: ${changeSet.folder}` : ''}`, 'info');

  const verificationSource = verificationSourceFor(audit);
  if (verificationSource) {
    const options = {
      ...(audit.options || {}),
      html: undefined,
      entry: verificationSource.entry,
      maxPages: Math.min(Number(audit.options?.maxPages) || 1, 5),
      crawl: false,
      verificationOfProposal: proposal.id,
    };
    delete options.html;
    const newAudit = createAuditRecord({
      userId: audit.user_id || null,
      sourceType: verificationSource.sourceType,
      source: verificationSource.source,
      sourceRoot: verificationSource.source,
      projectName: audit.projectName ? `${audit.projectName} · verification` : 'Verification scan',
      standard: audit.standard,
      options,
      verificationOf: audit.id,
      status: 'queued',
    });
    updateProposal(proposal.id, {
      status: 'verifying',
      verificationAuditId: newAudit.id,
      verification: {
        scope: verificationSource.localPreview ? 'local-preview' : 'local-target',
        message: verificationSource.localPreview
          ? 'Patched the linked source. Re-scanning the local preview now; deploy to the live URL afterward.'
          : 'Patched the source. Re-scanning the target now.',
        auditId: newAudit.id,
      },
    });
    startAudit(newAudit, { verification: true });
    return { proposal: getProposal(proposal.id), applied: result, verificationAuditId: newAudit.id };
  }

  updateProposal(proposal.id, {
    status: 'applied',
    verification: {
      verified: false,
      scope: 'manual-deploy',
      message: 'Source patched. This is a live URL, so deploy the change and run a new audit to verify the rendered site.',
      appliedAt: Date.now(),
    },
  });
  return { proposal: getProposal(proposal.id), applied: result, verificationAuditId: null };
}

export function rejectProposal(proposalId) {
  const proposal = getProposal(proposalId);
  if (!proposal) throw new Error('Proposal not found.');
  if (['verified', 'applied'].includes(proposal.status)) throw new Error('This proposal has already been applied.');
  updateProposal(proposalId, { status: 'rejected' });
  return getProposal(proposalId);
}

/** Accept guidance-only output without pretending that source was changed. */
export function acceptProposal(proposalId) {
  const proposal = getProposal(proposalId);
  if (!proposal) throw new Error('Proposal not found.');
  if (proposal.status !== 'draft') throw new Error(`This proposal is already ${proposal.status}.`);
  updateProposal(proposalId, { status: 'accepted' });
  appendEvent(proposal.audit_id, `Accepted guidance for proposal ${proposal.id}; no source files were changed.`, 'info');
  return getProposal(proposalId);
}

export async function testAgentConnection() {
  const config = getAgentConfig();
  if (config.mode !== 'llm') return { ok: true, mode: 'local', message: 'Local fix engine is ready. No external API is used.' };
  if (!config.configured) {
    if (config.provider === 'opencode') {
      throw new Error('OpenCode desktop is not available. Start OpenCode, then try again.');
    }
    if (config.openRouter && !config.hasApiKey) {
      throw new Error('OpenRouter requires an API key. Add your OpenRouter key in Agent settings, save, then try again.');
    }
    throw new Error('Add an OpenAI-compatible base URL and model first.');
  }
  const started = Date.now();
  const text = await llmRequest([{ role: 'user', content: 'Reply with the single word OK.' }], { temperature: 0, jsonMode: false });
  return {
    ok: true,
    mode: 'llm',
    provider: config.provider,
    model: config.model,
    freeModel: Boolean(config.freeModel),
    latencyMs: Date.now() - started,
    reply: truncate(text, 100),
  };
}

export async function agentChat(auditId, messages = [], { skillIds = [], mode = null } = {}) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  const findings = getFindings(auditId);
  const pages = getPages(auditId);
  const config = getAgentConfig();
  const requestedMode = mode === 'llm' || mode === 'local' ? mode : config.mode;
  const useLlm = requestedMode === 'llm' && config.configured;
  const sourceRoot = audit.source_root || null;
  let project = null;
  try { project = getProjectData(auditId); } catch { /* best-effort project snapshots */ }
  const topRawFindings = findings.filter((f) => f.severity !== 'review').slice(0, 12);
  const source = useLlm && sourceRoot
    ? sourceContext(sourceRoot, {
      ...(config.provider === 'opencode' ? { maxTotal: 500_000, maxFile: 250_000 } : {}),
      findings: topRawFindings,
    })
    : '';
  if (requestedMode === 'llm' && !config.configured) {
    throw new Error(config.provider === 'opencode'
      ? 'The OpenCode API is not available. Start OpenCode or update the DAXA agent configuration, or switch this conversation to Local.'
      : config.openRouter && !config.hasApiKey
        ? 'OpenRouter requires an API key. Add it in Agent settings, or switch this conversation to Local.'
        : 'The API model is not configured. Add an endpoint and model in Agent settings, or switch this conversation to Local.');
  }
  const skillPrompt = buildSkillPrompt(skillIds);
  const question = String(messages.filter((m) => m.role === 'user').at(-1)?.content || '').slice(0, 4000);
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const wantsAda = /\b(ada|access board|built environment|ramp|parking|door|restroom|signage|title ii|title iii|section 508)\b/i.test(question);
  const adaReferences = question && wantsAda
    ? searchAda(question, { limit: 3 }).map((result) => ({
      id: result.id,
      citation: result.citation,
      title: result.title,
      chapter: result.chapterTitle,
      snippet: result.snippet,
      url: result.url,
    }))
    : [];
 
  const context = {
    target: audit.source,
    standard: audit.standard,
    summary: audit.summary,
    linkedSourceFolder: sourceRoot,
    projectFolder: project?.projectFolder || null,
    ...(source ? { sourceFiles: source } : {}),
    topFindings: topRawFindings
      .map((f) => {
        const page = pageById.get(f.page_id);
        return {
          id: f.id, rule: f.rule_id, title: f.title, severity: f.severity, wcag: f.wcag,
          page: page?.route || routeLabel(page?.url),
          instances: f.nodes?.length,
          solution: getRecipe(f.rule_id, f).summary,
        };
      }),
    adaReferences,
    manualReviewReminder: 'Automated checks cannot establish ADA or WCAG compliance. Keyboard and assistive-technology testing are still required.',
  };

  if (useLlm) {
    const text = await llmRequest([
      { role: 'system', content: `${AGENT_SYSTEM}\n\nYou are now answering a question in chat. Do not return JSON. Be concise, concrete, and honest about uncertainty. Use the audit context provided. The adaReferences field is the U.S. Access Board ADA Standards for the built environment; cite it only when relevant, and never present it as a web-content conformance claim.${skillPrompt ? `\n\n${skillPrompt}` : ''}` },
      { role: 'user', content: `Audit context:\n${JSON.stringify(context)}\n\nQuestion: ${question || 'What should I fix first?'}` },
    ], { temperature: 0.2, jsonMode: false });
    return { mode: 'llm', model: config.model, answer: text, references: adaReferences };
  }

  const top = context.topFindings.slice(0, 5);
  const activeSkillIds = normalizeSkillIds(skillIds);
  const selectedSkills = listAgentSkills().filter((skill) => activeSkillIds.includes(skill.id));
  const referenceText = adaReferences.length
    ? `\n\nRelated ADA Standards references (built environment):\n${adaReferences.map((reference) => `- ${reference.citation}\n  ${reference.url}`).join('\n')}`
    : '';
  const skillText = selectedSkills.length
    ? `Active skills: ${selectedSkills.map((skill) => skill.name).join(', ')}.\n\n`
    : '';
  const answer = top.length
    ? `${skillText}I am using the local accessibility skill library (no external model is configured).\n\nStart with these high-impact findings:\n${top.map((f, i) => `${i + 1}. ${f.title} — ${f.severity}, ${f.instances} instance${f.instances === 1 ? '' : 's'} on ${f.page || 'the page'}.\n   ${f.solution}`).join('\n')}\n\nSelect findings and choose “Draft fix plan” to get reviewable patches, or use Fix everything to assign the whole audit to DAXA. The agent only edits local source after approval, and it re-scans the target. Automated findings are a floor, not a compliance certificate.${referenceText}`
    : `No confirmed findings were stored for this audit. Check the manual review tab; automation may not have covered the page structure.${referenceText}`;

  return { mode: 'local', model: 'local skill library', answer, references: adaReferences };
}

export function getProposalDetail(proposalId) {
  return getProposal(proposalId);
}

function walkFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(abs, out);
    else if (entry.isFile()) out.push(abs);
  }
  return out;
}

/** Reconstruct applied-file metadata for proposals created before apply_json existed. */
function backfillApply(proposal, audit) {
  if (proposal.apply) return proposal.apply;
  if (!['applied', 'verifying', 'verified', 'needs-review', 'rolled-back'].includes(proposal.status)) return null;
  const backupRoot = path.join(BACKUP_DIR, proposal.id);
  if (!fs.existsSync(backupRoot)) return null;
  const files = walkFiles(backupRoot);
  if (!files.length) return null;
  const proposalAudit = getAudit(proposal.audit_id) || audit;
  const firstStat = fs.statSync(files[0]);
  const backups = files.map((abs) => ({
    file: path.relative(backupRoot, abs).replaceAll('\\', '/'),
    backup: path.relative(BACKUP_DIR, abs).replaceAll('\\', '/'),
  }));
  const apply = {
    applied: proposal.patches?.length || backups.length,
    files: backups.map((item) => item.file),
    backups,
    backedUpAt: firstStat.mtimeMs,
    appliedAt: proposal.updated_at || firstStat.mtimeMs,
    sourceRoot: proposalAudit?.source_root || null,
    proposalId: proposal.id,
    reconstructed: true,
  };
  updateProposal(proposal.id, { apply });
  return apply;
}

function appliedProposals(auditId, audit = null) {
  const owner = audit || getAudit(auditId);
  if (!owner) throw new Error('Audit not found.');
  const projectKey = projectKeyForAudit(owner);
  const projectAudits = listAudits(10000).filter((item) => projectKeyForAudit(item) === projectKey);
  const seen = new Set();
  const applied = projectAudits
    .flatMap((projectAudit) => getProposals(projectAudit.id))
    .filter((proposal) => {
      if (seen.has(proposal.id)) return false;
      seen.add(proposal.id);
      return true;
    })
    .map((proposal) => {
      const proposalAudit = getAudit(proposal.audit_id) || owner;
      const apply = backfillApply(proposal, proposalAudit);
      if (!apply) return null;
      if (!['applied', 'verifying', 'verified', 'needs-review', 'rolled-back'].includes(proposal.status)) return null;
      return { ...proposal, apply, projectKey };
    })
    .filter(Boolean);
  applied.sort((a, b) => (a.apply.appliedAt || a.created_at) - (b.apply.appliedAt || b.created_at));
  return applied;
}

function changeSummary(proposal, step) {
  const apply = proposal.apply || {};
  return {
    id: proposal.id,
    auditId: proposal.audit_id,
    projectKey: proposal.projectKey || null,
    scope: 'project',
    step,
    status: proposal.status,
    summary: proposal.summary || '',
    mode: proposal.mode,
    model: proposal.model,
    createdAt: proposal.created_at,
    updatedAt: proposal.updated_at,
    appliedAt: apply.appliedAt || proposal.updated_at,
    sourceRoot: apply.sourceRoot || null,
    files: apply.files || [],
    backupCount: apply.backups?.length || 0,
    changeSet: apply.changeSet || null,
    snapshotError: apply.snapshotError || null,
    rolledBackAt: apply.rolledBackAt || null,
    canRollback: proposal.status !== 'verifying' && proposal.status !== 'rolled-back' && Boolean(apply.backups?.length),
    warnings: proposal.warnings || [],
    verification: proposal.verification || null,
    targets: (proposal.targets || []).map((target) => ({
      findingId: target.findingId,
      ruleId: target.ruleId,
      title: target.title,
      severity: target.severity,
      pageUrl: target.pageUrl,
    })),
    patches: (proposal.patches || []).map((patch) => ({
      id: patch.id,
      findingId: patch.findingId,
      ruleId: patch.ruleId,
      file: patch.file,
      explanation: patch.explanation,
      confidence: patch.confidence,
      before: truncate(patch.before || patch.search || '', 4000),
      after: truncate(patch.after || patch.replace || '', 4000),
    })),
  };
}

export function getAgentWorkspace(auditId) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  const findings = getFindings(auditId);
  const pages = getPages(auditId);
  const sourceRoot = audit.source_root || null;
  let project = null;
  try { project = getProjectData(auditId); } catch { /* project snapshots are best-effort */ }
  const sourceFiles = sourceRoot ? collectSourceFiles(sourceRoot, { maxFiles: 250, readContent: false }) : [];
  const files = sourceFiles.map((file) => {
    const slash = file.rel.lastIndexOf('/');
    return {
      rel: file.rel,
      name: slash >= 0 ? file.rel.slice(slash + 1) : file.rel,
      dir: slash >= 0 ? file.rel.slice(0, slash) : '.',
      ext: file.ext,
      bytes: file.bytes ?? file.content.length,
    };
  });
  const folderCounts = new Map();
  for (const file of files) folderCounts.set(file.dir, (folderCounts.get(file.dir) || 0) + 1);
  const folders = [...folderCounts.entries()]
    .map(([dir, count]) => ({ dir, count }))
    .sort((a, b) => a.dir.localeCompare(b.dir));

  const changes = appliedProposals(auditId, audit)
    .map((proposal, index) => changeSummary(proposal, index + 1))
    .reverse();
  const filesChanged = new Set(changes.flatMap((change) => change.files));

  return {
    audit: {
      id: audit.id,
      projectName: audit.project_name || audit.source,
      source: audit.source,
      sourceType: audit.source_type,
      sourceRoot,
      standard: audit.standard,
      status: audit.status,
      createdAt: audit.created_at,
      summary: audit.summary || null,
    },
    sourceRoot,
    project,
    files,
    folders,
    changes,
    skills: listAgentSkills(),
    agent: getAgentConfig(),
    stats: {
      findings: findings.length,
      critical: findings.filter((finding) => finding.severity === 'critical').length,
      pages: pages.length,
      sourceFiles: files.length,
      changes: changes.length,
      filesChanged: filesChanged.size,
      lastChangeAt: changes[0]?.appliedAt || null,
    },
  };
}

/**
 * Apply every viable finding in one checked change set. The proposal and every
 * touched file are backed up before a single write, so the whole step can be
 * rolled back from the Changes timeline.
 */
/**
 * Save DAXA's assessment/guidance as a solved manual solution for every finding
 * in a proposal that does not have a source patch. This lets Global fix finish
 * all findings with a reviewable DAXA commit even on URL audits with no source.
 */
function applyProposalAssessments(proposal, { excludeFindingIds = null } = {}) {
  const audit = getAudit(proposal.audit_id);
  if (!audit) return 0;
  const existing = getFindingSolutions(audit.id);
  const snippetsByFinding = new Map();
  for (const snippet of proposal.snippets || []) {
    if (!snippet?.findingId) continue;
    if (!snippetsByFinding.has(snippet.findingId)) snippetsByFinding.set(snippet.findingId, []);
    snippetsByFinding.get(snippet.findingId).push(snippet);
  }
  const findingIds = [...new Set([
    ...(proposal.targets || []).map((target) => target.findingId),
    ...(proposal.snippets || []).map((snippet) => snippet.findingId),
  ].filter(Boolean))];
  let applied = 0;
  for (const findingId of findingIds) {
    if (excludeFindingIds?.has(findingId)) continue;
    if (existing.get(findingId)?.status === 'solved') continue;
    const snippets = snippetsByFinding.get(findingId) || [];
    let solution = snippets.map((snippet) => {
      const parts = [
        snippet.title ? `DAXA assessment: ${snippet.title}` : 'DAXA assessment',
        snippet.summary || '',
        snippet.code ? `Suggested code / replacement:\n${snippet.code}` : '',
        snippet.warning ? `Check: ${snippet.warning}` : '',
      ].filter(Boolean);
      return parts.join('\n');
    }).join('\n\n').trim();
    if (!solution) {
      const finding = getFindings(audit.id).find((item) => item.id === findingId);
      const recipe = finding ? getRecipe(finding.rule_id, finding) : null;
      solution = recipe
        ? [recipe.title || 'DAXA assessment', recipe.summary || '', recipe.code || '', recipe.warning ? `Check: ${recipe.warning}` : ''].filter(Boolean).join('\n')
        : 'DAXA assessment recorded; review the finding evidence and apply the recommended remediation.';
    }
    solution = solution.slice(0, 8000);
    saveFindingSolution({ auditId: audit.id, findingId, userId: null, solution, status: 'solved' });
    appendFindingSolutionHistory({
      auditId: audit.id, findingId, userId: null, solution, status: 'solved', action: 'daxa-assessment',
    });
    existing.set(findingId, { finding_id: findingId, status: 'solved', solution });
    applied += 1;
  }
  if (applied) {
    try { syncProjectOutputFile(audit.id); } catch { /* output manifest refresh is best-effort */ }
    appendEvent(audit.id, `Global fix saved DAXA assessment solutions for ${applied} finding(s).`, 'info');
  }
  return applied;
}

export async function applyAllFixes({ auditId, skillIds = [], mode = null } = {}) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  if (audit.status !== 'complete') throw new Error('Wait for the audit to finish before applying fixes.');
  const findings = getFindings(auditId).filter((finding) => (finding.nodes?.length || 0) > 0);
  if (!findings.length) throw new Error('There are no findings to apply.');

  appendEvent(auditId, `DAXA is drafting a fix-all plan for ${findings.length} finding(s).`, 'info');
  const proposal = await draftProposal({
    auditId,
    findingIds: findings.map((finding) => finding.id),
    preferLlm: mode === 'llm' ? true : mode === 'local' ? false : null,
    skillIds: normalizeSkillIds(skillIds),
  });
  if (!proposal.patches?.length) {
    const guidanceOnly = !audit.source_root;
    const assessmentsApplied = applyProposalAssessments(proposal);
    if (assessmentsApplied) updateProposal(proposal.id, { status: 'accepted' });
    appendEvent(
      auditId,
      guidanceOnly
        ? `Global fix prepared DAXA assessments and solved ${assessmentsApplied} of ${findings.length} finding(s) because this URL audit has no linked source file.`
        : `Fix-all found no source patch; DAXA assessment solutions were saved for ${assessmentsApplied} finding(s).`,
      'info',
    );
    return {
      proposal: getProposal(proposal.id),
      applied: null,
      verificationAuditId: null,
      drafted: proposal,
      guidanceOnly,
      assessmentsApplied,
    };
  }
  const review = proposalReview(proposal);
  if (review.required) {
    appendEvent(auditId, `Fix-all paused for review: ${review.reasons.join(' ')}`, 'warn');
    return {
      proposal,
      applied: null,
      verificationAuditId: null,
      drafted: proposal,
      reviewRequired: true,
      reviewReasons: review.reasons,
    };
  }
  appendEvent(auditId, `Fix-all drafted ${proposal.patches.length} patch(es) across ${new Set(proposal.patches.map((patch) => patch.file)).size} file(s).`, 'info');
  const result = await applyProposal(proposal.id);
  return { ...result, drafted: proposal, assessmentsApplied: result.applied?.assessmentsApplied ?? result.assessmentsApplied ?? 0 };
}

/**
 * Restore the source to the state before the selected step. The selected step
 * and every later applied step are reverted newest-first so overlapping files
 * end up in the correct pre-step state.
 */
export async function rollbackProposal({ auditId, proposalId } = {}) {
  const audit = getAudit(auditId);
  if (!audit) throw new Error('Audit not found.');
  const ordered = appliedProposals(auditId, audit);
  const targetIndex = ordered.findIndex((proposal) => proposal.id === proposalId);
  if (targetIndex < 0) throw new Error('That applied change was not found.');
  const toRollback = ordered.slice(targetIndex);

  for (const step of toRollback) {
    if (step.status !== 'verifying' || !step.verification_audit_id) continue;
    const scan = getAudit(step.verification_audit_id);
    if (scan && ['queued', 'running'].includes(scan.status)) {
      throw new Error('A verification scan is still running. Wait for it to finish before rolling back.');
    }
  }

  const plan = [];
  for (let index = toRollback.length - 1; index >= 0; index -= 1) {
    const step = toRollback[index];
    const root = step.apply?.sourceRoot || audit.source_root;
    if (!root || !fs.existsSync(root)) throw new Error('The source folder for this change set no longer exists.');
    for (const backup of step.apply.backups || []) {
      const backupAbs = path.resolve(BACKUP_DIR, backup.backup);
      if (!fs.existsSync(backupAbs)) throw new Error(`Backup missing for ${backup.file}. Cannot roll back safely.`);
      const targetAbs = path.resolve(root, backup.file);
      if (!isPathInside(root, targetAbs)) throw new Error(`Refusing to restore outside the linked source folder: ${backup.file}`);
      plan.push({ step, backup, backupAbs, targetAbs, root });
    }
  }

  const restored = new Set();
  for (const item of plan) {
    fs.mkdirSync(path.dirname(item.targetAbs), { recursive: true });
    const tmp = `${item.targetAbs}.wcga-rollback`;
    fs.copyFileSync(item.backupAbs, tmp);
    fs.renameSync(tmp, item.targetAbs);
    restored.add(item.backup.file);
  }

  const rolledBackAt = Date.now();
  for (const step of toRollback) {
    updateProposal(step.id, {
      status: 'rolled-back',
      apply: { ...(step.apply || {}), rolledBackAt, rolledBackBy: proposalId },
    });
  }
  clearAuditOutcome(auditId);
  clearAuditOutcome(rootAuditFor(audit)?.id || auditId);
  appendEvent(auditId, `Rolled back ${toRollback.length} change step(s); restored ${restored.size} file(s).`, 'warn');
  return {
    rolledBack: toRollback.map((step) => step.id),
    restored: [...restored],
    workspace: getAgentWorkspace(auditId),
  };
}
