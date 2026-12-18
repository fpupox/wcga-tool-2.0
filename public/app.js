/* WCAG Tool — local-first accessibility audit workbench */

const SCAN_SCOPE_KEY = 'wcga.scanScope';

function loadScanPreference() {
  try {
    const value = localStorage.getItem(SCAN_SCOPE_KEY);
    if (value === 'screen' || value === 'linked') return { scope: value, remember: true };
  } catch { /* local storage can be unavailable */ }
  return { scope: 'screen', remember: false };
}

function saveScanPreference(scope, remember) {
  try {
    if (remember) localStorage.setItem(SCAN_SCOPE_KEY, scope === 'linked' ? 'linked' : 'screen');
    else localStorage.removeItem(SCAN_SCOPE_KEY);
  } catch { /* local storage can be unavailable */ }
}

const scanPreference = loadScanPreference();

const WCGA_CONFIG = window.WCGA_CONFIG || {};
const SUPABASE_URL = String(WCGA_CONFIG.supabaseUrl || '').replace(/\/+$/, '');
const SUPABASE_KEY = String(WCGA_CONFIG.supabaseKey || '');
const SUPABASE_READY = Boolean(SUPABASE_URL && SUPABASE_KEY);
// Localhost servers can use server-side path pickers and patch local source
// folders. A remote-hosted deployment receives browser uploads instead.
const REMOTE_BROWSER = !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname || '');
const MAX_HTML_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_FOLDER_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_FOLDER_UPLOAD_FILES = 600;
const MAX_FOLDER_FILE_BYTES = 12 * 1024 * 1024;

function formatFileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

async function supabaseRequest(path, { method = 'GET', body, token, headers = {} } = {}) {
  if (!SUPABASE_READY) throw new Error('Supabase is not configured for this build.');
  const requestHeaders = { apikey: SUPABASE_KEY, ...headers };
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  if (body !== undefined && !requestHeaders['content-type']) requestHeaders['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(`${SUPABASE_URL}${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the authentication service. Check your connection and try again.');
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = (data && typeof data === 'object' && (data.error_description || data.msg || data.message || data.error))
      || `Authentication failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function sessionFromSupabaseAuth(data, fallbackName = '') {
  const user = data?.user || {};
  const metadata = user.user_metadata || {};
  const email = user.email || '';
  const emailName = email ? email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase()) : '';
  const expiresAt = Number(data?.expires_at) || (data?.expires_in ? Math.floor(Date.now() / 1000) + Number(data.expires_in) : 0);
  return {
    name: metadata.full_name || metadata.name || fallbackName || emailName || 'Reviewer',
    email,
    phone: user.phone || '',
    method: 'email',
    userId: user.id || '',
    access_token: data?.access_token || '',
    refresh_token: data?.refresh_token || '',
    expires_at: expiresAt,
    createdAt: Date.now(),
  };
}

async function supabaseSignIn(email, password) {
  return supabaseRequest('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
}

async function supabaseSignUp(email, password, name) {
  return supabaseRequest('/auth/v1/signup', {
    method: 'POST',
    body: { email, password, data: { full_name: name || '' } },
  });
}

async function ensureSupabaseSession() {
  const session = state.session;
  if (!SUPABASE_READY || !session) return session;
  if (!session.access_token && !session.refresh_token) return null;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (session.access_token && (!session.expires_at || Number(session.expires_at) > nowSeconds + 30)) return session;
  if (!session.refresh_token) return session;
  const data = await supabaseRequest('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    body: { refresh_token: session.refresh_token },
  });
  const next = { ...sessionFromSupabaseAuth(data, session.name), createdAt: session.createdAt || Date.now() };
  state.session = next;
  saveSession(next);
  return next;
}

const state = {
  route: parseRoute(),
  workspaceTarget: null,
  session: loadSession(),
  standard: loadStandard(),
  audits: null,
  auditsLoading: false,
  auditsError: null,
  projectFilter: 'all',
  projectQuery: '',
  projectFormOpen: false,
  projectPage: 1,
  projectPageSize: 6,
  projectView: 'cards',
  projectEdit: null,
  projectEditTrigger: null,
  currentAuditId: null,
  detail: null,
  live: null,
  auditLoading: false,
  auditError: null,
  settings: null,
  account: null,
  accountLoading: false,
  profileOpen: false,
  profileTrigger: null,
  profileAvatarDraft: '',
  recipes: null,
  recipesError: null,
  ada: {
    status: null,
    error: null,
    loading: false,
    query: '',
    chapter: 'all',
    mode: null,
    results: [],
    searching: false,
    section: null,
    sectionError: null,
    sectionErrorId: null,
    sectionLoading: false,
    refreshing: false,
  },
  loginError: null,
  loginNotice: null,
  loginNext: null,
  auth: {
    mode: 'login',
    method: 'email',
    step: 1,
    draft: { name: '', email: '', phone: '', password: '', code: '' },
  },
  toolsSelection: null,
  tools: {
    contrastFg: '#14171c',
    contrastBg: '#fffdf8',
    visionMode: 'none',
    visionPage: 0,
  },
  selected: new Set(),
  filter: { q: '', severity: 'all', layer: 'all', device: 'all' },
  showProcess: false,
  findingAnswers: {},
  workflowIntroSeen: {},
  solutionDraft: null,
  solutionText: '',
  daxaOpen: false,
  drawer: null,
  drawerTrigger: null,
  agentChat: [],
  chatPending: false,
  busy: false,
  auditPoll: null,
  agentPoll: null,
  menuOpen: false,
  focusAfterRender: null,
  projectData: null,
  projectDataError: '',
  projectDataTrigger: null,
  form: {
    sourceType: 'url',
    targets: { url: '', folder: '', file: '', html: '' },
    folderManual: false,
    standard: loadStandard(),
    scanScope: scanPreference.scope,
    rememberScanScope: scanPreference.remember,
    viewports: ['desktop', 'tablet', 'mobile'],
    includeBestPractices: true,
    interactionStates: true,
    engines: ['chromium'],
    headed: false,
    agentSourceRoot: '',
    entry: '',
    htmlUpload: null,
    folderUpload: null,
  },
};

function loadSession() {
  try {
    const value = JSON.parse(localStorage.getItem('wcga.session') || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

function saveSession(session) {
  try {
    if (session) localStorage.setItem('wcga.session', JSON.stringify(session));
    else localStorage.removeItem('wcga.session');
  } catch { /* local storage can be unavailable */ }
}

function loadStandard() {
  try {
    const value = localStorage.getItem('wcga.standard');
    if (value === 'wcag21aa') return 'ada-title-ii';
    if (value === 'wcag20aa') return 'section508';
    return PROFILE_OPTIONS.some(([id]) => id === value) ? value : 'wcag22aa';
  } catch { return 'wcag22aa'; }
}

function saveStandard(value) {
  try { localStorage.setItem('wcga.standard', value); } catch { /* ignore */ }
}

const PRINCIPLES = {
  '1': 'Perceivable',
  '2': 'Operable',
  '3': 'Understandable',
  '4': 'Robust',
  '508': 'Section 508 ICT requirements',
};

const SEVERITY_LABEL = {
  critical: 'Critical',
  serious: 'Serious',
  moderate: 'Moderate',
  minor: 'Minor',
  review: 'Needs review',
};

const SEVERITY_ORDER = ['critical', 'serious', 'moderate', 'minor', 'review'];

const LAYER_LABEL = {
  axe: 'Automated',
  review: 'Needs review',
  'best-practice': 'Best practice',
  custom: 'Heuristic check',
};

const STATUS_LABEL = {
  queued: 'Queued',
  running: 'Scanning',
  complete: 'Complete',
  failed: 'Failed',
  draft: 'Draft',
  applied: 'Applied',
  verifying: 'Verifying',
  verified: 'Verified',
  'needs-review': 'Needs review',
  accepted: 'Accepted',
  rejected: 'Rejected',
  'rolled-back': 'Rolled back',
};

const SOURCE_LABEL = {
  url: 'Live URL',
  folder: 'Local folder',
  file: 'HTML file',
  html: 'Pasted HTML',
};

const PROFILE_OPTIONS = [
  ['wcag22aa', 'WCAG 2.2 AA — Recommended'],
  ['ada-title-ii', 'ADA Title II — WCAG 2.1 AA'],
  ['ada-title-iii', 'ADA Title III — Accessibility assessment'],
  ['section508', 'Section 508 — WCAG 2.0 A/AA + ICT'],
];
const PROFILE_LABEL = Object.fromEntries(PROFILE_OPTIONS);
PROFILE_LABEL['wcag21aa'] = 'ADA Title II — WCAG 2.1 AA';

const TOOL_GROUPS = [
  {
    id: 'testing',
    label: 'Testing tools',
    items: [
      { id: 'contrast', label: 'Contrast', icon: 'contrast', description: 'Check WCAG ratios, HEX values and nearest passing colors.' },
      { id: 'typography', label: 'Typography', icon: 'typography', description: 'Review the measured type scale, leading, line length and heading outline.' },
      { id: 'vision', label: 'Vision Simulator', icon: 'eye', description: 'Preview evidence through color-vision, cataract and blur filters.' },
      { id: 'monitoring', label: 'Automatic Monitoring', icon: 'activity', description: 'Compare project runs, regressions and open-source CI recipes.' },
    ],
  },
  {
    id: 'inspect',
    label: 'Inspect tools',
    items: [
      { id: 'alt-text', label: 'Alt-Text', icon: 'image', description: 'Review image alternatives and missing text equivalents.' },
      { id: 'headings', label: 'Headings', icon: 'heading', description: 'Review heading order, empty headings and page structure.' },
      { id: 'language', label: 'Language', icon: 'globe', description: 'Review page and content language declarations.' },
      { id: 'touch-targets', label: 'Touch Targets', icon: 'target', description: 'Review target-size findings for pointer input.' },
      { id: 'focus-order', label: 'Focus Order', icon: 'keyboard', description: 'Review focus visibility and keyboard order evidence.' },
      { id: 'landmarks', label: 'Landmarks', icon: 'landmarks', description: 'Review page regions and landmark structure.' },
    ],
  },
];
const TOOL_LABEL = Object.fromEntries(TOOL_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item.label])));
const TOOL_DESCRIPTION = Object.fromEntries(TOOL_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item.description])));
const ALL_TOOL_IDS = TOOL_GROUPS.flatMap((group) => group.items.map((item) => item.id));
const TOOL_SELECTION_KEY = 'wcga.toolSelection';
const INSPECT_RULES = {
  'alt-text': ['image-alt', 'input-image-alt', 'object-alt', 'role-img-alt', 'custom-alt-quality'],
  headings: ['heading-order', 'empty-heading', 'page-has-heading-one'],
  language: ['html-has-lang', 'html-lang-valid', 'valid-lang'],
  'touch-targets': ['target-size'],
  'focus-order': ['custom-focus-visible', 'focus-order-semantics', 'tabindex', 'scrollable-region-focusable'],
  landmarks: ['landmark-one-main', 'region', 'landmark-unique', 'landmark-banner-is-top-level', 'landmark-main-is-top-level', 'landmark-no-duplicate-banner', 'landmark-no-duplicate-contentinfo', 'landmark-no-duplicate-main', 'landmark-complementary-is-top-level'],
};

function currentToolSelection() {
  if (!state.toolsSelection) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(TOOL_SELECTION_KEY) || 'null'); } catch { saved = null; }
    state.toolsSelection = Array.isArray(saved)
      ? new Set(saved.filter((id) => ALL_TOOL_IDS.includes(id)))
      : new Set(ALL_TOOL_IDS);
  }
  return state.toolsSelection;
}

function saveToolSelection() {
  try { localStorage.setItem(TOOL_SELECTION_KEY, JSON.stringify([...currentToolSelection()])); } catch { /* local storage may be unavailable */ }
}

function updateToolSettingsUi() {
  const selection = currentToolSelection();
  const count = document.getElementById('tools-selected-count');
  if (count) count.textContent = `${selection.size} of ${ALL_TOOL_IDS.length} selected`;
  const summaryCount = document.getElementById('audit-tools-summary-count');
  if (summaryCount) summaryCount.textContent = selection.size === ALL_TOOL_IDS.length ? `All ${ALL_TOOL_IDS.length} tools` : `${selection.size} of ${ALL_TOOL_IDS.length} tools`;
  const selectAll = document.querySelector('[data-action="tools-select-all"]');
  if (selectAll) {
    selectAll.disabled = false;
    selectAll.textContent = selection.size === ALL_TOOL_IDS.length ? 'Unselect all' : 'Select all';
  }
  document.querySelectorAll('[data-tool-setting]').forEach((input) => {
    input.checked = selection.has(input.dataset.toolSetting);
    input.closest('.tool-setting')?.classList.toggle('selected', input.checked);
  });
  for (const group of TOOL_GROUPS) {
    const groupCount = group.items.filter((item) => selection.has(item.id)).length;
    const label = document.querySelector(`[data-tool-group-count="${group.id}"]`);
    if (label) label.textContent = `${groupCount} of ${group.items.length} included`;
  }
}

function auditToolSelection(detail) {
  const stored = detail?.audit?.options?.tools;
  const valid = Array.isArray(stored) ? stored.filter((id) => TOOL_LABEL[id]) : null;
  return new Set(valid || ALL_TOOL_IDS);
}

function toolFindings(detail, tool) {
  const rules = INSPECT_RULES[tool] || [];
  return (detail?.findings || []).filter((finding) => rules.includes(finding.rule_id));
}

function profileLabel(audit) {
  if (!audit) return 'Accessibility audit';
  return audit.summary?.profileLabel || PROFILE_LABEL[audit.profile] || PROFILE_LABEL[audit.standard] || 'Accessibility audit';
}

function profileTechnicalLabel(audit) {
  const profile = audit?.profile || '';
  if (profile === 'section508' || audit?.standard === 'wcag20aa') return 'WCAG 2.0 A/AA';
  if (profile === 'ada-title-ii' || profile === 'ada-title-iii' || audit?.standard === 'wcag21aa') return 'WCAG 2.1 AA';
  return 'WCAG 2.2 AA';
}

function pageViewLabel(page) {
  const interaction = page?.meta?.interaction?.label;
  const suffix = interaction
    ? ` · ${String(interaction).slice(0, 38)}${String(interaction).length > 38 ? '…' : ''}`
    : '';
  return `${page?.viewport || 'page'}${suffix}`;
}


const ICONS = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21h-4v-.2a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3v-4h.2a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.4 7 7.2 4.2l.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6V3h4v.2a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1z"/>',
  robot: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 3h6"/><circle cx="9" cy="13" r="1"/><circle cx="15" cy="13" r="1"/><path d="M9.5 16.5h5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  tools: '<path d="M14.7 6.3a4 4 0 0 0-5.1 5.1L3 18l3 3 6.6-6.6a4 4 0 0 0 5.1-5.1l-2.4 2.4-2.4-2.4z"/><path d="M16 3h5v5"/>',
  contrast: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" stroke="none"/>',
  typography: '<path d="M4 6h16M9 6v13M15 6v13M7 19h5M13 19h5"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/>',
  activity: '<path d="M3 12h4l2.5-6 5 13 2.5-7H21"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-5-5L5 20"/>',
  heading: '<path d="M5 5v14M15 5v14M5 12h10"/><path d="M18 9h3v10"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M6 14h.01M9 14h.01M15 14h.01M18 14h.01M10 17h4"/>',
  landmarks: '<path d="M4 21V9l8-5 8 5v12"/><path d="M8 21v-7h8v7M9 10h.01M15 10h.01"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r=".7" fill="currentColor"/><circle cx="3.5" cy="12" r=".7" fill="currentColor"/><circle cx="3.5" cy="18" r=".7" fill="currentColor"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><rect x="14" y="14" width="7" height="7" rx="1.2"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  scale: '<path d="M12 3v18M7 21h10M5 7h14"/><path d="m7 7-3.2 7.2a3.6 3.6 0 0 0 6.4 0L7 7Zm10 0-3.2 7.2a3.6 3.6 0 0 0 6.4 0L17 7Z"/>',
  wand: '<path d="m15 4 5 5M4 20l12-12 4 4L8 24z" transform="translate(0 -2)"/><path d="M6 4v3M4.5 5.5h3M18 16v2M17 17h2"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.4 8.6-2 5.8-5.8 2 2-5.8 5.8-2z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  refresh: '<path d="M20 11a8.1 8.1 0 0 0-14.8-4.2L3 9"/><path d="M3 4v5h5"/><path d="M4 13a8.1 8.1 0 0 0 14.8 4.2L21 15"/><path d="M21 20v-5h-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>',
  download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M5 19h14"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  alert: '<path d="M12 3 2.5 20h19L12 3z"/><path d="M12 9v5M12 17.5v.5"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  refresh: '<path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 8.2A7 7 0 0 1 19 12M4.9 15.8A7 7 0 0 0 18 12"/>',
  play: '<path d="m8 5 11 7-11 7z"/>',
  spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 4l-4 16"/>',
  bug: '<path d="M8 5a4 4 0 0 1 8 0"/><rect x="6" y="7" width="12" height="13" rx="5"/><path d="M3 11h3M18 11h3M3 16h3M18 16h3M9 7l-2-3M15 7l2-3"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18-3-3.5-3-14.5 0-18z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.3 3 7.7 7.5 9 4.5-1.3 7.5-4.7 7.5-9V6L12 3z"/><path d="m9 12 2 2 4-4"/>',
  chat: '<path d="M4 5h16v11H8l-4 4V5z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  screen: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 7h.01M10 7h.01M13 7h.01M7 13h7M7 16h5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  phone: '<path d="M8 3h3l1.5 5-2 1.5a15 15 0 0 0 4 4L16 11.5 21 13v3a2 2 0 0 1-2 2A16 16 0 0 1 6 5a2 2 0 0 1 2-2z"/>',
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (!el.querySelector('svg')) el.innerHTML = icon(el.dataset.icon);
  });
}

const esc = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const truncate = (value = '', max = 160) => {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`;

const fmtDate = (ts) => {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

const fmtShortDate = (ts) => {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const fmtTime = (ts) => new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });

function sourceLabel(audit) {
  if (!audit) return 'Audit';
  if (audit.options?.uploaded) {
    if (audit.source_type === 'html') return 'Uploaded HTML';
    if (audit.source_type === 'folder') return 'Uploaded folder';
  }
  if (audit.source_type === 'html') return 'Pasted HTML';
  if (audit.source_type === 'url') return 'Live URL';
  return audit.source_type === 'folder' ? 'Local folder' : 'Local HTML file';
}

function shortTarget(audit) {
  if (!audit) return 'Audit';
  if (audit.source_type === 'html') return 'Pasted HTML';
  if (audit.source_type === 'url') {
    try {
      const u = new URL(audit.source);
      return `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`;
    } catch { return audit.source; }
  }
  return String(audit.source || '').split(/[\\/]/).filter(Boolean).pop() || audit.source;
}

function fullTarget(audit) {
  if (!audit) return '';
  if (audit.options?.originalName) return audit.options.originalName;
  return audit.source_type === 'html' ? 'Pasted HTML' : audit.source;
}

function targetDisplay(audit, text = fullTarget(audit)) {
  if (audit?.source_type === 'url' && /^https?:\/\//i.test(audit.source || '')) {
    return `<a class="target-link" href="${esc(audit.source)}" target="_blank" rel="noopener">View live site ${icon('external')}</a>`;
  }
  return `<span class="target">${esc(text)}</span>`;
}

function severityBadge(severity) {
  const sev = SEVERITY_LABEL[severity] ? severity : 'review';
  return `<span class="badge ${esc(sev)}"><span class="dot"></span>${esc(SEVERITY_LABEL[sev])}</span>`;
}

function statusBadge(status, label = null) {
  const cls = status === 'complete' || status === 'verified' ? 'success'
    : status === 'failed' || status === 'needs-review' ? 'critical'
      : status === 'running' || status === 'verifying' ? 'best-practice'
        : status === 'draft' || status === 'queued' ? 'neutral' : 'neutral';
  return `<span class="badge ${cls}">${esc(label || STATUS_LABEL[status] || status)}</span>`;
}

function findingFixBadge(status) {
  if (status === 'verified') return '<span class="badge success">Fixed · verified</span>';
  if (status === 'needs-review') return '<span class="badge moderate">Fix needs review</span>';
  if (status === 'verifying') return '<span class="badge best-practice">Verifying fix</span>';
  if (status === 'applied') return '<span class="badge neutral">Applied · verification pending</span>';
  return '';
}

function layerChip(layer) {
  return `<span class="chip layer">${esc(LAYER_LABEL[layer] || layer || 'check')}</span>`;
}

function wcagChips(findings, max = 3) {
  const all = [...new Set(findings.flatMap((f) => f.wcag || []))];
  const shown = all.slice(0, max);
  return shown.map((sc) => `<span class="chip wcag">WCAG ${esc(sc)}</span>`).join('')
    + (all.length > max ? `<span class="chip soft">+${all.length - max}</span>` : '');
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length || parts[0] === 'home') return { name: 'landing' };
  if (parts[0] === 'login') return { name: 'login' };
  if (parts[0] === 'workspace') {
    const section = ['projects', 'tools', 'agent'].includes(parts[1]) ? parts[1] : 'projects';
    return { name: 'workspace', section };
  }
  if (parts[0] === 'projects' || parts[0] === 'audits' || parts[0] === 'dashboard') {
    return { name: 'workspace', section: 'projects' };
  }
  if (parts[0] === 'new') return { name: 'workspace', section: 'projects', focusForm: true };
  if (parts[0] === 'audit') {
    const requestedTab = parts[2] === 'agent' ? 'findings' : parts[2];
    const tab = ['findings', 'solutions', 'tools', 'manual', 'pages'].includes(requestedTab) ? requestedTab : 'findings';
    const tool = tab === 'tools' && parts[3] ? decodeURIComponent(parts[3]) : null;
    return { name: 'audit', id: parts[1], tab, tool, legacyProcess: parts[2] === 'agent' };
  }
  if (parts[0] === 'recipes') return { name: 'recipes' };
  if (parts[0] === 'tools') return { name: 'workspace', section: 'tools' };
  if (parts[0] === 'ada') {
    const sectionId = parts[1] === 's' && parts[2] ? decodeURIComponent(parts.slice(2).join('/')) : null;
    return { name: 'ada', sectionId };
  }
  if (parts[0] === 'settings' || parts[0] === 'agent') return { name: 'workspace', section: 'agent' };
  if (parts[0] === 'account') return { name: 'account' };
  if (parts[0] === 'about') return { name: 'landing' };
  return { name: 'landing' };
}

function navigate(hash) {
  if (location.hash === hash) {
    state.route = parseRoute();
    render();
    return;
  }
  location.hash = hash;
}

function focusRouteMain() {
  if (state.route.focusForm) return;
  const main = document.getElementById('main');
  if (!main) return;
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
  if (SUPABASE_READY && state.session) {
    try {
      const session = await ensureSupabaseSession();
      if (session?.access_token) headers.authorization = `Bearer ${session.access_token}`;
    } catch {
      expireSession('Your session expired. Sign in again to continue.');
      throw new Error('Your session expired. Sign in again to continue.');
    }
  }
  const response = await fetch(path, { ...options, headers });
  const type = response.headers.get('content-type') || '';
  let data;
  try {
    data = type.includes('application/json') ? await response.json() : await response.text();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = (data && typeof data === 'object' && data.error) || (typeof data === 'string' && data) || `Request failed (${response.status})`;
    if (response.status === 401 && SUPABASE_READY && state.session) {
      expireSession('Your session expired. Sign in again to continue.');
      throw new Error('Your session expired. Sign in again to continue.');
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

function expireSession(message) {
  saveSession(null);
  state.session = null;
  state.audits = null;
  state.auditsError = null;
  state.detail = null;
  state.currentAuditId = null;
  state.selected?.clear?.();
  state.loginNext = null;
  resetAuth();
  state.loginError = message || null;
  closeDrawer();
  setMenu(false);
  navigate('#/login');
}

window.addEventListener('wcga-auth-expired', () => {
  if (state.session) expireSession('Your session expired. Sign in again to continue.');
  else if (parseRoute().name !== 'login') navigate('#/login');
});

async function pickNativeFolder() {
  const result = await api('/api/system/pick-folder', { method: 'POST' });
  return result?.path || '';
}

function toast(message, type = 'info', timeout = 5200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'spark';
  node.innerHTML = `<span class="icon">${icon(iconName)}</span><span>${esc(message)}</span><button type="button" aria-label="Dismiss notification">×</button>`;
  node.querySelector('button').addEventListener('click', () => node.remove());
  root.appendChild(node);
  setTimeout(() => { node.style.opacity = '0'; node.style.transition = 'opacity .2s'; setTimeout(() => node.remove(), 220); }, timeout);
}

async function loadAudits(force = false) {
  if (state.auditsLoading) return;
  if (state.audits && !force) return;
  state.auditsLoading = true;
  try {
    const data = await api('/api/audits?limit=40');
    if (!data || typeof data !== 'object' || !Array.isArray(data.audits)) {
      throw new Error('The local audit server is not available.');
    }
    state.audits = data.audits;
    state.auditsError = null;
  } catch (error) {
    state.auditsError = error.message;
    state.audits = state.audits || [];
  } finally {
    state.auditsLoading = false;
  }
}

async function loadSettings(force = false) {
  if (state.settings && !force) return;
  try {
    const data = await api('/api/settings/agent');
    state.settings = data && typeof data === 'object' && data.config
      ? data.config
      : { mode: 'local', configured: false };
  } catch { state.settings = state.settings || { mode: 'local', configured: false }; }
}

async function loadAccount(force = false) {
  if (state.account && !force) return;
  if (state.accountLoading) return;
  state.accountLoading = true;
  try {
    const data = await api('/api/settings/account');
    state.account = data.account;
    if (!state.account.ownerName && state.session?.name) state.account.ownerName = state.session.name;
    if (!state.account.email && state.session?.email) state.account.email = state.session.email;
  } catch {
    state.account = state.account || { ownerName: '', email: '', phone: '', paymentMethod: '', paymentReference: '', billingEmail: '', username: '', firstName: '', lastName: '', avatar: '' };
  } finally {
    state.accountLoading = false;
    updateProfileChrome();
  }
}

function profileNameParts(account = state.account || {}) {
  const first = String(account.firstName || '').trim();
  const last = String(account.lastName || '').trim();
  if (first || last) return { first, last };
  const owner = String(account.ownerName || '').trim();
  if (!owner) return { first: '', last: '' };
  const parts = owner.split(/\s+/);
  return { first: parts.shift() || '', last: parts.join(' ') };
}

function profileDisplayName(account = state.account || {}) {
  const { first, last } = profileNameParts(account);
  const full = [first, last].filter(Boolean).join(' ');
  const placeholder = (value) => !value || /^reviewer$/i.test(value.trim());
  if (full && !placeholder(full)) return full;
  const session = String(state.session?.name || '').trim();
  return placeholder(session) ? '' : session;
}

function updateProfileChrome() {
  const trigger = document.querySelector('[data-action="open-profile"]');
  if (!trigger) return;
  const avatar = trigger.querySelector('[data-profile-avatar]');
  const src = state.account?.avatar || '';
  const label = profileDisplayName() || 'Profile';
  if (avatar) {
    avatar.replaceChildren();
    if (src) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = src;
      img.addEventListener('error', () => {
        avatar.replaceChildren();
        avatar.innerHTML = icon('user');
      }, { once: true });
      avatar.appendChild(img);
    } else {
      avatar.innerHTML = icon('user');
    }
  }
  trigger.title = label;
  trigger.setAttribute('aria-label', label === 'Profile' ? 'Open profile' : `Open profile for ${label}`);
}

async function openProfileModal(trigger) {
  if (state.profileOpen) return;
  if (state.drawer) closeDrawer();
  if (state.projectEdit) closeProjectEditor();
  state.profileOpen = true;
  state.profileTrigger = trigger || null;
  trigger?.setAttribute('aria-expanded', 'true');
  if (!state.account) await loadAccount();
  state.profileAvatarDraft = state.account?.avatar || '';
  renderProfileModal();
}

function closeProfileModal({ restoreFocus = true } = {}) {
  if (!state.profileOpen) return;
  state.profileOpen = false;
  state.profileAvatarDraft = '';
  const root = document.getElementById('overlay-root');
  if (root?.querySelector('.profile-backdrop')) root.innerHTML = '';
  document.body.classList.remove('drawer-open');
  const trigger = state.profileTrigger || document.querySelector('[data-action="open-profile"]');
  state.profileTrigger = null;
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger?.focus();
}

function profileLargeAvatar(src) {
  if (src) return `<img src="${esc(src)}" alt="">`;
  return `<span data-profile-large-initials class="profile-avatar-fallback">${icon('user')}</span>`;
}

function renderProfileModal() {
  const root = document.getElementById('overlay-root');
  if (!root) return;
  const account = state.account || {};
  const { first, last } = profileNameParts(account);
  const email = String(account.email || state.session?.email || '').trim();
  const username = String(account.username || '').trim();
  const src = state.profileAvatarDraft || '';
  root.innerHTML = `<div class="drawer-backdrop project-edit-backdrop profile-backdrop" data-action="profile-backdrop">
    <section class="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title">
      <header class="profile-head">
        <h2 id="profile-title">Profile</h2>
        <button class="icon-button close" type="button" data-action="profile-close" aria-label="Close profile">${icon('close')}</button>
      </header>
      <form class="profile-form" data-form="profile">
        <div class="profile-avatar-block">
          <div class="profile-avatar-large">
            ${profileLargeAvatar(src)}
            <button class="profile-avatar-edit" type="button" data-action="profile-avatar" aria-label="Change profile photo" title="Change profile photo">${icon('edit')}</button>
          </div>
        </div>
        <input type="file" id="profile-avatar-input" accept="image/png,image/jpeg,image/webp,image/gif" data-profile-avatar-input hidden>
        <div class="profile-field">
          <span class="profile-label">Email</span>
          <div class="profile-email-view" data-profile-email-view>
            <span data-profile-email-value>${esc(email || 'No email set')}</span>
            <button type="button" class="profile-edit-link" data-action="profile-edit-email">Edit</button>
          </div>
          <div class="profile-email-editor" data-profile-email-editor hidden>
            <input class="input" id="profile-email" type="email" value="${esc(email)}" autocomplete="email" disabled>
            <button class="btn small" type="button" data-action="profile-email-done">Done</button>
          </div>
        </div>
        <div class="profile-field">
          <label for="profile-username">Username</label>
          <input class="input" id="profile-username" type="text" value="${esc(username)}" autocomplete="username" placeholder="username" maxlength="60">
        </div>
        <div class="profile-grid-2">
          <div class="profile-field"><label for="profile-first-name">First name</label><input class="input" id="profile-first-name" data-profile-name-input type="text" value="${esc(first)}" autocomplete="given-name" maxlength="80"></div>
          <div class="profile-field"><label for="profile-last-name">Last name</label><input class="input" id="profile-last-name" data-profile-name-input type="text" value="${esc(last)}" autocomplete="family-name" maxlength="80"></div>
        </div>
        <div class="profile-foot">
          <button class="btn primary profile-update" type="submit">Update profile</button>
          <a class="profile-account-link" href="#/account" data-action="profile-account-link">Billing &amp; payment</a>
          <button class="profile-delete" type="button" data-action="profile-delete">Delete account</button>
        </div>
      </form>
    </section>
  </div>`;
  document.body.classList.add('drawer-open');
  hydrateIcons(root);
  setTimeout(() => document.getElementById('profile-username')?.focus(), 50);
}

function readAvatarFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      reject(new Error('Choose a PNG, JPEG, WebP or GIF image.'));
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('Choose an image smaller than 8 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('That image could not be read.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That image could not be read.'));
      img.onload = () => {
        try {
          const size = 256;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          const scale = Math.max(size / img.width, size / img.height);
          const width = Math.max(1, Math.round(img.width * scale));
          const height = Math.max(1, Math.round(img.height * scale));
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, Math.round((size - width) / 2), Math.round((size - height) / 2), width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        } catch {
          reject(new Error('That image could not be prepared.'));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function updateProfileAvatarPreview() {
  const box = document.querySelector('.profile-avatar-large');
  if (!box) return;
  const edit = box.querySelector('.profile-avatar-edit');
  box.querySelectorAll('img, [data-profile-large-initials]').forEach((node) => node.remove());
  const placeholder = document.createElement('span');
  if (state.profileAvatarDraft) {
    const img = document.createElement('img');
    img.src = state.profileAvatarDraft;
    img.alt = '';
    box.insertBefore(img, edit);
  } else {
    placeholder.dataset.profileLargeInitials = '';
    placeholder.className = 'profile-avatar-fallback';
    placeholder.innerHTML = icon('user');
    box.insertBefore(placeholder, edit);
  }
}

async function saveProfileForm(form, button) {
  if (!state.account) state.account = {};
  const email = String(form.querySelector('#profile-email')?.value || '').trim();
  const username = String(form.querySelector('#profile-username')?.value || '').trim();
  const firstName = String(form.querySelector('#profile-first-name')?.value || '').trim();
  const lastName = String(form.querySelector('#profile-last-name')?.value || '').trim();
  const ownerName = [firstName, lastName].filter(Boolean).join(' ') || state.account.ownerName || username || 'Reviewer';
  setButtonBusy(button, true, 'Saving…');
  try {
    const result = await api('/api/settings/account', {
      method: 'PUT',
      body: JSON.stringify({
        ownerName,
        email,
        username,
        firstName,
        lastName,
        avatar: state.profileAvatarDraft || '',
      }),
    });
    state.account = result.account;
    state.session = { ...(state.session || {}), name: ownerName, email };
    saveSession(state.session);
    updateProfileChrome();
    closeProfileModal();
    toast('Profile updated.', 'success', 4200);
    if (state.route.name === 'account') render();
  } catch (error) {
    toast(error.message, 'error', 7000);
    setButtonBusy(button, false);
  }
}

async function deleteProfileAccount() {
  if (!window.confirm('Delete this local profile? This clears your name, email, photo and billing details, signs you out, and leaves projects, audits and evidence on this machine.')) return;
  try {
    await api('/api/settings/account', { method: 'DELETE' });
    state.account = null;
    closeProfileModal({ restoreFocus: false });
    logout();
    toast('Local profile deleted. Projects and evidence were kept.', 'success', 6500);
  } catch (error) {
    toast(error.message, 'error', 7000);
  }
}

async function loadRecipes(force = false) {
  if (state.recipes && !force) return;
  try {
    const data = await api('/api/recipes');
    state.recipes = data.recipes || [];
    state.recipesError = null;
  } catch (error) {
    state.recipesError = error.message;
    state.recipes = state.recipes || [];
  }
}

async function loadAudit(id, { silent = false } = {}) {
  if (!id) return;
  const isCurrent = () => state.currentAuditId === id;
  if (!silent) {
    state.auditLoading = true;
    state.auditError = null;
    if (state.route.name === 'audit') render();
  }
  try {
    const detail = await api(`/api/audits/${encodeURIComponent(id)}`);
    if (!isCurrent()) return;
    state.detail = detail;
    state.live = detail.live || null;
    state.auditError = null;
    if (detail.live && ['queued', 'running'].includes(detail.live.status)) startAuditPolling(id);
    else stopAuditPolling();
  } catch (error) {
    if (!isCurrent()) return;
    state.auditError = error.message;
    state.detail = null;
  } finally {
    if (isCurrent()) {
      state.auditLoading = false;
      render();
    }
  }
}

function startAuditPolling(id) {
  stopAuditPolling();
  state.auditPoll = setInterval(async () => {
    try {
      const status = await api(`/api/audits/${encodeURIComponent(id)}/status`);
      state.live = status;
      if (state.route.name === 'audit' && state.route.id === id) updateProgressDom(status);
      if (status.status === 'complete' || status.status === 'failed') {
        stopAuditPolling();
        setTimeout(() => loadAudit(id, { silent: true }), 500);
      }
    } catch { /* transient */ }
  }, 1300);
}

function stopAuditPolling() {
  if (state.auditPoll) clearInterval(state.auditPoll);
  state.auditPoll = null;
}

function startAgentPolling() {
  if (state.agentPoll) clearInterval(state.agentPoll);
  state.agentPoll = null;
  const verifying = state.detail?.proposals?.find((p) => p.status === 'verifying' && p.verification_audit_id);
  if (!verifying) return;
  state.agentPoll = setInterval(async () => {
    try {
      const status = await api(`/api/audits/${encodeURIComponent(verifying.verification_audit_id)}/status`);
      if (status.status === 'complete' || status.status === 'failed') {
        if (state.agentPoll) clearInterval(state.agentPoll);
        state.agentPoll = null;
        setTimeout(() => loadAudit(state.currentAuditId, { silent: true }), 900);
      }
    } catch { /* transient */ }
  }, 2200);
}

function stopAgentPolling() {
  if (state.agentPoll) clearInterval(state.agentPoll);
  state.agentPoll = null;
}

function focusLoginField() {
  if (state.route.name !== 'login' || state.session) return;
  const auth = state.auth || {};
  const step = Number(auth.step) === 2 ? 2 : 1;
  const targetId = step === 2
    ? 'auth-password'
    : (auth.mode === 'signup' ? 'auth-name' : 'auth-email');
  const field = document.getElementById(targetId);
  if (field && !field.disabled) {
    field.focus({ preventScroll: true });
    field.select?.();
  }
}

function render() {
  const route = state.route;
  const publicRoute = ['landing', 'login'].includes(route.name);
  document.body.classList.toggle('landing-mode', publicRoute);
  if (!publicRoute && !state.session) {
    if (location.hash !== '#/login') {
      state.loginNext = location.hash;
      location.hash = '#/login';
    }
    return;
  }
  updateChrome();
  updateProfileChrome();
  const main = document.getElementById('main');
  if (!main) return;
  let html = '';
  if (route.name === 'landing') html = renderLanding();
  else if (route.name === 'login') html = renderLogin();
  else if (route.name === 'workspace') html = renderWorkspaceView();
  else if (route.name === 'audit') html = renderAuditView();
  else if (route.name === 'recipes') html = renderRecipesView();
  else if (route.name === 'ada') html = renderAdaView();
  else if (route.name === 'account') html = renderAccountView();
  else html = renderLanding();
  main.innerHTML = html;
  hydrateIcons(main);
  const projectCreate = main.querySelector('.project-create');
  if (projectCreate) projectCreate.addEventListener('toggle', () => { state.projectFormOpen = projectCreate.open; });
  applyFindingFilters();
  if (route.name === 'workspace') {
    applyProjectFilter();
    wireNewAuditDrop(main);
  }
  updateBulkbar();
  updateManualProgressDom();
  if (main.querySelector('.workflow-modal')) {
    setTimeout(() => main.querySelector('.workflow-modal [data-action="close-workflow-modal"]')?.focus({ preventScroll: true }), 60);
  }
  if (route.name === 'audit') startAgentPolling();
  if (state.focusAfterRender) {
    const target = document.getElementById(state.focusAfterRender);
    state.focusAfterRender = null;
    if (target) setTimeout(() => target.focus(), 60);
  }
  setupWorkspaceScroll();
  if (route.name === 'workspace' && state.workspaceTarget) {
    const target = state.workspaceTarget;
    if (document.getElementById(target)) {
      state.workspaceTarget = null;
      setTimeout(() => scrollToWorkspaceSection(target, { lock: false }), 0);
    }
  }
  if (state.drawer) renderDrawer();
  if (state.projectEdit) renderProjectEditor();
  syncDaxaDock();
  if (route.name === 'login' && !state.session) {
    setTimeout(() => {
      if (state.route.name === 'login' && !state.session) focusLoginField();
    }, 50);
  }
}

function syncDaxaDock() {
  const dock = document.getElementById('daxa-dock');
  if (!dock) return;
  const auditId = state.route.name === 'audit' && state.detail?.audit?.id ? state.detail.audit.id : '';
  const canShow = Boolean(state.session && auditId);
  dock.hidden = !canShow;
  if (!canShow) {
    state.daxaOpen = false;
    const mount = document.getElementById('daxa-mount');
    if (mount) {
      mount.innerHTML = '';
      delete mount.dataset.auditId;
    }
    return;
  }
  const panel = document.getElementById('daxa-panel');
  const launcher = document.getElementById('daxa-launcher');
  dock.classList.toggle('open', state.daxaOpen);
  if (panel) panel.hidden = !state.daxaOpen;
  if (launcher) {
    launcher.setAttribute('aria-expanded', String(state.daxaOpen));
    launcher.setAttribute('aria-label', state.daxaOpen ? 'Close DAXA accessibility agent' : 'Open DAXA accessibility agent');
    const label = launcher.querySelector('.daxa-bubble-label');
    if (label) label.textContent = state.daxaOpen ? 'Close DAXA' : 'Ask DAXA';
  }
  const mount = document.getElementById('daxa-mount');
  if (mount && mount.dataset.auditId !== auditId) {
    const configured = state.detail?.agent?.mode === 'llm' ? 'llm' : 'local';
    mount.dataset.auditId = auditId;
    mount.innerHTML = `<wcga-agent-chat audit-id="${esc(auditId)}" mode="${esc(configured)}"></wcga-agent-chat>`;
  }
}

let workspaceScrollRaf = null;
let workspaceScrollLock = null;

function setSideNavActive(key) {
  document.querySelectorAll('.side-nav a').forEach((a) => {
    const active = a.dataset.nav === key;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function scrollToWorkspaceSection(id, { lock = true } = {}) {
  const target = document.getElementById(id) || document.getElementById(`workspace-${id}`);
  if (!target) return false;
  const key = target.dataset.workspaceSection || id.replace(/^workspace-/, '');
  if (lock) workspaceScrollLock = { key, until: Date.now() + 1400 };
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  setSideNavActive(key);
  return true;
}

function updateWorkspaceActiveSection() {
  const sections = [...document.querySelectorAll('.workspace-section[data-workspace-section]')];
  if (!sections.length) return;
  if (workspaceScrollLock && Date.now() < workspaceScrollLock.until) {
    setSideNavActive(workspaceScrollLock.key);
    return;
  }
  workspaceScrollLock = null;
  const marker = window.scrollY + Math.min(220, window.innerHeight * 0.3);
  let active = sections[0];
  for (const section of sections) {
    const top = section.getBoundingClientRect().top + window.scrollY;
    if (top <= marker) active = section;
  }
  setSideNavActive(active.dataset.workspaceSection);
}

function onWorkspaceScroll() {
  if (workspaceScrollRaf) return;
  workspaceScrollRaf = requestAnimationFrame(() => {
    workspaceScrollRaf = null;
    updateWorkspaceActiveSection();
  });
}

function setupWorkspaceScroll() {
  window.removeEventListener('scroll', onWorkspaceScroll);
  if (state.route.name === 'workspace') {
    window.addEventListener('scroll', onWorkspaceScroll, { passive: true });
    updateWorkspaceActiveSection();
  }
}

function updateChrome() {
  const route = state.route;
  const navKey = route.name === 'workspace' ? (route.section || 'projects')
    : route.name === 'audit' ? 'projects'
      : route.name === 'ada' ? 'tools'
        : route.name;
  setSideNavActive(navKey);
  const crumbs = document.getElementById('crumbs');
  if (!crumbs) return;
  if (route.name === 'audit') {
    const title = state.detail?.audit ? (state.detail.audit.projectName || shortTarget(state.detail.audit)) : 'Project';
    crumbs.innerHTML = `<a href="#/workspace/projects">Projects</a><span class="sep">/</span><span class="current" title="${esc(title)}">${esc(title)}</span>`;
  } else if (route.name === 'workspace') {
    const labels = { projects: 'Projects', tools: 'Tools', agent: 'Agent' };
    const label = labels[route.section] || 'Projects';
    crumbs.innerHTML = `<a href="#/workspace">Workspace</a><span class="sep">/</span><span class="current">${esc(label)}</span>`;
  } else {
    crumbs.innerHTML = '';
  }
  const menu = document.querySelector('[data-action="toggle-menu"]');
  if (menu) menu.setAttribute('aria-expanded', String(state.menuOpen));
}

function pageHeader({ title, description, actions = '' }) {
  return `<header class="page-head">
    <div class="audit-title-row">
      <div>
        <h1 class="audit-title">${esc(title)}</h1>
        ${description ? `<div class="audit-sub">${description}</div>` : ''}
      </div>
      ${actions ? `<div class="head-actions">${actions}</div>` : ''}
    </div>
  </header>`;
}

function tabs(auditId, active, counts) {
  const tabs = [
    ['findings', 'Findings', counts.findings],
    ['solutions', 'Solutions', counts.solutions],
    ['tools', 'Tools', null],
    ['manual', 'Manual review', counts.manual],
    ['pages', 'Pages', counts.pages],
  ];
  return `<nav class="tabs" aria-label="Audit sections">
    ${tabs.map(([key, label, count]) => `<a class="tab" href="#/audit/${esc(auditId)}/${key}" ${active === key ? 'aria-current="page"' : ''}>${esc(label)}${count != null ? `<span class="count">${esc(count)}</span>` : ''}</a>`).join('')}
  </nav>`;
}

function featureList() {
  return `<div class="hero-points">
    <div class="hero-point"><strong>Evidence, not a score</strong><span>Annotated screenshots and affected-element crops for every finding.</span></div>
    <div class="hero-point"><strong>A solution for each problem</strong><span>Plain-language impact, steps, and copy-ready code tied to the rule.</span></div>
    <div class="hero-point"><strong>A fix agent with brakes</strong><span>Proposed patches, human approval, backups, and a re-scan to verify.</span></div>
  </div>`;
}

function humanizeTitle(value = '') {
  return String(value)
    .replace(/[_\-.]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, (char) => char.toUpperCase())
    .replace(/\bWcga\b/g, 'WCAG')
    .replace(/\bWcag\b/g, 'WCAG')
    .replace(/\bAda\b/g, 'ADA');
}

function deriveProjectNameClient(sourceType, source = '') {
  const raw = String(source || '').trim();
  if (sourceType === 'url') {
    try {
      const url = new URL(raw);
      const host = url.hostname.replace(/^www\./i, '');
      const baseHost = humanizeTitle(host.replace(/\.(com|org|gov|net|io|edu|co|us|dev|app)$/i, ''));
      const path = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, '').split('/').filter(Boolean).pop() || '';
      const cleanPath = humanizeTitle(path.replace(/\.[a-z0-9]{2,5}$/i, ''));
      if (cleanPath && !/^(index|home|default)$/i.test(cleanPath)) return `${cleanPath} · ${baseHost}`.slice(0, 120);
      return (baseHost || host).slice(0, 120);
    } catch { return raw.slice(0, 120) || 'Web project'; }
  }
  if (sourceType === 'html') return 'Pasted HTML project';
  const base = raw.split(/[\\/]/).filter(Boolean).pop() || 'Local project';
  if (sourceType === 'file') return humanizeTitle(base.replace(/\.[a-z0-9]{2,5}$/i, '')) || 'Local page';
  return humanizeTitle(base) || 'Local project';
}

function projectNameOf(audit) {
  return audit?.projectName || audit?.project_name || deriveProjectNameClient(audit?.source_type, audit?.source);
}

function sourceKey(audit) {
  if (!audit) return '';
  if (audit.source_type === 'url') {
    try {
      const url = new URL(audit.source);
      url.hash = '';
      url.search = '';
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      return `url:${url.origin.toLowerCase()}${pathname}`;
    } catch { return `url:${String(audit.source || '').toLowerCase()}`; }
  }
  if (audit.source_type === 'html') return `html:${audit.options?.projectKey || audit.id}`;
  return `${audit.source_type}:${String(audit.source || '').toLowerCase()}`;
}

function groupProjects(audits) {
  const groups = new Map();
  for (const audit of audits.filter((item) => !item.verificationOf)) {
    const key = sourceKey(audit);
    if (!groups.has(key)) groups.set(key, { key, runs: [] });
    groups.get(key).runs.push(audit);
  }
  return [...groups.values()].map((group) => {
    group.runs.sort((a, b) => b.created_at - a.created_at);
    group.latest = group.runs[0];
    return group;
  }).sort((a, b) => b.latest.created_at - a.latest.created_at);
}

function renderPublicHeader({ signedIn = false } = {}) {
  return `<header class="landing-nav">
    <a class="landing-brand" href="#/">
      <span class="brand-mark daxatech-mark" aria-hidden="true"><img src="/daxatech-logo.svg" alt=""></span>
      <span><strong>WCAG</strong><small>Accessibility workbench</small></span>
    </a>
    <nav class="landing-nav-links" aria-label="Public navigation">
      <button type="button" data-action="scroll-landing" data-target="landing-product">Product</button>
      <button type="button" data-action="scroll-landing" data-target="landing-tools">Tools</button>
      <button type="button" data-action="scroll-landing" data-target="landing-who">Who we are</button>
      <a href="#/ada">ADA reference</a>
    </nav>
    <div class="landing-nav-actions">
      <a class="btn small" href="${signedIn ? '#/workspace' : '#/login'}">${signedIn ? 'Open workspace' : 'Sign in'}</a>
    </div>
  </header>`;
}

function renderLanding() {
  const signedIn = Boolean(state.session);
  return `<div class="landing">
    ${renderPublicHeader({ signedIn })}
    <section class="landing-hero">
      <div class="landing-hero-copy">
        <h1 class="display">Find what blocks people.<br><em>Fix it. Prove it.</em></h1>
        <p class="lede">Audit a live page, a local build, or pasted HTML. See the evidence, get a concrete solution, let an approval-gated agent draft the change, then re-scan to verify the result.</p>
        <div class="landing-actions">
          <a class="btn accent" href="${signedIn ? '#/workspace' : '#/login'}">${signedIn ? 'Open workspace' : 'Sign in to the workbench'} ${icon('arrow')}</a>
          <button class="btn" type="button" data-action="scroll-landing" data-target="landing-product">See how it works</button>
        </div>
        <div class="landing-standard-row">
          <span>Built for</span>
          <span class="chip wcag">WCAG 2.2 AA</span>
          <span class="chip wcag">ADA Title II</span>
          <span class="chip wcag">Section 508</span>
        </div>
      </div>
      <div class="landing-hero-panel" aria-label="Product preview">
        <div class="landing-panel-top"><span class="dot"></span><span>checkout-flow</span><span class="status-pill">Verified fix</span></div>
        <div class="landing-preview-row"><span class="preview-label">Finding</span><strong>Button has no accessible name</strong><span class="chip soft">Critical</span></div>
        <div class="landing-preview-code"><span>−</span> &lt;button class="icon-button"&gt;×&lt;/button&gt;<br><span>+</span> &lt;button class="icon-button" aria-label="Remove item"&gt;×&lt;/button&gt;</div>
        <div class="landing-preview-footer"><span class="success-dot"></span>Target rules cleared · no new critical issue · re-scan recorded</div>
        <div class="landing-preview-metrics"><div><strong>18</strong><small>findings</small></div><div><strong>55</strong><small>manual criteria</small></div><div><strong>1</strong><small>verified fix</small></div></div>
      </div>
    </section>

    <section class="landing-section" id="landing-product" aria-labelledby="landing-product-title">
      <div class="section-head landing-section-head"><div><h2 id="landing-product-title">Detection is the start. A verified fix is the point.</h2></div><p>Every finding carries evidence, a solution and a route into a reviewable source change.</p></div>
      <div class="landing-feature-grid">
        <article class="landing-feature"><span class="landing-feature-icon">${icon('search')}</span><h3>Audit anywhere</h3><p>Public URLs, local folders, HTML files or pasted markup. Render the real page in Chromium, with desktop and mobile evidence.</p></article>
        <article class="landing-feature"><span class="landing-feature-icon">${icon('bug')}</span><h3>Evidence, not a score</h3><p>Annotated screenshots, affected elements, selectors, WCAG criteria and plain-language impact. No compliance percentage.</p></article>
        <article class="landing-feature"><span class="landing-feature-icon">${icon('book')}</span><h3>Solutions in the project</h3><p>The project library keeps each audited URL, its findings, solution guidance and manual review record together.</p></article>
        <article class="landing-feature"><span class="landing-feature-icon">${icon('spark')}</span><h3>An agent with brakes</h3><p>Draft a minimal source patch, review the diff, approve the write and keep a backup. The agent never edits silently.</p></article>
        <article class="landing-feature"><span class="landing-feature-icon">${icon('check')}</span><h3>Re-scan verification</h3><p>A fix is marked verified only when the targeted rule is gone and no new critical or serious rule appears.</p></article>
        <article class="landing-feature"><span class="landing-feature-icon">${icon('scale')}</span><h3>Official ADA reference</h3><p>Search the U.S. Access Board ADA Standards locally, with citations and a clear built-environment scope note.</p></article>
      </div>
    </section>

    <section class="landing-section landing-tools-section" id="landing-tools" aria-labelledby="landing-tools-title">
      <div class="section-head landing-section-head"><div><h2 id="landing-tools-title">More than a violation list.</h2></div><p>Bring design review into the same workspace as the audit.</p></div>
      <div class="landing-tool-grid">
        <article><span>01</span><h3>Contrast</h3><p>Check foreground and background pairs against AA and AAA thresholds.</p><small>Interactive</small></article>
        <article><span>02</span><h3>Vision simulator</h3><p>Preview the audited page through protanopia, deuteranopia, tritanopia, achromatopsia and blur approximations.</p><small>Evidence based</small></article>
        <article><span>03</span><h3>Typography</h3><p>See the body font, heading scale, family mix and small-text counts collected during the scan.</p><small>Measured</small></article>
      </div>
    </section>

    <section class="landing-who" id="landing-who" aria-labelledby="landing-who-title">
      <div><h2 id="landing-who-title">A small workbench for teams who care about the finish line.</h2></div>
      <div><p>WCAG Tool is an independent accessibility tool for practitioners, designers, developers and content teams. We focus on the part that usually gets lost between a scan and a shipped release: a change that can be reviewed, tested and verified.</p><p>We do not sell a compliance badge. We give you evidence, a solution and a safer route to the fix.</p><a class="btn" href="#/login">Enter the workbench ${icon('arrow')}</a></div>
    </section>

    <section class="landing-method" aria-labelledby="landing-method-title">
      <h2 id="landing-method-title">Audit → Evidence → Solution → Patch → Approve → Re-scan</h2>
      <div class="landing-method-steps"><span>Detect the barrier</span><span>Show the proof</span><span>Choose a fix</span><span>Review the diff</span><span>Write safely</span><span>Verify the result</span></div>
    </section>

    <footer class="landing-footer">
      <a class="landing-brand" href="#/">
        <span class="brand-mark daxatech-mark" aria-hidden="true"><img src="/daxatech-logo.svg" alt=""></span>
        <span><strong>WCAG</strong><small>by DaxaTech</small></span>
      </a>
      <p>Local-first. No overlays. No telemetry. Audit data stays in your project folder.</p>
      <div class="landing-footer-company">
        <strong>DaxaTech LLC</strong>
        <span>Digital design that performs.</span>
        <div class="landing-footer-links">
          <a href="https://daxatech.llc" target="_blank" rel="noopener">daxatech.llc</a>
          <a href="mailto:hello@daxatech.llc">hello@daxatech.llc</a>
          <a href="https://www.linkedin.com/company/daxatech" target="_blank" rel="noopener">LinkedIn</a>
        </div>
        <span class="landing-footer-copy">© 2026 DaxaTech LLC</span>
      </div>
    </footer>

  </div>`;
}

function renderLogin() {
  const signedIn = Boolean(state.session);
  const auth = state.auth;
  const mode = auth.mode === 'signup' ? 'signup' : 'login';
  const method = 'email';
  const step = Number(auth.step) === 2 ? 2 : 1;
  const draft = auth.draft;
  const modeLabel = mode === 'signup' ? 'Create account' : 'Sign in';
  const secondStepLabel = method === 'email' ? 'Password' : 'Verify';
  const fields = step === 1
    ? `${mode === 'signup' ? `<div class="field"><label for="auth-name">Your name</label><input class="input" id="auth-name" name="name" data-auth-field autocomplete="name" placeholder="Accessibility reviewer" value="${esc(draft.name)}" required autofocus></div>` : ''}
       ${method === 'email'
    ? `<div class="field"><label for="auth-email">Email address</label><input class="input" id="auth-email" name="email" type="email" data-auth-field autocomplete="email" placeholder="you@example.com" value="${esc(draft.email)}" required ${mode === 'signup' ? '' : 'autofocus'}></div>`
    : `<div class="field"><label for="auth-phone">Phone number</label><input class="input" id="auth-phone" name="phone" type="tel" data-auth-field autocomplete="tel" inputmode="tel" placeholder="+1 555 010 2030" value="${esc(draft.phone)}" required autofocus></div>`}`
    : method === 'email'
      ? `<input type="hidden" name="username" autocomplete="username" value="${esc(draft.email)}">
         <div class="field"><label for="auth-password">${mode === 'signup' ? 'Create a password' : 'Password'}</label><input class="input" id="auth-password" name="password" type="password" data-auth-field autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" placeholder="At least 8 characters" minlength="8" required autofocus></div>`
      : `<div class="field"><label for="auth-code">Verification code</label><input class="input mono" id="auth-code" name="code" type="text" data-auth-field autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="6-digit code" value="${esc(draft.code)}" required></div>
         <div class="auth-code-note"><strong>Mock code: 123456</strong><span>No SMS is sent in this local preview.</span></div>`;
  return `<div class="public-page login-page">
    <div class="login-top"><a class="landing-brand" href="#/"><span class="brand-mark daxatech-mark" aria-hidden="true"><img src="/daxatech-logo.svg" alt=""></span><span><strong>WCAG</strong><small>Accessibility workbench</small></span></a><a class="btn ghost small" href="#/">Back to site</a></div>
    <div class="login-card auth-card">
      <h1>${signedIn ? 'Welcome back.' : mode === 'signup' ? 'Create your workspace.' : 'Welcome back.'}</h1>
      <p>${signedIn ? 'Your projects, evidence and fix history are ready.' : mode === 'signup' ? 'Create your workspace with a real email address.' : 'Sign in with your email address to open your workspace.'}</p>
      ${state.loginError ? `<p class="form-error" role="alert">${esc(state.loginError)}</p>` : ''}
      ${state.loginNotice ? `<p class="form-notice" role="status">${esc(state.loginNotice)}</p>` : ''}
      ${signedIn ? `<div class="session-summary"><span class="avatar">${esc((state.session.name || 'R').slice(0, 1).toUpperCase())}</span><div><strong>${esc(state.session.name || 'Reviewer')}</strong><span>${esc(state.session.email || state.session.phone || 'Workspace account')}</span></div></div>
        <a class="btn accent wide" href="#/workspace">Continue to workspace ${icon('arrow')}</a>
        <button class="btn ghost wide" type="button" data-action="logout">Use a different profile</button>`
        : `<div class="auth-email-note">${icon('mail')} Secure email sign-in</div>
        <div class="auth-progress" aria-label="Account access step ${step} of 2">
          <span class="${step === 1 ? 'active' : 'done'}">1 <strong>Contact</strong></span>
          <span class="${step === 2 ? 'active' : ''}">2 <strong>${esc(secondStepLabel)}</strong></span>
        </div>
        <form class="login-form auth-form" data-form="auth">
          ${fields}
          <button class="btn accent wide" type="submit">${step === 1 ? 'Continue' : mode === 'signup' ? 'Create workspace' : 'Sign in'} ${icon('arrow')}</button>
          ${step === 2 ? `<button class="btn ghost wide" type="button" data-action="auth-back">Back</button>` : ''}
        </form>
        <p class="auth-switch">${mode === 'signup'
    ? `Already have an account? <button type="button" data-action="auth-mode" data-mode="login">Sign in</button>`
    : `New to this workspace? <button type="button" data-action="auth-mode" data-mode="signup">Create account</button>`}</p>
        <p class="login-note">${SUPABASE_READY ? 'Accounts are secured by Supabase Auth. Use your real email and a password of at least 8 characters.' : 'Authentication is not configured for this build.'}</p>`}
    </div>
  </div>`;
}

function renderProjectForm() {
  const form = state.form;
  const remote = REMOTE_BROWSER;
  const projectCount = (state.audits || []).filter((audit) => !audit.verificationOf).length;
  const open = state.projectFormOpen || state.route.focusForm || projectCount === 0;
  const targetValue = form.targets[form.sourceType] || '';
  const htmlUpload = form.htmlUpload;
  const folderUpload = form.folderUpload;
  const targetPlaceholder = form.sourceType === 'url' ? 'https://example.com'
    : form.sourceType === 'folder' ? 'C:\\Users\\you\\project\\build'
      : form.sourceType === 'file' ? 'C:\\Users\\you\\project\\index.html'
        : '<main><h1>Hello</h1></main>';
  const targetHint = form.sourceType === 'url' ? 'Public http(s) URL. Private and loopback hosts are rejected.'
    : form.sourceType === 'folder'
      ? (remote ? 'Choose a folder from this computer. Its files are uploaded to the audit workspace.' : 'Choose the project folder. It is served on an ephemeral localhost port with its index or configured entry.')
      : form.sourceType === 'file'
        ? (remote ? 'Choose an HTML file from this computer. It is uploaded to the audit workspace and can be patched after approval.' : 'The file’s folder is served locally. The agent can patch after approval.')
        : 'Pasted markup is saved into a local project folder.';
  const previewSource = htmlUpload && (form.sourceType === 'html' || (remote && form.sourceType === 'file'))
    ? htmlUpload.name
    : folderUpload && form.sourceType === 'folder'
      ? folderUpload.name
      : targetValue;
  const previewName = deriveProjectNameClient(form.sourceType === 'html' && htmlUpload ? 'file' : form.sourceType, previewSource);
  const usesPicker = (form.sourceType === 'folder' && (remote || !form.folderManual))
    || (remote && form.sourceType === 'file')
    || (form.sourceType === 'html' && Boolean(htmlUpload));
  const labelAttr = usesPicker ? 'id="target-label"' : 'for="target-input"';
  const folderPickerField = `<button class="folder-select" id="folder-picker" type="button" data-action="pick-folder" aria-labelledby="target-label" aria-describedby="target-hint">
    <span class="folder-select-icon" aria-hidden="true">${icon('folder')}</span>
    <span class="folder-select-copy"><strong>${targetValue ? esc(targetValue) : 'Choose a folder from this computer'}</strong><small>${targetValue ? 'Click to choose a different folder.' : 'Opens the system folder picker.'}</small></span>
    <span class="folder-select-chevron" aria-hidden="true">${icon('chevron')}</span>
  </button>
  <button class="folder-manual-link" type="button" data-action="manual-folder">Type a path instead</button>`;
  const folderManualField = `<input class="input mono" id="target-input" type="text" value="${esc(targetValue)}" placeholder="${esc(targetPlaceholder)}" autocomplete="off" spellcheck="false">
    <button class="folder-manual-link" type="button" data-action="browse-folder">Use the folder picker</button>`;
  const folderUploadField = `<input type="file" id="folder-upload-input" webkitdirectory multiple hidden>
  <button class="folder-select" id="folder-upload-picker" type="button" data-action="choose-folder-upload" aria-labelledby="target-label" aria-describedby="target-hint">
    <span class="folder-select-icon" aria-hidden="true">${icon('folder')}</span>
    <span class="folder-select-copy"><strong>${folderUpload ? `${esc(folderUpload.name)} · ${folderUpload.files.length} ${folderUpload.files.length === 1 ? 'file' : 'files'}` : 'Choose a folder from this computer'}</strong><small>${folderUpload ? `${formatFileSize(folderUpload.totalBytes)} · entry: ${esc(folderUpload.entry)} · click to choose a different folder` : 'Opens the browser folder picker. No server-side dialog is needed.'}</small></span>
    <span class="folder-select-chevron" aria-hidden="true">${icon('chevron')}</span>
  </button>`;
  const htmlUploadField = `<input type="file" id="html-file-input" accept=".html,.htm,text/html" hidden>
  <button class="folder-select" id="html-file-picker" type="button" data-action="choose-html-file" aria-labelledby="target-label" aria-describedby="target-hint">
    <span class="folder-select-icon" aria-hidden="true">${icon('file')}</span>
    <span class="folder-select-copy"><strong>${htmlUpload ? `${esc(htmlUpload.name)} · ${formatFileSize(htmlUpload.size)}` : 'Choose an HTML file'}</strong><small>${htmlUpload ? 'Click to choose a different HTML file.' : 'Opens your browser file picker. The file is uploaded with the audit.'}</small></span>
    <span class="folder-select-chevron" aria-hidden="true">${icon('chevron')}</span>
  </button>${htmlUpload ? '<button class="folder-manual-link" type="button" data-action="clear-html-upload">Remove file</button>' : ''}`;
  const targetField = form.sourceType === 'folder'
    ? (remote ? folderUploadField : (form.folderManual ? folderManualField : folderPickerField))
    : form.sourceType === 'file' && remote
      ? htmlUploadField
      : form.sourceType === 'html' && htmlUpload
        ? `${htmlUploadField}<button class="folder-manual-link" type="button" data-action="clear-html-upload">Paste HTML instead</button>`
        : form.sourceType === 'html'
          ? `<textarea class="textarea" id="target-input" rows="4" placeholder="${esc(targetPlaceholder)}" spellcheck="false">${esc(targetValue)}</textarea>`
          : `<input class="input ${form.sourceType === 'url' ? '' : 'mono'}" id="target-input" type="text" value="${esc(targetValue)}" placeholder="${esc(targetPlaceholder)}" autocomplete="off" spellcheck="false">`;
  return `<details class="project-create" ${open ? 'open' : ''}>
    <summary><span>Start a new audit</span><span class="chip soft">Select a source</span></summary>
    <form class="project-form" data-form="new-audit" novalidate>
      <div class="project-form-source">
        <span class="field-label" id="source-type-label">What are you auditing?</span>
        <div class="segmented" role="group" aria-labelledby="source-type-label">
          ${['url', 'folder', 'file', 'html'].map((type) => `<button class="segment" type="button" data-action="source-type" data-type="${type}" aria-pressed="${form.sourceType === type}">${esc(SOURCE_LABEL[type])}</button>`).join('')}
        </div>
      </div>
      <div class="field">
        <div class="label-row"><label ${labelAttr}>${form.sourceType === 'html' ? 'HTML to audit' : form.sourceType === 'url' ? 'Page URL' : form.sourceType === 'folder' ? 'Project folder' : 'HTML file'}</label><span class="project-name-preview" id="project-name-preview">${esc(previewName)}</span></div>
        ${targetField}
        <p class="hint" id="target-hint">${esc(targetHint)}</p>
      </div>
      <div class="two-col">
        <div class="field"><label for="standard-select">Audit profile</label><select class="select" id="standard-select">${PROFILE_OPTIONS.map(([value, label]) => `<option value="${value}" ${form.standard === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select><p class="hint">The profile sets the technical checks, manual review and legal reference used in the report.</p><label class="best-practice-check"><input type="checkbox" id="best-practices" ${form.includeBestPractices ? 'checked' : ''}> <span>Best-practice checks</span></label></div>
        <fieldset class="field scan-scope-field">
          <legend><span class="scan-scope-icon" aria-hidden="true">${icon('screen')}</span>What would you like to scan?</legend>
          <div class="scan-scope-options">
            <label class="scan-scope-option">
              <input type="radio" name="scan-scope" value="screen" data-scan-scope ${form.scanScope === 'linked' ? '' : 'checked'}>
              <span><strong>This screen</strong><small>Just the entry page.</small></span>
            </label>
            <label class="scan-scope-option">
              <input type="radio" name="scan-scope" value="linked" data-scan-scope ${form.scanScope === 'linked' ? 'checked' : ''}>
              <span><strong>This screen and its linked pages</strong><small>Follow same-origin links, up to 5 pages.</small></span>
            </label>
          </div>
          <label class="scan-scope-remember"><input type="checkbox" id="remember-scan-scope" ${form.rememberScanScope ? 'checked' : ''}> <span>Remember my selection</span></label>
        </fieldset>
      </div>
      <div class="field"><span class="field-label">Devices</span><div class="device-fixed"><span class="chip soft">Desktop 1440</span><span class="chip soft">Tablet 834</span><span class="chip soft">Mobile 390</span></div></div>
      ${(() => {
        const toolCount = currentToolSelection().size;
        const toolText = toolCount === ALL_TOOL_IDS.length ? `All ${ALL_TOOL_IDS.length} tools` : `${toolCount} of ${ALL_TOOL_IDS.length} tools`;
        return `<div class="audit-tools-summary"><span class="tool-launch-icon" aria-hidden="true">${icon('tools')}</span><span><strong id="audit-tools-summary-count">${toolText}</strong> selected in Tools will run with this audit.</span><a href="#/workspace/tools">Edit tools</a></div>`;
      })()}
      <details class="scan-advanced">
        <summary>Advanced scan options</summary>
        <div class="scan-advanced-grid">
          <label class="check"><input type="checkbox" id="interaction-states" ${form.interactionStates ? 'checked' : ''}> <span><strong>Interactive states</strong><small>Open menus, dialogs and disclosures, then rescan each state.</small></span></label>
          <label class="check"><input type="checkbox" id="engine-firefox" ${form.engines?.includes('firefox') ? 'checked' : ''}> <span><strong>Firefox validation</strong><small>Extra axe pass. Needs <code>npx playwright install firefox</code>.</small></span></label>
          <label class="check"><input type="checkbox" id="engine-webkit" ${form.engines?.includes('webkit') ? 'checked' : ''}> <span><strong>WebKit validation</strong><small>Safari-like engine. Needs <code>npx playwright install webkit</code>.</small></span></label>
          <label class="check"><input type="checkbox" id="headed-browser" ${form.headed ? 'checked' : ''}> <span><strong>Show the browser</strong><small>Run with a visible window for debugging. Slower.</small></span></label>
        </div>
      </details>
      <div class="project-form-submit"><button class="btn accent" type="submit">Run audit ${icon('arrow')}</button></div>
    </form>
  </details>`;
}

function renderProjectCard(audit, runs = [audit]) {
  const summary = audit.summary || {};
  const severity = summary.severity || {};
  const running = ['queued', 'running'].includes(audit.liveStatus || audit.status);
  const name = projectNameOf(audit);
  const standard = profileLabel(audit);
  const search = `${name} ${audit.source || ''} ${standard}`.toLowerCase();
  const progress = audit.progress || { total: summary.findingsTotal ?? 0, solved: 0, remaining: summary.findingsTotal ?? 0 };
  const solvedTotal = Number(progress.total ?? summary.findingsTotal ?? 0);
  const solvedCount = Number(progress.solved ?? 0);
  const history = runs.length > 1 ? `<details class="project-history"><summary>${runs.length} runs</summary><div>${runs.slice(0, 8).map((run) => `<a href="#/audit/${esc(run.id)}"><span>${esc(fmtShortDate(run.created_at))}</span><span>${esc(profileLabel(run))}</span><span>${run.progress?.solved ?? 0}/${run.progress?.total ?? run.summary?.findingsTotal ?? 0} solved</span></a>`).join('')}${runs.length > 8 ? `<span class="muted tiny">+${runs.length - 8} older runs</span>` : ''}</div></details>` : '';
  const cardTarget = audit.source_type === 'url'
    ? `<a class="target-link" href="${esc(audit.source)}" target="_blank" rel="noopener">View live site ${icon('external')}</a>`
    : esc(fullTarget(audit));
  return `<article class="project-card" data-project-profile="${esc(audit.profile || audit.standard)}" data-project-search="${esc(search)}" data-project-findings="${runs.reduce((sum, run) => sum + (run.summary?.findingsTotal || 0), 0)}" data-run-ids="${esc(runs.map((run) => run.id).join(','))}">
    <div class="project-card-head">
      <div><span class="project-kicker">${esc(sourceLabel(audit))}${runs.length > 1 ? ` · ${runs.length} runs` : ''}</span><a class="project-title" href="#/audit/${esc(audit.id)}">${esc(name)}</a><div class="project-target">${cardTarget}</div></div>
      ${running ? '<span class="badge running"><span class="dot"></span>Running</span>' : statusBadge(audit.status)}
    </div>
    <div class="project-card-stats">
      <span class="${solvedTotal > 0 && solvedCount === solvedTotal ? 'solved-complete' : ''}"><strong>${solvedCount} / ${solvedTotal}</strong><small>findings solved</small></span>
      <span class="${severity.critical ? 'critical-text' : ''}"><strong>${(severity.critical || 0) + (severity.serious || 0)}</strong><small>critical / serious</small></span>
      <span><strong>${summary.pageViewCount ?? summary.pageCount ?? 0}</strong><small>${(summary.pageViewCount ?? summary.pageCount ?? 0) === 1 ? 'page view' : 'page views'}</small></span>
      <span><strong>${fmtShortDate(audit.created_at)}</strong><small>last audit</small></span>
    </div>
    <div class="project-card-meta"><span>${esc(standard)}</span><span>·</span><span>${esc(sourceLabel(audit))}</span>${history}</div>
    <div class="project-card-actions">
      <a class="btn small accent" href="#/audit/${esc(audit.id)}">Open</a>
      <a class="btn small" href="#/audit/${esc(audit.id)}/agent">Agent</a>
      <button class="btn small" type="button" data-action="reaudit-project" data-id="${esc(audit.id)}" ${running ? 'disabled' : ''}>Re-audit</button>
      <button class="btn small ghost" type="button" data-action="edit-project" data-id="${esc(audit.id)}">${icon('folder')} Edit</button>
      <details class="project-more"><summary aria-label="More project actions">•••</summary><div><button type="button" data-action="project-data" data-id="${esc(audit.id)}">Project data</button><button type="button" data-action="delete-project" data-id="${esc(audit.id)}">Delete project</button></div></details>
    </div>
  </article>`;
}

function renderToolsSection() {
  const selection = currentToolSelection();
  const selectedCount = selection.size;
  return `<section class="tools-settings" aria-label="Tool settings for new audits">
    <div class="tools-settings-actions">
      <span class="chip soft" id="tools-selected-count" aria-live="polite">${selectedCount} of ${ALL_TOOL_IDS.length} selected</span>
      <button class="btn small" type="button" data-action="tools-select-all">${selectedCount === ALL_TOOL_IDS.length ? 'Unselect all' : 'Select all'}</button>
    </div>
    ${TOOL_GROUPS.map((group) => {
      const included = group.items.filter((item) => selection.has(item.id)).length;
      return `<div class="tool-group">
        <div class="tool-group-head"><h3>${esc(group.label)}</h3><span class="summary-meta" data-tool-group-count="${group.id}">${included} of ${group.items.length} included</span></div>
        <div class="tool-setting-grid">
          ${group.items.map((item) => `<label class="tool-setting ${selection.has(item.id) ? 'selected' : ''}">
            <span class="tool-launch-icon" aria-hidden="true">${icon(item.icon)}</span>
            <span class="tool-setting-copy"><strong>${esc(item.label)}</strong><small>${esc(item.description)}</small></span>
            <input type="checkbox" data-tool-setting="${esc(item.id)}" ${selection.has(item.id) ? 'checked' : ''}>
          </label>`).join('')}
        </div>
      </div>`;
    }).join('')}
  </section>`;
}

function renderWorkspaceView() {
  if (!state.audits || !state.settings) {
    if (!state.audits && !state.auditsLoading) {
      loadAudits().then(() => {
        if (state.audits && state.settings) render();
      });
    }
    if (!state.settings) {
      loadSettings().then(() => {
        if (state.audits && state.settings) render();
      });
    }
    return `<div class="page"><div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading the workbench…</p></div></div>`;
  }
  return `<div class="page workspace-page">
    <h1 class="sr-only">Accessibility workbench</h1>
    <section class="workspace-section" id="workspace-projects" data-workspace-section="projects" aria-labelledby="workspace-projects-title">
      <div class="workspace-section-head"><div><h2 id="workspace-projects-title">Projects</h2><p>Every audited source, its evidence and the history of fixes.</p></div></div>
      ${renderProjectsSection()}
    </section>
    <section class="workspace-section" id="workspace-tools" data-workspace-section="tools" aria-labelledby="workspace-tools-title">
      <div class="workspace-section-head"><div><h2 id="workspace-tools-title">Tools</h2><p>Choose the tools included in new audits.</p></div></div>
      ${renderToolsSection()}
    </section>
    <section class="workspace-section" id="workspace-agent" data-workspace-section="agent" aria-labelledby="workspace-agent-title">
      <div class="workspace-section-head"><div><h2 id="workspace-agent-title">Agent</h2><p>Choose the local engine or connect an OpenAI-compatible model for fix proposals.</p></div></div>
      ${renderAgentSection()}
    </section>
  </div>`;
}

function renderProjectsSection() {
  const groups = groupProjects(state.audits || []);
  const query = state.projectQuery || '';
  const filter = state.projectFilter || 'all';
  const filtered = groups.filter((group) => {
    const audit = group.latest;
    const standardOk = filter === 'all' || (audit.profile || audit.standard) === filter;
    const searchOk = !query || `${projectNameOf(audit)} ${audit.source || ''}`.toLowerCase().includes(query.toLowerCase());
    return standardOk && searchOk;
  });
  const showForm = Boolean(state.route.focusForm);
  const filtersDisabled = !groups.length;
  const emptyMessage = state.auditsError
    ? `Project history could not be loaded. The full workbench needs the local server: run <span class="mono">npm start</span> on your computer, then <button class="link-button" type="button" data-action="reload-projects">try again</button>. This hosted preview is frontend-only.`
    : !groups.length
      ? 'No projects yet. Start a new audit to build your project history.'
      : 'No projects match this filter.';
  return `${showForm ? renderProjectForm() : ''}
    <div class="projects-library">
      ${showForm ? '' : `<a class="new-audit-card" id="new-audit-card" href="#/new">
        <span class="new-audit-copy"><strong>New audit</strong><span>Drop an HTML file or a public URL here, or click to choose a URL, folder, HTML file, or pasted markup.</span></span>
        <span class="new-audit-cta">Start an audit</span>
      </a>`}
      <div class="projects-toolbar">
        <div class="project-pagination" id="project-pagination" hidden><button class="btn small" type="button" data-action="project-page" data-page="prev">Previous</button><span id="project-page-label"></span><button class="btn small" type="button" data-action="project-page" data-page="next">Next</button></div>
        <div class="projects-filters"><div class="search" style="position:relative"><span data-icon="search" aria-hidden="true" style="position:absolute;left:11px;top:12px;color:var(--muted)"></span><label class="sr-only" for="project-search">Search projects</label><input class="input" id="project-search" type="search" value="${esc(query)}" placeholder="Search projects" style="padding-left:34px" ${filtersDisabled ? 'disabled' : ''}></div><label class="sr-only" for="project-standard-filter">Filter by audit profile</label><select class="select" id="project-standard-filter" ${filtersDisabled ? 'disabled' : ''}><option value="all" ${filter === 'all' ? 'selected' : ''}>All profiles</option><option value="wcag22aa" ${filter === 'wcag22aa' ? 'selected' : ''}>WCAG 2.2 AA — Recommended</option><option value="ada-title-ii" ${filter === 'ada-title-ii' ? 'selected' : ''}>ADA Title II — WCAG 2.1 AA</option><option value="ada-title-iii" ${filter === 'ada-title-iii' ? 'selected' : ''}>ADA Title III — Assessment</option><option value="section508" ${filter === 'section508' ? 'selected' : ''}>Section 508 — WCAG 2.0 A/AA + ICT</option></select>${filtersDisabled ? '' : `<div class="view-toggle" role="group" aria-label="Project view"><button class="view-icon ${state.projectView !== 'list' ? 'active' : ''}" type="button" data-action="project-view" data-view="cards" aria-label="Card view" title="Card view" aria-pressed="${state.projectView !== 'list'}">${icon('grid')}</button><button class="view-icon ${state.projectView === 'list' ? 'active' : ''}" type="button" data-action="project-view" data-view="list" aria-label="List view" title="List view" aria-pressed="${state.projectView === 'list'}">${icon('list')}</button></div>`}</div>
      </div>
      <div class="project-list ${state.projectView === 'list' ? 'list' : ''}" id="project-list">
        ${groups.map((group) => renderProjectCard(group.latest, group.runs)).join('')}
      </div>
      <div class="empty-mini" id="project-empty" ${filtered.length ? 'hidden' : ''}>${emptyMessage}</div>
    </div>`;
}


function renderAuditCard(audit) {
  const summary = audit.summary || {};
  const severity = summary.severity || {};
  const running = ['queued', 'running'].includes(audit.liveStatus || audit.status);
  const status = running ? 'running' : audit.status;
  const when = fmtDate(audit.created_at);
  return `<a class="audit-card ${running ? 'running' : ''}" href="#/audit/${esc(audit.id)}">
    <div>
      <div class="target">${esc(shortTarget(audit))}</div>
      <div class="sub">
        <span>${esc(sourceLabel(audit))}</span>
        <span>·</span>
        <span>${esc(audit.standard === 'wcag21aa' ? 'WCAG 2.1 AA' : 'WCAG 2.2 AA')}</span>
        <span>·</span>
        <span>${esc(when)}</span>
      </div>
    </div>
    <div class="counts">
      ${statusBadge(status, running ? 'Scanning' : STATUS_LABEL[status])}
      ${audit.status === 'complete' ? `
        ${severity.critical ? `<span class="badge critical">${severity.critical} critical</span>` : ''}
        ${severity.serious ? `<span class="badge serious">${severity.serious} serious</span>` : ''}
        ${severity.review ? `<span class="badge review">${severity.review} review</span>` : ''}
        ${!severity.critical && !severity.serious && !severity.review ? '<span class="badge success">No automated findings</span>' : ''}
      ` : ''}
      <span class="arrow" aria-hidden="true">→</span>
    </div>
  </a>`;
}

/* ===== AUDIT VIEW ===== */

function renderAuditView() {
  if (state.auditLoading && !state.detail) {
    return `<div class="page"><div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading audit evidence…</p></div></div>`;
  }
  if (state.auditError) {
    return `<div class="page">
      <div class="empty-state" style="margin-top:8vh">
        <div class="empty-mark">${icon('alert')}</div>
        <h3>This audit could not be opened</h3>
        <p>${esc(state.auditError)}</p>
        <div class="row" style="justify-content:center">
          <button class="btn" data-action="retry-audit">Try again</button>
          <a class="btn primary" href="#/workspace/projects">Back to projects</a>
        </div>
      </div>
    </div>`;
  }
  const detail = state.detail;
  if (!detail) {
    return `<div class="page"><div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading audit…</p></div></div>`;
  }
  const audit = detail.audit;
  const live = state.live || detail.live || { status: audit.status, percent: audit.status === 'complete' ? 100 : 0, step: audit.status, events: [] };
  const running = ['queued', 'running'].includes(live.status) || ['queued', 'running'].includes(audit.status);
  if (running) return renderRunningAudit(detail, live);
  if (audit.status === 'failed' && !detail.findings.length) return renderFailedAudit(detail);
  return renderAuditContent(detail);
}

function renderRunningAudit(detail, live) {
  const audit = detail.audit;
  const percent = Math.max(0, Math.min(100, Number(live.percent) || 0));
  const circumference = 2 * Math.PI * 40;
  const offset = circumference * (1 - percent / 100);
  const events = (live.events || []).slice().reverse();
  return `<div class="page">
    ${pageHeader({
      title: audit.projectName || shortTarget(audit),
      description: `${targetDisplay(audit)}<span>·</span><span>${esc(audit.standard === 'wcag21aa' ? 'WCAG 2.1 AA' : 'WCAG 2.2 AA')}</span><span>·</span><span>Started ${esc(fmtDate(audit.created_at))}</span>`,
      actions: '<a class="btn" href="#/workspace/projects">Back to projects</a><a class="btn primary" href="#/new">New audit</a>',
    })}
    <section class="progress-card" aria-labelledby="run-title">
      <div class="progress-top">
        <div class="progress-ring" aria-hidden="true">
          <svg viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="40" fill="none" stroke="#e9e4d9" stroke-width="7"></circle>
            <circle id="run-ring" cx="50" cy="50" r="40" fill="none" stroke="#2f4bff" stroke-width="7" stroke-linecap="round" stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" style="transition:stroke-dashoffset .4s ease"></circle>
          </svg>
          <span class="value" id="run-percent">${Math.round(percent)}%</span>
        </div>
        <div class="progress-copy">
          <h2 id="run-title"><span id="run-step">${esc(live.step || 'Preparing')}</span></h2>
          <p id="run-message">${esc(live.message || 'Reading the page and collecting evidence.')}</p>
        </div>
      </div>
      <div class="progress-bar" role="progressbar" aria-labelledby="run-title" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}" id="run-bar-wrap">
        <span id="run-bar" style="width:${percent}%"></span>
      </div>
      <ul class="event-log" id="event-log" aria-label="Audit log">
        ${events.length ? events.map((event) => `<li><span class="time">${esc(fmtTime(event.time))}</span><span class="${event.level === 'error' ? 'error' : ''}">${esc(event.message)}</span></li>`).join('') : '<li><span class="time">—</span><span>Starting the browser and loading the target…</span></li>'}
      </ul>
      <div class="progress-foot">
        <span class="small muted">The scan runs in this server process. You can leave this page; evidence is saved page by page.</span>
        <span class="pill"><span class="dot" style="background:var(--accent)"></span>${esc(live.step || 'Running')}</span>
      </div>
    </section>
  </div>`;
}

function renderFailedAudit(detail) {
  const audit = detail.audit;
  return `<div class="page">
    ${pageHeader({
      title: audit.projectName || shortTarget(audit),
      description: `${targetDisplay(audit)}<span>·</span><span>${esc(fmtDate(audit.created_at))}</span>`,
      actions: '<a class="btn" href="#/workspace/projects">Back to projects</a>',
    })}
    <div class="empty-state" style="text-align:left;padding:28px">
      <div class="empty-mark" style="margin-left:0">${icon('alert')}</div>
      <h3>No page could be scanned</h3>
      <p style="margin-left:0;max-width:78ch">${esc(audit.error || 'The target could not be loaded. Check the source path or URL, then start a new audit.')}</p>
      <div class="row">
        <a class="btn primary" href="#/new">Start a new audit</a>
        <button class="btn danger" data-action="delete-audit" data-id="${esc(audit.id)}">Delete this audit</button>
      </div>
    </div>
  </div>`;
}

function renderAuditContent(detail) {
  const audit = detail.audit;
  const summary = audit.summary || {};
  const stats = detail.stats;
  const manual = detail.manual;
  const counts = {
    findings: detail.findings.length,
    solutions: new Set(detail.findings.map((finding) => finding.recipe_id).filter(Boolean)).size,
    manual: `${manual.progress.reviewed}/${manual.progress.total}`,
    agent: detail.proposals.length,
    pages: detail.pages.length,
  };
  const tab = state.route.tab || 'findings';
  const tabHtml = tab === 'solutions' ? renderSolutionsTab(detail)
    : tab === 'tools' ? renderToolsTab(detail, state.route.tool)
      : tab === 'manual' ? renderManualTab(detail)
        : tab === 'pages' ? renderPagesTab(detail)
            : renderFindingsTab(detail);

  return `<div class="page">
    ${pageHeader({
      title: audit.projectName || shortTarget(audit),
      description: (() => {
        const pageTitle = audit.source_type === 'html' ? detail.pages?.[0]?.title?.trim() : '';
        const sourceText = audit.source_type === 'html' || audit.source_type === 'url' ? '' : `<span>·</span><span>${esc(sourceLabel(audit))}</span>`;
        const profileName = audit.summary?.profileLabel || profileLabel(audit);
        const techLabel = profileTechnicalLabel(audit);
        const techPart = profileName.toLowerCase().includes(techLabel.toLowerCase()) ? '' : `<span>·</span><span>${esc(techLabel)}</span>`;
        return `${targetDisplay(audit, pageTitle || fullTarget(audit))}<span>·</span><span>${esc(profileName)}</span>${techPart}${sourceText}<span>·</span><span>${esc(fmtDate(audit.created_at))}</span>`;
      })(),
      actions: `<button class="btn" type="button" data-action="reaudit-project" data-id="${esc(audit.id)}">${audit.verificationOf ? 'Run full re-audit' : 'Re-audit'}</button>
        <button class="btn" type="button" data-action="edit-project" data-id="${esc(audit.id)}">${icon('folder')} Edit project</button>
        <button class="btn" type="button" data-action="project-data" data-id="${esc(audit.id)}">${icon('folder')} Project data</button>
        ${audit.source_root ? `<a class="btn" href="/api/audits/${esc(audit.id)}/source" download>Download audited HTML</a>
        <a class="btn accent" href="/api/audits/${esc(audit.id)}/output" download>Download updated HTML</a>` : ''}
        <details class="export-menu">
          <summary class="btn">Export report <span data-icon="download"></span></summary>
          <div class="export-pop">
            <a href="/api/audits/${esc(audit.id)}/report.html" target="_blank" rel="noopener">Open HTML report ${icon('external')}</a>
            <a href="/api/audits/${esc(audit.id)}/report.html?download=1">Download HTML</a>
            <a href="/api/audits/${esc(audit.id)}/report.json">Download JSON</a>
            <a href="/api/audits/${esc(audit.id)}/report.csv">Download CSV</a>
            <a href="/api/audits/${esc(audit.id)}/report.pdf">Download PDF</a>
            <hr class="sep" style="margin:4px 0">
            <button type="button" data-action="delete-audit" data-id="${esc(audit.id)}">Delete this audit run</button>
          </div>
        </details>`,
    })}
    ${summary.skippedAccessDenied ? `<div class="warning-box" style="display:flex;align-items:center;gap:10px"><span>${icon('alert')}</span><div><strong>${plural(summary.skippedAccessDenied, 'access-denied page')} skipped.</strong> Pages that returned HTTP 401 or 403 were not audited because they are not publicly accessible.${summary.skippedPages?.length ? ` Skipped: ${summary.skippedPages.slice(0, 4).map((item) => esc(item.url)).join(', ')}${summary.skippedPages.length > 4 ? '…' : ''}` : ''}</div></div>` : ''}
    ${audit.verificationOf ? `<div class="warning-box" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
      ${icon('alert')}
      <div style="flex:1;min-width:240px"><strong>This is a targeted verification scan, not a full audit.</strong> It checks whether the applied patch cleared its targets. Run a separate full re-audit from the patched source to inspect all changes, remaining findings and manual-review items.</div>
      <button class="btn accent" type="button" data-action="reaudit-project" data-id="${esc(audit.id)}">Run full re-audit for manual review</button>
    </div>` : ''}
    ${tabs(audit.id, tab, counts)}
    ${tab === 'findings' ? `<h2 class="sr-only">Audit summary</h2>${renderSummaryStrip(detail)}` : ''}
    <div class="audit-profile-strip">
      <div><span class="stat-card-label">Audit profile</span><strong>${esc(audit.summary?.profileLabel || profileLabel(audit))}</strong></div>
      <div><span class="stat-card-label">Technical standard</span><strong>${esc(audit.summary?.technicalLabel || profileTechnicalLabel(audit))}</strong></div>
      <div><span class="stat-card-label">Legal / standards reference</span><strong>${esc(audit.summary?.legalReference || 'See report disclaimer')}</strong></div>
      <div class="audit-profile-scope"><span class="stat-card-label">Scope</span><strong>${esc(audit.summary?.scope || 'Web content and web applications')}</strong></div>
    </div>
    ${tabHtml}
  </div>
  ${tab === 'findings' ? renderWorkflowIntroModal(detail) : ''}`;
}

function renderSummaryStrip(detail) {
  const stats = detail.stats;
  const manual = detail.manual.progress;
  const summary = detail.audit.summary || {};
  const covered = summary.coverage?.criteriaCovered?.length || 0;
  const total = summary.coverage?.criteriaTotal || manual.total;
  const coveragePct = total ? Math.round((covered / total) * 100) : 0;
  const needHuman = Math.max(0, total - covered);
  return `<div class="summary-grid">
    <div class="stat-card">
      <span class="label">Confirmed findings</span>
      <span class="value">${stats.confirmed}</span>
      <span class="foot">${plural(stats.rules, 'rule')} · ${plural(stats.nodes, 'affected element')}</span>
    </div>
    <div class="stat-card ${stats.critical + stats.serious ? 'warn' : 'good'}">
      <span class="label">Critical + serious</span>
      <span class="value">${stats.critical + stats.serious}</span>
      <span class="foot">${stats.critical} critical · ${stats.serious} serious</span>
    </div>
    <div class="stat-card">
      <span class="label">Needs review</span>
      <span class="value">${stats.review}</span>
      <span class="foot">Heuristics and incomplete automated checks</span>
    </div>
    <div class="stat-card">
      <span class="label">Manual review</span>
      <span class="value">${manual.reviewed}<small> / ${manual.total}</small></span>
      <span class="foot">${manual.percent}% of criteria recorded</span>
    </div>
  </div>
  <div class="coverage-card">
    <div class="coverage-ring" style="--pct:${coveragePct}" role="img" aria-label="Automated coverage: ${covered} of ${total} A/AA criteria mapped, ${coveragePct} percent. ${needHuman} criteria need a human review.">
      <div class="coverage-ring-inner">
        <strong>${coveragePct}%</strong>
        <span>criteria mapped</span>
      </div>
    </div>
    <div class="coverage-copy">
      <div class="coverage-head">
        <h3>Automated coverage</h3>
        <span class="chip soft">${covered} of ${total} A/AA criteria</span>
      </div>
      <p>Coverage means at least one mapped axe-core rule ran. It is not a pass rate, a score, or a compliance statement.${stats.bestPractice ? ` ${plural(stats.bestPractice, 'best-practice item')} ${stats.bestPractice === 1 ? 'is' : 'are'} included in the findings list.` : ''}</p>
      <div class="coverage-legend">
        <span><i class="legend-dot legend-covered" aria-hidden="true"></i><strong>${covered}</strong> criteria covered</span>
        <span><i class="legend-dot legend-human" aria-hidden="true"></i><strong>${needHuman}</strong> need a human</span>
      </div>
    </div>
    <button class="btn small coverage-process-btn" type="button" data-action="toggle-process">${state.showProcess ? 'Hide process' : 'Show process'}</button>
  </div>`;
}

function activeChangeProposals(detail) {
  return (detail.proposals || []).filter((proposal) => (
    ['applied', 'verifying', 'verified', 'needs-review'].includes(proposal.status) && proposal.apply
  ));
}

function findingWorkflowBadge(finding) {
  if (finding.solved) {
    return `<span class="badge success">${finding.workflowStatus === 'manual-solved' ? 'Solved · manual' : 'Fixed · verified'}</span>`;
  }
  if (finding.fixStatus === 'needs-review') return '<span class="badge moderate">Fix needs review</span>';
  if (finding.fixStatus === 'verifying') return '<span class="badge best-practice">Verification running</span>';
  if (finding.fixStatus === 'applied') return '<span class="badge neutral">Applied · verification pending</span>';
  return '';
}

function renderWorkflowSummary(detail, { modal = false } = {}) {
  const wf = detail.workflow || { total: detail.findings.length, solved: 0, remaining: detail.findings.length, allResolved: false, completed: false };
  const findings = detail.findings;
  const fixesReady = auditFixesReady();
  const hasSource = Boolean(detail.audit?.source_root);
  const pct = wf.total ? Math.round((wf.solved / wf.total) * 100) : 100;
  const proposals = detail.proposals || [];
  const drafts = proposals.filter((proposal) => proposal.status === 'draft');
  const verifying = proposals.filter((proposal) => proposal.status === 'verifying');
  const active = activeChangeProposals(detail);
  const latestSet = active.map((proposal) => proposal.apply?.changeSet).find(Boolean);
  return `<section class="workflow-card" aria-labelledby="workflow-title">
    <div class="workflow-head">
      <div>
        <span class="kicker">Simple review process</span>
        <h2 id="workflow-title">${wf.completed ? 'Done' : wf.allResolved ? 'Every finding has a resolution' : 'Resolve the findings step by step'}</h2>
        <p>Choose the findings below. For each one, type a manual solution or let DAXA patch the source. Source edits are approval-gated, backed up, verified by a re-scan, and saved with before/after copies.</p>
      </div>
      <div class="workflow-progress" aria-label="${wf.solved} of ${wf.total} findings resolved">
        <strong>${wf.solved}<small> / ${wf.total}</small></strong>
        <span>resolved</span>
        <div class="workflow-meter"><span style="width:${pct}%"></span></div>
      </div>
    </div>
    <ol class="workflow-steps">
      <li class="${wf.total ? 'done' : ''}"><span>1</span><div><strong>Choose findings</strong><small>Use the checkboxes for a group, or work one finding at a time.</small></div></li>
      <li class="${wf.solved ? 'done' : ''}"><span>2</span><div><strong>Solve individually or globally</strong><small>Enter a manual solution, use Agent fix, or run Global fix for all automated findings.</small></div></li>
      <li class="${active.length ? 'done' : ''}"><span>3</span><div><strong>Check before &amp; after</strong><small>Every applied edit creates a local reviewed/ and updated/ copy and runs a targeted verification scan.</small></div></li>
      <li class="${wf.completed ? 'done' : ''}"><span>4</span><div><strong>Mark solved or reverse</strong><small>When every finding is resolved, mark the workflow done. You can still review or reverse changes.</small></div></li>
    </ol>
    ${modal ? '' : `<div class="workflow-actions">
      <button class="btn accent small" type="button" data-action="apply-all" ${state.busy || !findings.length || !fixesReady ? 'disabled' : ''} title="${fixesReady ? (hasSource ? 'Draft fixes for every finding in one change set' : 'Prepare guidance and replacement examples for every finding') : 'Wait for the audit scan to finish'}">Global fix ${icon('spark')}</button>
      ${!hasSource && findings.length ? '<span class="chip soft">No source linked · guidance plan</span>' : ''}
      <button class="btn small" type="button" data-action="toggle-process">${state.showProcess ? 'Hide process' : 'Show process'}</button>
      ${active.length ? `<button class="btn small" type="button" data-action="show-before-after">Before &amp; after</button>` : ''}
      ${drafts.length ? `<button class="chip warning-chip" type="button" data-action="toggle-process">${plural(drafts.length, 'draft plan')} ready · review in process</button>` : ''}
      ${verifying.length ? '<span class="chip best-practice">Verification scan running…</span>' : ''}
      ${propsStatusNeedsReview(active) ? `<button class="chip warning-chip" type="button" data-action="toggle-process">Verification needs review</button>` : ''}
    </div>`}
    ${wf.allResolved && !wf.completed ? `<div class="workflow-ready">
      <div><strong>All findings are resolved.</strong><span>Review the changes, then mark this audit workflow as solved.</span></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button class="btn small" type="button" data-action="show-before-after">Review changes</button>
        <button class="btn accent small" type="button" data-action="mark-solved" ${state.busy ? 'disabled' : ''}>Mark as solved</button>
      </div>
    </div>` : ''}
    ${latestSet ? `<p class="change-set-path">Local review copy: <code>${esc(latestSet.folder)}</code> <span class="muted">reviewed/ + updated/</span></p>` : ''}
    ${!hasSource && findings.length ? `<p class="tiny muted" style="margin:10px 2px 0">This audit has no linked source file, so manual solutions are available. Start a new audit with uploaded HTML or a folder to let DAXA edit code.</p>` : ''}
  </section>`;
}

function propsStatusNeedsReview(proposals) {
  return proposals.some((proposal) => proposal.status === 'needs-review');
}

function workflowIntroKey(auditId) {
  return `wcga.workflow-intro-seen.v2.${auditId}`;
}

function workflowIntroSeen(auditId) {
  if (!auditId) return true;
  if (state.workflowIntroSeen?.[auditId]) return true;
  try {
    return localStorage.getItem(workflowIntroKey(auditId)) === '1';
  } catch {
    return false;
  }
}

function dismissWorkflowIntro(auditId = state.detail?.audit?.id) {
  if (!auditId) return;
  state.workflowIntroSeen = { ...(state.workflowIntroSeen || {}), [auditId]: true };
  try { localStorage.setItem(workflowIntroKey(auditId), '1'); } catch { /* storage can be unavailable */ }
}

function workflowIntroVisible(detail) {
  const auditId = detail?.audit?.id;
  if (!auditId || !detail.findings?.length) return false;
  if (detail.workflow?.completed) return false;
  return !workflowIntroSeen(auditId);
}

function renderWorkflowIntroModal(detail) {
  if (!workflowIntroVisible(detail)) return '';
  return `<div class="workflow-modal-backdrop" data-action="close-workflow-modal">
    <div class="workflow-modal" role="dialog" aria-modal="true" aria-labelledby="workflow-title">
      ${renderWorkflowSummary(detail, { modal: true })}
      <div class="workflow-modal-foot">
        <button class="btn accent" type="button" data-action="close-workflow-modal">Got it — show findings</button>
      </div>
    </div>
  </div>`;
}

function renderCompletedClean(detail) {
  const wf = detail.workflow || {};
  const findings = detail.findings;
  const verified = findings.filter((finding) => finding.workflowStatus === 'fixed-verified').length;
  const manual = findings.filter((finding) => finding.workflowStatus === 'manual-solved').length;
  const active = activeChangeProposals(detail);
  const latestSet = active.map((proposal) => proposal.apply?.changeSet).find(Boolean);
  return `<section class="done-card" aria-labelledby="done-title">
    <div class="done-mark" aria-hidden="true">${icon('check')}</div>
    <span class="kicker">Workflow complete</span>
    <h2 id="done-title">Done — all findings are resolved</h2>
    <p>${esc(plural(wf.total || 0, 'finding'))} resolved${wf.outcome?.solvedAt ? ` · marked solved ${esc(fmtDate(wf.outcome.solvedAt))}` : ''}. Automated fixes passed their targeted verification scan; manual solutions are recorded against their findings.</p>
    <div class="done-stats">
      <div><strong>${verified}</strong><span>verified by re-scan</span></div>
      <div><strong>${manual}</strong><span>manual solutions</span></div>
      <div><strong>${active.length}</strong><span>applied change set${active.length === 1 ? '' : 's'}</span></div>
    </div>
    <div class="done-actions">
      <button class="btn accent" type="button" data-action="show-before-after">Before &amp; after</button>
      <button class="btn" type="button" data-action="toggle-process">Show process</button>
      ${active.length ? `<button class="btn danger" type="button" data-action="reverse-changes" ${state.busy ? 'disabled' : ''}>Reverse changes</button>` : ''}
      <button class="btn ghost" type="button" data-action="reopen-audit" ${state.busy ? 'disabled' : ''}>Reopen workflow</button>
    </div>
    ${latestSet ? `<p class="change-set-path">Local review copy: <code>${esc(latestSet.folder)}</code> <span class="muted">reviewed/ + updated/</span></p>` : ''}
    <p class="tiny muted done-hint">Drafts, patches and all changed code stay hidden until you click <strong>Show process</strong>.</p>
  </section>`;
}

function renderProcessPanel(detail) {
  if (!state.showProcess) return '';
  const proposals = detail.proposals || [];
  return `<section class="process-panel" aria-labelledby="process-title">
    <div class="section-head">
      <div>
        <h2 id="process-title">Show process</h2>
        <p>Every draft, patch, verification scan, before/after diff and local review-copy folder in one place.</p>
      </div>
      <button class="btn small" type="button" data-action="toggle-process">Hide process</button>
    </div>
    ${proposals.length ? `<div class="proposal-list">${proposals.map((proposal) => proposalCard(proposal, detail)).join('')}</div>` : '<div class="empty-mini">No fix drafts yet. Use Agent fix on a finding or Global fix to draft one.</div>'}
  </section>`;
}

function renderFindingsTab(detail) {
  const findings = detail.findings;
  const wf = detail.workflow || { total: findings.length, solved: findings.filter((finding) => finding.solved).length };
  if (wf.completed && !state.showProcess) {
    return `<section aria-labelledby="findings-heading">${renderCompletedClean(detail)}</section>`;
  }
  const selectedCount = state.selected.size;
  const fixesReady = auditFixesReady();
  const hasSource = Boolean(detail.audit?.source_root);
  const deviceCounts = Object.fromEntries(['desktop', 'tablet', 'mobile'].map((device) => [device, findings.filter((finding) => finding.page?.viewport === device).length]));
  return `<section aria-labelledby="findings-heading">
    <h2 class="sr-only" id="findings-heading">Findings and solutions</h2>
    ${renderProcessPanel(detail)}
    <div class="section-head findings-head">
      <div>
        <h2>Findings</h2>
        <p>Each finding has its own evidence, manual solution and Agent fix. Select several for an agent plan, or use Global fix for every finding.</p>
      </div>
      <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
        <span class="chip soft">${wf.solved} / ${wf.total} resolved</span>
      </div>
    </div>
    ${wf.allResolved && !wf.completed ? `<div class="workflow-ready workflow-ready-inline">
      <div><strong>All findings are resolved.</strong><span>Review the changes, then mark this audit workflow as solved.</span></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button class="btn small" type="button" data-action="show-before-after">Review changes</button>
        <button class="btn accent small" type="button" data-action="mark-solved" ${state.busy ? 'disabled' : ''}>Mark as solved</button>
      </div>
    </div>` : ''}
    <div class="device-filter" role="group" aria-label="Filter findings by device">
      ${[['all', 'All devices', findings.length], ['desktop', 'Desktop', deviceCounts.desktop], ['tablet', 'Tablet', deviceCounts.tablet], ['mobile', 'Mobile', deviceCounts.mobile]]
        .filter(([value, , count]) => value === 'all' || count > 0 || state.filter.device === value)
        .map(([value, label, count]) => `<button class="chip ${state.filter.device === value ? 'active' : ''}" type="button" data-action="filter-device" data-device="${value}" aria-pressed="${state.filter.device === value}">${esc(label)} <span>${count}</span></button>`).join('')}
    </div>
    <div class="toolbar" role="search">
      <div class="search">
        <span data-icon="search"></span>
        <label class="sr-only" for="finding-search">Filter findings</label>
        <input class="input" id="finding-search" type="search" placeholder="Filter by title, rule, page or WCAG criterion" value="${esc(state.filter.q)}">
      </div>
      <label class="sr-only" for="severity-filter">Severity</label>
      <select class="select" id="severity-filter">
        <option value="all">All severities</option>
        ${SEVERITY_ORDER.map((sev) => `<option value="${sev}" ${state.filter.severity === sev ? 'selected' : ''}>${esc(SEVERITY_LABEL[sev])}</option>`).join('')}
      </select>
      <label class="sr-only" for="layer-filter">Layer</label>
      <select class="select" id="layer-filter">
        <option value="all">All layers</option>
        <option value="axe" ${state.filter.layer === 'axe' ? 'selected' : ''}>Automated</option>
        <option value="custom" ${state.filter.layer === 'custom' ? 'selected' : ''}>Heuristic</option>
        <option value="review" ${state.filter.layer === 'review' ? 'selected' : ''}>Needs review</option>
        <option value="best-practice" ${state.filter.layer === 'best-practice' ? 'selected' : ''}>Best practice</option>
      </select>
      <button class="btn small accent" type="button" data-action="apply-all" ${state.busy || !findings.length || !fixesReady ? 'disabled' : ''} title="${fixesReady ? (hasSource ? 'Draft fixes for every finding in one change set' : 'Prepare guidance and replacement examples for every finding') : 'Wait for the audit scan to finish'}">Global fix ${icon('spark')}</button>
    </div>
    <div class="findings-select-bar">
      <button class="btn small" type="button" id="findings-select-toggle" data-action="toggle-select-all-findings">Select all</button>
      <span class="muted tiny" id="findings-select-hint">Selects the findings currently shown by the filters.</span>
    </div>
    <div id="bulkbar" class="bulkbar" ${selectedCount ? '' : 'hidden'}>
      <span class="count" id="bulk-count">${plural(selectedCount, 'finding')} selected</span>
      <span class="spacer"></span>
      <button class="btn accent small" type="button" data-action="draft-selected" ${fixesReady ? '' : 'disabled'} title="${fixesReady ? 'Draft a fix plan for the selected findings' : 'Wait for the audit scan to finish'}">Agent fix selected ${icon('spark')}</button>
      <button class="btn small" type="button" data-action="unselect-all-findings">Unselect all</button>
    </div>
    ${findings.length ? `<div class="findings-list" id="findings-list">
      ${findings.map(findingRow).join('')}
      <div id="finding-filter-empty" class="findings-empty" hidden>No findings match this filter. Clear the search or choose a different severity.</div>
    </div>
    <p class="finding-count-label"><span data-visible-count>${findings.length}</span> of ${findings.length} findings shown${findings.some((finding) => finding.solved) ? ` · ${findings.filter((finding) => finding.solved).length} resolved` : ''}</p>` : `<div class="empty-state">
      <div class="empty-mark">${icon('check')}</div>
      <h3>No findings were recorded</h3>
      <p>Check that the page loaded and that axe-core ran. Absence of automated findings is not proof of accessibility; use the manual review tab.</p>
      ${detail.pages.length ? `<a class="btn" href="#/audit/${esc(detail.audit.id)}/pages">Inspect page evidence</a>` : ''}
    </div>`}
  </section>`;
}

function renderFindingAnswer(findingId) {
  const answer = state.findingAnswers?.[findingId];
  if (!answer?.proposal) return '';
  const proposal = answer.proposal;
  const patches = proposal.patches || [];
  const snippets = proposal.snippets || [];
  const warnings = (proposal.warnings || []).filter((warning) => !/^Dropped /i.test(String(warning))).slice(0, 3);
  return `<div class="solver-answer">
    <div class="solver-answer-head">
      <span class="daxa-bubble-avatar solver-avatar" aria-hidden="true"><img src="/daxatech-logo.svg" alt=""></span>
      <strong>DAXA answer</strong>
      <span class="chip soft">${esc(proposal.mode === 'llm' ? proposal.model || 'API model' : 'local engine')}</span>
    </div>
    <p class="solver-answer-summary">${esc(proposal.summary || 'DAXA reviewed this finding and prepared a response.')}</p>
    ${patches.length ? `<div class="solver-answer-patches">
      <strong>${plural(patches.length, 'source patch')} ready for review</strong>
      ${patches.slice(0, 4).map((patch) => `<details class="solver-answer-patch">
        <summary><code>${esc(patch.file)}</code> · ${esc(truncate(patch.explanation || 'Source change', 110))}</summary>
        <div class="diff">
          <div class="before"><h4>Before</h4><pre>${esc(truncate(patch.before || patch.search || '', 1400))}</pre></div>
          <div class="after"><h4>After</h4><pre>${esc(truncate(patch.after || patch.replace || '', 1400))}</pre></div>
        </div>
        ${patch.warning ? `<p class="tiny muted" style="margin:6px 0 0">${esc(patch.warning)}</p>` : ''}
      </details>`).join('')}
      <button class="btn small accent" type="button" data-action="open-process">Review &amp; apply in Show process</button>
    </div>` : ''}
    ${snippets.length ? `<div class="solver-answer-snippets">${snippets.slice(0, 4).map((snippet) => `<div class="solver-answer-snippet">
      <h4>${esc(snippet.title || 'Remediation guidance')}</h4>
      <p>${esc(snippet.summary || '')}</p>
      ${snippet.code ? `<pre class="solver-code">${esc(snippet.code)}</pre>` : ''}
      ${snippet.warning ? `<p class="tiny muted" style="margin:5px 0 0">${esc(snippet.warning)}</p>` : ''}
    </div>`).join('')}</div>` : ''}
    ${warnings.length ? `<p class="tiny muted solver-answer-note">${warnings.map((warning) => esc(warning)).join(' ')}</p>` : ''}
  </div>`;
}

function renderSolutionHistory(finding) {
  const history = finding.solutionHistory || [];
  if (!history.length) return '';
  return `<details class="solver-history">
    <summary>Solution history <span class="chip soft">${plural(history.length, 'commit')}</span></summary>
    <ol class="commit-list">${history.slice(0, 12).map((entry) => `<li>
      <span class="commit-dot" aria-hidden="true"></span>
      <div>
        <div class="commit-head"><strong>${entry.action === 'cleared' ? 'Cleared solution' : 'Saved solution'}</strong><span class="chip soft">${esc(entry.status || 'solved')}</span><time>${esc(fmtDate(entry.createdAt))}</time></div>
        <p>${esc(truncate(entry.solution || 'Marked solved manually.', 220))}</p>
      </div>
    </li>`).join('')}</ol>
  </details>`;
}

function findingRow(finding) {
  const page = finding.page;
  const selected = state.selected.has(finding.id);
  const fixesReady = auditFixesReady();
  const solutionOpen = state.solutionDraft === finding.id;
  const solution = finding.manualSolution;
  const hasAnswer = Boolean(state.findingAnswers?.[finding.id]?.proposal);
  const search = `${finding.title} ${finding.rule_id} ${(finding.wcag || []).join(' ')} ${page?.route || ''} ${finding.severity} ${finding.layer}`.toLowerCase();
  const wcag = (finding.wcag || []).slice(0, 3).map((sc) => `<span class="chip wcag">WCAG ${esc(sc)}</span>`).join('');
  return `<article class="finding-row" data-severity="${esc(finding.severity)}" data-layer="${esc(finding.layer)}" data-device="${esc(page?.viewport || 'desktop')}" data-search="${esc(search)}" data-finding-row="${esc(finding.id)}">
    <div class="finding-check">
      <input type="checkbox" data-finding-check value="${esc(finding.id)}" aria-label="Select finding: ${esc(finding.title)}" ${selected ? 'checked' : ''}>
    </div>
    <div class="finding-main">
      <div class="finding-line">
        ${severityBadge(finding.severity)}
        <h3>${esc(finding.title)}</h3>
        <span class="rule">${esc(finding.rule_id)}</span>
        ${findingWorkflowBadge(finding)}
      </div>
      <div class="finding-meta">
        <span class="page" title="${esc(page?.url || '')}">${esc(page?.route || page?.url || 'page')}</span>
        <span>·</span>
        <span>${esc(page?.viewport || 'desktop')}</span>
        <span>·</span>
        <span>${plural(finding.nodes?.length || 0, 'instance')}</span>
        ${finding.recipe?.effort ? `<span>·</span><span>${esc(finding.recipe.effort)} fix</span>` : ''}
      </div>
      <div class="finding-tags">${wcag}${layerChip(finding.layer)}${finding.layer === 'best-practice' ? '<span class="chip soft">Not an ADA failure by itself</span>' : ''}</div>
    </div>
    <div class="finding-actions">
      <button class="btn small" type="button" data-action="view-finding" data-id="${esc(finding.id)}">Evidence</button>
      <button class="btn small ${solutionOpen ? '' : 'accent'}" type="button" data-action="${solutionOpen ? 'close-solution' : 'open-solution'}" data-id="${esc(finding.id)}">${solutionOpen ? 'Close solution' : solution?.status === 'solved' ? 'Edit solution' : 'Solve this finding'}</button>
      ${(finding.fixStatus || solution) ? `<button class="btn small" type="button" data-action="show-before-after">Before &amp; after</button>` : ''}
    </div>
    ${solution?.status === 'solved' && !solutionOpen ? `<div class="manual-solution-note"><strong>Manual solution</strong><span>${esc(solution.solution)}</span></div>` : ''}
    ${!solutionOpen ? renderSolutionHistory(finding) : ''}
    ${solutionOpen ? `<div class="finding-solver">
      <div class="solver-problem">
        <span class="stat-card-label">Problem</span>
        <strong>${esc(finding.title)}</strong>
        <p>${esc(finding.description || finding.recipe?.summary || 'Review the evidence and choose a fix for this finding.')}</p>
        ${finding.nodes?.[0]?.html ? `<pre class="solver-code">${esc(truncate(finding.nodes[0].html, 520))}</pre>` : ''}
      </div>
      <div class="solver-chat ${hasAnswer ? 'has-answer' : ''}">
        <label class="sr-only" for="solution-${esc(finding.id)}">Solution, replacement code or instructions for DAXA</label>
        <textarea class="input" id="solution-${esc(finding.id)}" rows="4" ${hasAnswer ? 'hidden' : ''} data-solution-input="${esc(finding.id)}" placeholder="Paste the replacement code or describe the solution… or tell DAXA what to change and ask it to resolve the finding.">${esc(state.solutionText || solution?.solution || '')}</textarea>
        <div class="solver-actions">
          <button class="btn accent solver-save-btn" type="button" data-action="save-solution" data-id="${esc(finding.id)}">Save solution &amp; mark solved</button>
          <div class="solver-secondary-actions">
            <button class="btn small solver-ai-btn" type="button" data-action="ask-ai-finding" data-id="${esc(finding.id)}" ${fixesReady && !hasAnswer ? '' : 'disabled'} ${hasAnswer ? 'hidden' : ''} title="${fixesReady ? 'Ask DAXA to propose a fix for this finding' : 'Wait for the audit scan to finish'}">Ask DAXA to resolve ${icon('spark')}</button>
            ${solution ? `<button class="btn small danger" type="button" data-action="clear-solution" data-id="${esc(finding.id)}">Clear solution</button>` : ''}
            <button class="btn small ghost" type="button" data-action="close-solution">Close</button>
          </div>
          <p class="tiny muted solver-save-hint">Saves the solution into the project output file and records a commit-style history entry you can review later.</p>
        </div>
        ${renderFindingAnswer(finding.id)}
        ${renderSolutionHistory(finding)}
      </div>
    </div>` : ''}
  </article>`;
}

function renderSolutionsTab(detail) {
  const fixesReady = auditFixesReady();
  const groups = new Map();
  for (const finding of detail.findings) {
    const key = finding.recipe_id || finding.rule_id;
    if (!groups.has(key)) groups.set(key, { ruleId: key, recipe: finding.recipe || {}, findings: [], pages: new Set() });
    const group = groups.get(key);
    group.findings.push(finding);
    if (finding.page?.route) group.pages.add(finding.page.route);
  }
  const solutions = [...groups.values()].sort((a, b) => {
    const sa = Math.min(...a.findings.map((finding) => SEVERITY_ORDER.indexOf(finding.severity)));
    const sb = Math.min(...b.findings.map((finding) => SEVERITY_ORDER.indexOf(finding.severity)));
    return sa - sb || b.findings.length - a.findings.length;
  });
  return `<section aria-labelledby="solutions-title">
    <div class="section-head solutions-head">
      <div><h2 id="solutions-title">Solutions for this project</h2><p>Each detected problem is paired with plain-language impact, implementation steps and a route into the agent.</p></div>
      <a class="btn small" href="#/recipes">Browse all 41 recipes ${icon('book')}</a>
    </div>
    ${solutions.length ? `<div class="solution-list">${solutions.map(({ ruleId, recipe, findings, pages }) => {
      const first = findings[0];
      const worst = findings.slice().sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))[0];
      return `<article class="solution-card">
        <div class="solution-card-head">
          <div><div class="row" style="gap:6px;flex-wrap:wrap">${severityBadge(worst.severity)}<span class="chip soft">${esc(recipe.category || 'Accessibility')}</span>${recipe.effort ? `<span class="chip layer">${esc(recipe.effort)} fix</span>` : ''}</div><h3>${esc(recipe.title || first.title)}</h3><p>${esc(recipe.summary || first.description || 'Remediation guidance for this rule.')}</p></div>
          <div class="solution-count"><strong>${findings.length}</strong><small>finding${findings.length === 1 ? '' : 's'}</small></div>
        </div>
        <p class="solution-impact"><strong>Who it affects:</strong> ${esc(recipe.affected || 'People using assistive technology, keyboard navigation or magnification.')}</p>
        <div class="solution-meta"><span class="mono">${esc(ruleId)}</span><span>·</span><span>${pages.size} page${pages.size === 1 ? '' : 's'}</span>${(worst.wcag || []).slice(0, 3).map((criterion) => `<span class="chip wcag">WCAG ${esc(criterion)}</span>`).join('')}</div>
        ${Array.isArray(recipe.steps) && recipe.steps.length ? `<details class="solution-details"><summary>Steps and example</summary><ol class="steps">${recipe.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>${recipe.code ? `<pre class="code-block">${esc(recipe.code)}</pre>` : ''}${recipe.warning ? `<div class="warning-box" style="margin-top:9px">${icon('alert')}<span>${esc(recipe.warning)}</span></div>` : ''}</details>` : ''}
        <div class="solution-actions"><button class="btn small" type="button" data-action="view-finding" data-id="${esc(first.id)}">View evidence</button><button class="btn small accent" type="button" data-action="agent-one" data-id="${esc(first.id)}" ${fixesReady ? '' : 'disabled'} title="${fixesReady ? 'Draft a fix with the agent' : 'Wait for the audit scan to finish'}">Draft fix ${icon('spark')}</button><a class="btn small ghost" href="#/audit/${esc(detail.audit.id)}/findings">All findings</a></div>
      </article>`;
    }).join('')}</div>` : `<div class="empty-state"><div class="empty-mark">${icon('check')}</div><h3>No findings were recorded</h3><p>The project has no automated findings. Use the manual review tab to record what automation cannot test.</p><button class="btn" type="button" data-action="tab" data-tab="manual">Open manual review</button></div>`}
  </section>`;
}

function contrastValues() {
  return {
    fg: normalizeHex(state.tools.contrastFg) || '#14171c',
    bg: normalizeHex(state.tools.contrastBg) || '#fffdf8',
  };
}

function normalizeHex(value) {
  let raw = String(value || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) raw = raw.split('').map((char) => char + char).join('');
  if (!/^[0-9a-f]{6}$/i.test(raw)) return null;
  return `#${raw.toLowerCase()}`;
}

function hexToRgb(hex) {
  const value = String(normalizeHex(hex) || '#000000').replace('#', '');
  return { r: parseInt(value.slice(0, 2), 16), g: parseInt(value.slice(2, 4), 16), b: parseInt(value.slice(4, 6), 16) };
}

function rgbToHex({ r, g, b }) {
  const part = (channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function contrastRatio(fg, bg) {
  const luminance = (hex) => {
    const { r, g, b } = hexToRgb(hex);
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function nearestPassingColor(baseHex, againstHex, target) {
  const base = normalizeHex(baseHex) || '#000000';
  const against = normalizeHex(againstHex) || '#ffffff';
  const currentRatio = contrastRatio(base, against);
  if (currentRatio >= target) return { hex: base, ratio: currentRatio, changed: false };
  const baseRgb = hexToRgb(base);
  let best = null;
  for (const targetHex of ['#000000', '#ffffff']) {
    const targetRgb = hexToRgb(targetHex);
    if (contrastRatio(targetHex, against) < target) continue;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 18; i += 1) {
      const mid = (low + high) / 2;
      const candidate = rgbToHex({
        r: baseRgb.r + (targetRgb.r - baseRgb.r) * mid,
        g: baseRgb.g + (targetRgb.g - baseRgb.g) * mid,
        b: baseRgb.b + (targetRgb.b - baseRgb.b) * mid,
      });
      if (contrastRatio(candidate, against) >= target) high = mid;
      else low = mid;
    }
    const hex = rgbToHex({
      r: baseRgb.r + (targetRgb.r - baseRgb.r) * high,
      g: baseRgb.g + (targetRgb.g - baseRgb.g) * high,
      b: baseRgb.b + (targetRgb.b - baseRgb.b) * high,
    });
    const candidateRgb = hexToRgb(hex);
    const distance = Math.hypot(candidateRgb.r - baseRgb.r, candidateRgb.g - baseRgb.g, candidateRgb.b - baseRgb.b);
    if (!best || distance < best.distance) best = { hex, ratio: contrastRatio(hex, against), distance, changed: true };
  }
  return best || { hex: base, ratio: currentRatio, changed: false };
}

function contrastSuggestionMarkup(fg, bg) {
  const suggestions = [
    { id: 'fg-aa', label: 'Foreground · AA normal', target: 4.5, current: fg, against: bg, applyFg: true },
    { id: 'fg-aaa', label: 'Foreground · AAA normal', target: 7, current: fg, against: bg, applyFg: true },
    { id: 'bg-aa', label: 'Background · AA normal', target: 4.5, current: bg, against: fg, applyFg: false },
    { id: 'bg-aaa', label: 'Background · AAA normal', target: 7, current: bg, against: fg, applyFg: false },
  ];
  return `<div class="contrast-suggestion-head"><strong>Nearest passing colors</strong><span>Smallest RGB adjustment to meet the target</span></div>
    <div class="contrast-suggestion-grid">${suggestions.map((item) => {
      const result = nearestPassingColor(item.current, item.against, item.target);
      const nextFg = item.applyFg ? result.hex : fg;
      const nextBg = item.applyFg ? bg : result.hex;
      return `<div class="contrast-suggestion ${result.changed ? '' : 'pass'}">
        <span>${esc(item.label)} <small>${item.target}:1</small></span>
        <strong class="mono">${result.changed ? esc(result.hex) : 'Passes'}</strong>
        <em>${result.ratio.toFixed(2)}:1</em>
        ${result.changed
          ? `<button class="btn small" type="button" data-action="apply-contrast-suggestion" data-fg="${esc(nextFg)}" data-bg="${esc(nextBg)}">Use</button>`
          : '<span class="badge success">OK</span>'}
      </div>`;
    }).join('')}</div>`;
}

function contrastMarkup() {
  const { fg, bg } = contrastValues();
  const ratio = contrastRatio(fg, bg);
  const checks = [
    ['AA normal text', 4.5],
    ['AA large text', 3],
    ['AAA normal text', 7],
    ['AAA large text', 4.5],
  ];
  return `<div class="contrast-result" id="contrast-result" aria-live="polite">
    <div class="contrast-ratio"><strong id="contrast-ratio">${ratio.toFixed(2)}:1</strong><span id="contrast-label">${ratio >= 7 ? 'Very strong' : ratio >= 4.5 ? 'Meets AA for normal text' : ratio >= 3 ? 'Only large text may pass' : 'Below AA'}</span></div>
    <div class="contrast-checks" id="contrast-checks">${checks.map(([label, minimum]) => `<span class="${ratio >= minimum ? 'pass' : 'fail'}" data-min="${minimum}"><span>${ratio >= minimum ? '✓' : '×'}</span>${esc(label)} <small>${minimum}:1</small></span>`).join('')}</div>
    <div class="contrast-suggestions" id="contrast-suggestions">${contrastSuggestionMarkup(fg, bg)}</div>
    <p class="tiny muted">Uses the WCAG 2.x relative-luminance formula. Preview only: confirm the actual text size, weight, state and background behind images, gradients or transparency in the rendered component.</p>
  </div>`;
}

function contrastToolContent() {
  const { fg, bg } = contrastValues();
  return `<p class="tool-intro">Check any foreground/background pair by color picker or HEX value. Suggestions find the nearest passing color by adjusting only one side.</p>
    <div class="contrast-inputs">
      <div class="contrast-field">
        <label for="contrast-fg">Foreground</label>
        <input type="color" id="contrast-fg" value="${esc(fg)}">
        <input class="input mono contrast-hex" id="contrast-fg-text" data-contrast-hex="fg" value="${esc(fg)}" maxlength="7" spellcheck="false" aria-label="Foreground hex color">
      </div>
      <div class="contrast-field">
        <label for="contrast-bg">Background</label>
        <input type="color" id="contrast-bg" value="${esc(bg)}">
        <input class="input mono contrast-hex" id="contrast-bg-text" data-contrast-hex="bg" value="${esc(bg)}" maxlength="7" spellcheck="false" aria-label="Background hex color">
      </div>
    </div>
    <div class="contrast-tools-row">
      <button class="btn small" type="button" data-action="swap-contrast">Swap colors</button>
      <button class="btn small" type="button" data-action="reset-contrast">Reset</button>
    </div>
    <div class="contrast-preview" id="contrast-preview" style="background:${esc(bg)};color:${esc(fg)}">The quick brown fox jumps over the lazy dog.</div>
    ${contrastMarkup()}`;
}

function visionFilterDefs() {
  const matrices = {
    protanopia: '0.152286 1.052583 -0.204868 0 0 0.114503 0.786281 0.099216 0 0 -0.003882 -0.048116 1.051998 0 0 0 0 0 1 0',
    protanomaly: '0.491372 0.631550 -0.122922 0 0 0.068702 0.871769 0.059530 0 0 -0.002329 -0.028870 1.031199 0 0 0 0 0 1 0',
    deuteranopia: '0.367322 0.860646 -0.227968 0 0 0.280085 0.672501 0.047413 0 0 -0.011820 0.042940 0.968881 0 0 0 0 0 1 0',
    deuteranomaly: '0.620393 0.516388 -0.136781 0 0 0.168051 0.803501 0.028448 0 0 -0.007092 0.025761 0.981331 0 0 0 0 0 1 0',
    tritanopia: '1.255528 -0.076749 -0.178779 0 0 -0.078411 0.930809 0.147602 0 0 0.004733 0.691367 0.303900 0 0 0 0 0 1 0',
    tritanomaly: '1.153317 -0.046049 -0.107267 0 0 -0.047050 0.958485 0.088565 0 0 0.002840 0.414820 0.582338 0 0 0 0 0 1 0',
    achromatopsia: '0.299 0.587 0.114 0 0 0.299 0.587 0.114 0 0 0.299 0.587 0.114 0 0 0 0 0 1 0',
  };
  return `<svg class="vision-filter-defs" aria-hidden="true" focusable="false">${Object.entries(matrices).map(([name, values]) => `<filter id="vision-${name}"><feColorMatrix type="matrix" values="${values}"/></filter>`).join('')}</svg>`;
}

function visionToolContent(detail) {
  const pages = detail.pages || [];
  const imagePages = pages.filter((page) => page.screenshotUrl || page.screenshot);
  const visionIndex = Math.min(Math.max(0, Number(state.tools.visionPage) || 0), Math.max(0, imagePages.length - 1));
  const visionPage = imagePages[visionIndex] || null;
  const mode = state.tools.visionMode || 'none';
  const modes = [
    ['none', 'Original'],
    ['protanopia', 'Protanopia'],
    ['protanomaly', 'Protanomaly'],
    ['deuteranopia', 'Deuteranopia'],
    ['deuteranomaly', 'Deuteranomaly'],
    ['tritanopia', 'Tritanopia'],
    ['tritanomaly', 'Tritanomaly'],
    ['achromatopsia', 'Achromatopsia'],
    ['cataract', 'Cataract / glare'],
    ['blur', 'Blurred vision'],
  ];
  return `<p class="tool-intro">Preview page evidence through color-vision differences, cataract-like glare and blur. Dichromacy and anomaly matrices follow Machado et al. (2009) approximations; this is a design aid, not a clinical diagnosis.</p>
    ${visionPage ? `<div class="vision-controls">
      <div class="vision-modes" role="group" aria-label="Vision simulation">
        ${modes.map(([value, label]) => `<button class="chip ${mode === value ? 'active' : ''}" type="button" data-action="vision-mode" data-mode="${value}" aria-pressed="${mode === value}">${label}</button>`).join('')}
      </div>
      ${imagePages.length > 1 ? `<label class="sr-only" for="vision-page">Evidence page</label><select class="select" id="vision-page">${imagePages.map((page, index) => `<option value="${index}" ${index === visionIndex ? 'selected' : ''}>${esc(page.route || page.url)} · ${esc(pageViewLabel(page))}</option>`).join('')}</select>` : ''}
    </div>
    <div class="vision-frame" tabindex="0" role="region" aria-label="Scrollable page evidence preview"><img id="vision-image" class="vision-${esc(mode)}" src="${esc(visionPage.screenshotUrl || `/evidence/${visionPage.screenshot}`)}" alt="Audited page evidence for ${esc(visionPage.route || visionPage.url)}"><span class="vision-caption" id="vision-caption">${esc(visionPage.route || visionPage.url)} · ${esc(visionPage.viewport)}</span></div>
    ${visionFilterDefs()}` : '<div class="empty-mini">No page screenshot is stored for this project. Re-audit to capture evidence.</div>'}`;
}

function headingOutlineSummary(headings = []) {
  const levels = (headings || []).map((heading) => Number(heading.level) || 0).filter(Boolean);
  const h1Count = levels.filter((level) => level === 1).length;
  const skipped = [];
  for (let index = 1; index < levels.length; index += 1) {
    if (levels[index] - levels[index - 1] > 1) {
      skipped.push({ from: levels[index - 1], to: levels[index], text: headings[index]?.text || '' });
    }
  }
  return {
    total: levels.length,
    h1Count,
    skipped,
    maxDepth: levels.length ? Math.max(...levels) : 0,
  };
}

function typographySignals(typography) {
  const bodySize = Number(typography.body?.fontSize) || 0;
  const lineHeight = Number(typography.body?.lineHeight) || 0;
  const ratio = bodySize && lineHeight ? lineHeight / bodySize : null;
  const outline = headingOutlineSummary(typography.headings || []);
  const paragraphs = typography.paragraphStats || null;
  const signals = [
    {
      label: 'Body size',
      value: bodySize ? `${bodySize}px` : '—',
      status: bodySize && bodySize < 16 ? 'watch' : 'pass',
      note: bodySize && bodySize < 16
        ? '16px is a common readable baseline; smaller body text increases zoom and reflow strain. WCAG does not set a fixed minimum.'
        : 'At or above a typical readable baseline.',
    },
    {
      label: 'Line height',
      value: ratio ? `${ratio.toFixed(2)}×` : 'Normal',
      status: ratio && ratio < 1.4 ? 'watch' : 'pass',
      note: ratio && ratio < 1.4
        ? 'Dense leading below ~1.4 can hurt readability. Test WCAG 1.4.12 text spacing overrides (1.5× line height, 0.12em letter spacing, 0.16em word spacing).'
        : 'Comfortable default leading. Still verify 1.4.12 overrides.',
    },
    {
      label: 'Small text',
      value: String(typography.smallTextCount || 0),
      status: (typography.smallTextCount || 0) > Math.max(8, (typography.sampled || 0) * 0.2) ? 'watch' : 'pass',
      note: (typography.smallTextCount || 0) > 0
        ? 'Visible samples under 14px. Small text is not automatically non-conformant, but magnifier and low-vision users may struggle.'
        : 'No sampled visible text below 14px.',
    },
    {
      label: 'Font families',
      value: String(typography.fontFamilies?.length || 0),
      status: (typography.fontFamilies?.length || 0) > 3 ? 'watch' : 'pass',
      note: (typography.fontFamilies?.length || 0) > 3
        ? 'More than three sampled families can add visual noise and font-loading risk.'
        : 'A focused font palette.',
    },
    {
      label: 'Heading outline',
      value: `${outline.total} heading${outline.total === 1 ? '' : 's'}`,
      status: (outline.h1Count !== 1 || outline.skipped.length) ? 'watch' : 'pass',
      note: outline.h1Count === 0
        ? 'No visible H1 was captured. Confirm the page has a meaningful primary heading.'
        : outline.h1Count > 1
          ? `${outline.h1Count} visible H1s. Multiple H1s are allowed by HTML but confirm the outline still communicates structure.`
          : outline.skipped.length
            ? `${outline.skipped.length} skipped heading level${outline.skipped.length === 1 ? '' : 's'} (for example H${outline.skipped[0].from} → H${outline.skipped[0].to}).`
            : 'One H1 and no skipped outline levels in the captured headings.',
    },
  ];
  if (paragraphs) {
    const avg = Number(paragraphs.averageCharactersPerLine) || 0;
    signals.push({
      label: 'Line length',
      value: avg ? `${Math.round(avg)} ch` : '—',
      status: avg && (avg > 80 || avg < 30) ? 'watch' : 'pass',
      note: avg && avg > 80
        ? 'Long lines around or above 80 characters slow line tracking. Aim for roughly 45–75 characters where layout allows.'
        : avg && avg < 30
          ? 'Very short lines can increase reading effort for paragraph text.'
          : 'Paragraph measure is within a comfortable range.',
    });
  }
  return signals;
}

function typographyToolContent(detail) {
  const pages = detail.pages || [];
  const typographyPage = pages.find((page) => page.meta?.typography) || null;
  const typography = typographyPage?.meta?.typography || null;
  if (!typography) {
    return `<p class="tool-intro">Typography measurements are collected from the rendered DOM during an audit.</p>
      <div class="empty-mini">Typography metadata is not available for this audit yet. Re-audit the project to collect it.</div>
      <button class="btn small" type="button" data-action="reaudit-project" data-id="${esc(detail.audit.id)}">Re-audit to collect typography</button>`;
  }
  const signals = typographySignals(typography);
  return `<p class="tool-intro">Fonts, sizes and readability signals collected from the rendered DOM. These are design review heuristics, not WCAG pass/fail claims.</p>
    <div class="type-summary">
      <div><span class="stat-card-label">Body</span><strong>${esc(typography.body?.fontSize || '—')}px</strong><small>${esc(typography.body?.fontFamily || '—')}</small></div>
      <div><span class="stat-card-label">Line height</span><strong>${typography.body?.lineHeight ? `${esc(typography.body.lineHeight)}px` : 'Normal'}</strong><small>declared on body</small></div>
      <div><span class="stat-card-label">Small text</span><strong>${typography.smallTextCount || 0}</strong><small>visible samples under 14px</small></div>
      <div><span class="stat-card-label">Families</span><strong>${typography.fontFamilies?.length || 0}</strong><small>in sampled text</small></div>
    </div>
    <div class="type-signals" aria-label="Readability signals">${signals.map((signal) => `<div class="type-signal ${signal.status}">
      <div><span class="stat-card-label">${esc(signal.label)}</span><strong>${esc(signal.value)}</strong><span class="badge ${signal.status === 'pass' ? 'success' : 'moderate'}">${signal.status === 'pass' ? 'Comfortable' : 'Review'}</span></div>
      <p>${esc(signal.note)}</p>
    </div>`).join('')}</div>
    <div class="type-columns">
      <div><h4>Heading scale</h4><div class="type-table">${(typography.headings || []).slice(0, 12).map((heading) => `<div><span class="chip wcag">H${heading.level}</span><span class="type-sample">${esc(truncate(heading.text, 70))}</span><span class="mono">${esc(heading.fontSize)}px</span><span class="mono">${esc(heading.lineHeight || '—')}</span></div>`).join('') || '<p class="small muted">No headings found.</p>'}</div></div>
      <div><h4>Font families</h4><div class="type-table">${(typography.fontFamilies || []).slice(0, 8).map((family) => `<div><span class="type-sample">${esc(family.family)}</span><span class="mono">${family.count} samples</span><span class="mono">${family.sizes.join(', ')}px</span></div>`).join('') || '<p class="small muted">No text samples found.</p>'}</div></div>
    </div>
    <p class="tiny muted">Capture: ${esc(typographyPage?.route || typographyPage?.url || '')} · ${esc(typographyPage?.viewport || '')}. Text-spacing checks follow WCAG 1.4.12; line-length guidance is heuristic.</p>`;
}

function monitoringRuns(detail) {
  const current = detail.audit;
  const key = sourceKey(current);
  const byId = new Map();
  for (const run of state.audits || []) {
    if (run?.id && !run.verificationOf) byId.set(run.id, run);
  }
  byId.set(current.id, { ...(byId.get(current.id) || {}), ...current, summary: current.summary || detail.audit.summary });
  return [...byId.values()]
    .filter((run) => sourceKey(run) === key)
    .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
}

function monitoringToolContent(detail) {
  const runs = monitoringRuns(detail);
  const current = runs.find((run) => run.id === detail.audit.id) || detail.audit;
  const previous = runs.find((run) => run.id !== current.id) || null;
  const metrics = (run) => {
    const summary = run?.summary || {};
    const severity = summary.severity || {};
    return {
      total: Number(summary.findingsTotal ?? 0),
      serious: Number(severity.critical || 0) + Number(severity.serious || 0),
      review: Number(severity.review ?? summary.reviewFindings ?? 0),
      critical: Number(severity.critical || 0),
      seriousOnly: Number(severity.serious || 0),
    };
  };
  const cur = metrics(current);
  const prev = previous ? metrics(previous) : null;
  const delta = (value, before) => {
    if (before == null) return '';
    const diff = value - before;
    if (diff === 0) return '<span class="monitor-delta flat">No change</span>';
    return `<span class="monitor-delta ${diff < 0 ? 'better' : 'worse'}">${diff < 0 ? '▼' : '▲'} ${Math.abs(diff)} vs previous</span>`;
  };
  const target = detail.audit.source_type === 'url' && /^https?:\/\//i.test(detail.audit.source || '')
    ? detail.audit.source
    : 'https://your-site.example';
  return `<p class="tool-intro">Local monitoring compares audit runs for this project so you can spot regressions after each change. For scheduled checks outside the app, wire an open-source CLI into CI or cron.</p>
    <div class="monitor-summary">
      <div class="monitor-stat"><span class="stat-card-label">Critical + serious</span><strong>${cur.serious}</strong>${delta(cur.serious, prev?.serious)}</div>
      <div class="monitor-stat"><span class="stat-card-label">All findings</span><strong>${cur.total}</strong>${delta(cur.total, prev?.total)}</div>
      <div class="monitor-stat"><span class="stat-card-label">Needs review</span><strong>${cur.review}</strong>${delta(cur.review, prev?.review)}</div>
      <div class="monitor-stat"><span class="stat-card-label">Recorded runs</span><strong>${runs.length}</strong><span class="monitor-delta flat">${previous ? `Compared with ${esc(fmtDate(previous.created_at))}` : 'First recorded run'}</span></div>
    </div>
    <div class="monitor-grid">
      <section class="monitor-card" aria-labelledby="monitor-history-title">
        <div class="monitor-card-head"><div><span class="kicker">Local history</span><h4 id="monitor-history-title">Project runs</h4></div><button class="btn small" type="button" data-action="reaudit-project" data-id="${esc(detail.audit.id)}">Re-audit now</button></div>
        <div class="monitor-table">
          ${runs.slice(0, 6).map((run) => {
            const m = metrics(run);
            const isCurrent = run.id === detail.audit.id;
            return `<a class="monitor-run ${isCurrent ? 'current' : ''}" href="#/audit/${esc(run.id)}">
              <span><strong>${isCurrent ? 'Current run' : fmtDate(run.created_at)}</strong><small>${run.status === 'complete' ? `${m.total} findings` : esc(STATUS_LABEL[run.status] || run.status)} · ${m.serious} critical/serious</small></span>
              <span class="monitor-run-counts">${run.status === 'complete' ? `<span class="badge ${m.serious ? 'serious' : 'success'}">${m.serious ? `${m.serious} serious` : 'No serious'}</span><span class="badge review">${m.review} review</span>` : statusBadge(run.status)}</span>
            </a>`;
          }).join('')}
        </div>
        ${!previous ? '<p class="tiny muted" style="margin-top:10px">Run a second audit after changes to unlock delta tracking and regression detection.</p>' : ''}
      </section>
      <section class="monitor-card" aria-labelledby="monitor-ci-title">
        <div class="monitor-card-head"><div><span class="kicker">Outside the app</span><h4 id="monitor-ci-title">Open-source monitoring recipes</h4></div></div>
        <p class="small muted">Schedule one of these in GitHub Actions, GitLab CI or cron. They complement this workbench; none can prove full WCAG conformance alone.</p>
        <div class="monitor-recipe"><strong>axe-core CLI</strong><pre class="code-block">npx @axe-core/cli ${esc(target)} --exit</pre><a href="https://github.com/dequelabs/axe-core-npm/tree/develop/packages/cli" target="_blank" rel="noopener">axe-core CLI ${icon('external')}</a></div>
        <div class="monitor-recipe"><strong>Pa11y</strong><pre class="code-block">npx pa11y ${esc(target)} --standard WCAG2AA</pre><a href="https://github.com/pa11y/pa11y" target="_blank" rel="noopener">Pa11y ${icon('external')}</a></div>
        <div class="monitor-recipe"><strong>Lighthouse CI</strong><pre class="code-block">npx @lhci/cli autorun --collect.url=${esc(target)}</pre><a href="https://github.com/GoogleChrome/lighthouse-ci" target="_blank" rel="noopener">Lighthouse CI ${icon('external')}</a></div>
      </section>
    </div>`;
}

const INSPECT_GUIDES = {
  'alt-text': [
    'Every meaningful image needs a concise text alternative that communicates its purpose in context, not a filename or placeholder.',
    'Decorative images should use alt="" so screen readers skip them; linked images must describe the link destination or purpose.',
    'Complex charts, diagrams and infographics need a short alt plus a nearby long description or data table.',
    'Do not repeat the same text in an image alt and adjacent visible text when it creates redundant announcements.',
  ],
  headings: [
    'Use headings for document structure, not visual styling. Start with a meaningful H1 and avoid skipping levels.',
    'Keep heading text descriptive and unique; screen-reader users often navigate by heading list.',
    'Confirm every heading is visible or intentionally hidden from assistive technology, and that visual hierarchy matches outline hierarchy.',
  ],
  language: [
    'Declare the page language on <html lang="…"> with a valid BCP 47 tag (for example en, en-US, fr).',
    'Mark passages in a different language with a lang attribute so screen readers switch pronunciation.',
    'Do not rely on browser auto-detection alone; verify dialect and pronunciation with a screen reader.',
  ],
  'touch-targets': [
    'WCAG 2.2 AA (2.5.8) requires pointer targets of at least 24 × 24 CSS px unless a spacing exception applies.',
    'WCAG 2.1 AAA (2.5.5) recommends 44 × 44 CSS px; mobile and motor-impaired users benefit from larger hit areas.',
    'Check spacing between adjacent controls, sticky headers, carousels and icon-only buttons at mobile width and 200% zoom.',
  ],
  'focus-order': [
    'Keyboard focus should move in a logical order that matches visual reading and task flow.',
    'Avoid positive tabindex values; use native controls and DOM order. Every interactive control needs a visible focus indicator.',
    'Check modals and menus: move focus in, trap it while open, restore it on close, and always provide a keyboard escape.',
    'Provide a skip link or main landmark and confirm there are no keyboard traps; test with Tab, Shift+Tab, Enter, Space and Escape.',
  ],
  landmarks: [
    'Use one main landmark, plus banner, contentinfo and navigation regions where appropriate so assistive technology can jump between regions.',
    'When multiple navigation or complementary landmarks exist, give each a unique accessible label.',
    'Banner, main and contentinfo should be top-level landmarks, not nested inside another landmark.',
  ],
};

function inspectionMeta(detail) {
  return detail.pages?.find((page) => page.meta?.inspection)?.meta?.inspection || null;
}

function inspectMetadataContent(detail, tool) {
  const meta = inspectionMeta(detail);
  const typography = detail.pages.find((page) => page.meta?.typography)?.meta?.typography;
  if (tool === 'headings') {
    const headings = meta?.headings?.length ? meta.headings : (typography?.headings || []);
    if (!headings.length) return '';
    const outline = headingOutlineSummary(headings);
    return `<div class="inspect-meta-card">
      <div class="inspect-meta-head"><h3>Captured heading outline</h3><span class="chip soft">${outline.total} headings · ${outline.h1Count} H1 · max depth H${outline.maxDepth}</span></div>
      <div class="inspect-alerts">${outline.h1Count === 0 ? '<span class="badge moderate">No visible H1 captured</span>' : ''}${outline.h1Count > 1 ? `<span class="badge moderate">${outline.h1Count} visible H1s</span>` : ''}${outline.skipped.length ? `<span class="badge moderate">${outline.skipped.length} skipped level${outline.skipped.length === 1 ? '' : 's'}</span>` : '<span class="badge success">No skipped levels</span>'}</div>
      <div class="inspect-table">${headings.slice(0, 18).map((heading) => `<div><span class="chip wcag">H${heading.level}</span><span>${esc(truncate(heading.text, 90))}</span><span class="mono">${esc(heading.fontSize || '')}${heading.fontSize ? 'px' : ''}</span></div>`).join('')}</div>
    </div>`;
  }
  if (tool === 'alt-text' && meta?.images) {
    const images = meta.images;
    const statusClass = images.missingAlt ? 'moderate' : 'success';
    return `<div class="inspect-meta-card">
      <div class="inspect-meta-head"><h3>Image text-alternative inventory</h3><span class="badge ${statusClass}">${images.total} images</span></div>
      <div class="inspect-meta-stats">
        <span><strong>${images.withAlt}</strong> with alt</span>
        <span><strong>${images.emptyAlt}</strong> decorative (empty)</span>
        <span><strong>${images.missingAlt}</strong> missing alt</span>
      </div>
      ${images.samples?.length ? `<div class="inspect-table">${images.samples.slice(0, 12).map((image) => `<div><span class="chip ${image.missing ? 'warn' : 'soft'}">${image.missing ? 'missing' : image.decorative ? 'decorative' : 'alt'}</span><span>${esc(truncate(image.missing ? '(no alt attribute)' : image.decorative ? '(empty alt)' : image.alt, 70))}</span><span class="mono">${esc(truncate(image.selector, 36))}</span></div>`).join('')}</div>` : ''}
    </div>`;
  }
  if (tool === 'language' && meta) {
    return `<div class="inspect-meta-card">
      <div class="inspect-meta-head"><h3>Document language</h3><span class="badge ${meta.lang ? 'success' : 'moderate'}">${meta.lang ? esc(meta.lang) : 'Not declared'}</span></div>
      <p class="small muted">Detected on <code>&lt;html lang&gt;</code>. Confirm the tag is a valid BCP 47 language code and matches the main page language.</p>
    </div>`;
  }
  if (tool === 'touch-targets' && meta?.touchTargets) {
    const targets = meta.touchTargets;
    return `<div class="inspect-meta-card">
      <div class="inspect-meta-head"><h3>Pointer target measurements</h3><span class="chip soft">WCAG 2.2 AA minimum 24 × 24 CSS px</span></div>
      <div class="inspect-meta-stats">
        <span><strong>${targets.under24}</strong> under 24 px</span>
        <span><strong>${targets.under44}</strong> under 44 px</span>
        <span><strong>${targets.checked}</strong> controls measured</span>
      </div>
      ${targets.samples?.length ? `<div class="inspect-table">${targets.samples.slice(0, 12).map((target) => `<div><span class="chip ${target.width < 24 || target.height < 24 ? 'warn' : 'soft'}">${Math.round(target.width)}×${Math.round(target.height)}</span><span>${esc(truncate(target.text || target.selector, 64))}</span><span class="mono">${esc(truncate(target.selector, 32))}</span></div>`).join('')}</div>` : ''}
    </div>`;
  }
  if (tool === 'focus-order' && meta?.focusOrder?.length) {
    return `<div class="inspect-meta-card">
      <div class="inspect-meta-head"><h3>Approximate tab order</h3><span class="chip soft">${meta.focusOrder.length} captured stops</span></div>
      <div class="inspect-table focus-order-table">${meta.focusOrder.slice(0, 18).map((item, index) => `<div><span class="chip wcag">${index + 1}</span><span><strong>${esc(item.tag)}</strong> ${esc(truncate(item.name || '(unlabelled)', 60))}</span><span class="mono">${esc(truncate(item.selector, 38))}</span></div>`).join('')}</div>
      <p class="tiny muted">DOM/tabindex approximation; confirm actual sequence with the keyboard and a screen reader.</p>
    </div>`;
  }
  if (tool === 'landmarks' && meta?.landmarks) {
    const l = meta.landmarks;
    return `<div class="inspect-meta-card">
      <div class="inspect-meta-head"><h3>Detected landmarks</h3><span class="chip soft">HTML and ARIA roles</span></div>
      <div class="landmark-grid">
        ${[['Main', l.main, 'main'], ['Banner', l.banner, 'banner'], ['Contentinfo', l.contentinfo, 'contentinfo'], ['Navigation', l.navigation, 'navigation'], ['Complementary', l.complementary, 'complementary'], ['Search', l.search, 'search']].map(([label, count, key]) => `<div class="landmark-card ${count ? 'present' : 'missing'}"><strong>${label}</strong><span>${count} found</span></div>`).join('')}
      </div>
      ${l.unlabeledNav ? `<p class="tiny muted">${l.unlabeledNav} navigation landmark${l.unlabeledNav === 1 ? '' : 's'} without an accessible name. Label multiple nav regions.</p>` : ''}
    </div>`;
  }
  return '';
}

function inspectToolContent(detail, tool) {
  const findings = toolFindings(detail, tool);
  const metadata = inspectMetadataContent(detail, tool);
  const guide = INSPECT_GUIDES[tool] || [];
  return `${metadata}
    ${findings.length ? `<div class="inspect-list">${findings.map((finding) => `<article class="inspect-card">
      <div class="inspect-card-head"><div class="row" style="gap:6px;flex-wrap:wrap">${severityBadge(finding.severity)}<span class="chip soft">${esc(finding.rule_id)}</span></div><span class="tiny mono">${esc(finding.page?.viewport || '')} · ${(() => { try { return new URL(finding.page?.url).pathname; } catch { return finding.page?.route || ''; } })()}</span></div>
      <h3>${esc(finding.title)}</h3>
      <p>${esc(finding.description || '')}</p>
      <div class="inspect-card-foot"><span>${plural(finding.nodes?.length || 0, 'instance')}</span>${(finding.wcag || []).slice(0, 4).map((criterion) => `<span class="chip wcag">WCAG ${esc(criterion)}</span>`).join('')}<button class="btn small" type="button" data-action="view-finding" data-id="${esc(finding.id)}">Evidence</button></div>
    </article>`).join('')}</div>` : `<div class="inspect-empty"><div class="empty-mark">${icon('check')}</div><h3>No detected issues in this tool</h3><p>Automation has limits. Confirm the rendered experience manually before calling it clear.</p></div>`}
    ${guide.length ? `<details class="inspect-guide"><summary>Manual checklist and WCAG focus for ${esc(TOOL_LABEL[tool] || 'this tool')}</summary><ul>${guide.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>${!inspectionMeta(detail) ? '<p class="tiny muted">Re-audit this project to collect the expanded DOM inventory for this tool.</p>' : ''}</details>` : ''}`;
}

function renderInspectTool(detail, tool) {
  const findings = toolFindings(detail, tool);
  const pageCount = new Set(findings.map((finding) => finding.page_id)).size;
  return `<section class="tools-section" aria-labelledby="inspect-tool-title">
    <div class="tool-page-head"><a class="btn ghost small" href="#/audit/${esc(detail.audit.id)}/tools">← All tools</a><strong>${esc(TOOL_LABEL[tool] || 'Inspect')}</strong></div>
    <div class="section-head"><div><h2 id="inspect-tool-title">${esc(TOOL_LABEL[tool] || 'Inspect')}</h2><p>${esc(TOOL_DESCRIPTION[tool] || '')}</p></div><span class="chip soft">${plural(findings.length, 'finding')} · ${plural(pageCount, 'page')}</span></div>
    ${inspectToolContent(detail, tool)}
  </section>`;
}

function testingToolContent(detail, tool) {
  if (tool === 'contrast') return contrastToolContent();
  if (tool === 'vision') return visionToolContent(detail);
  if (tool === 'typography') return typographyToolContent(detail);
  if (tool === 'monitoring') return monitoringToolContent(detail);
  return '';
}

function renderAuditTool(detail, item, { open = false } = {}) {
  const isInspect = Boolean(INSPECT_RULES[item.id]);
  const findings = isInspect ? toolFindings(detail, item.id) : [];
  const status = isInspect
    ? (findings.length ? plural(findings.length, 'finding') : 'No findings')
    : item.id === 'contrast' ? 'Interactive'
      : item.id === 'typography' ? 'Measured'
        : item.id === 'vision' ? 'Preview'
          : item.id === 'monitoring' ? 'History' : 'Tool';
  return `<details class="audit-tool" data-audit-tool="${esc(item.id)}" ${open ? 'open' : ''}>
    <summary>
      <span class="audit-tool-icon" aria-hidden="true">${icon(item.icon)}</span>
      <span class="audit-tool-copy"><strong>${esc(item.label)}</strong><small>${esc(item.description || '')}</small></span>
      <span class="chip soft">${esc(status)}</span>
      <span class="audit-tool-chevron" aria-hidden="true">${icon('chevron')}</span>
    </summary>
    <div class="audit-tool-body">${isInspect ? inspectToolContent(detail, item.id) : testingToolContent(detail, item.id)}</div>
  </details>`;
}

function renderToolsTab(detail, activeTool = null) {
  if (activeTool && INSPECT_RULES[activeTool]) {
    return renderInspectTool(detail, activeTool);
  }
  if (activeTool) {
    const item = TOOL_GROUPS.flatMap((group) => group.items).find((toolItem) => toolItem.id === activeTool);
    if (item) {
      return `<section class="tools-section" aria-labelledby="tools-title">
        <h2 class="sr-only" id="tools-title">${esc(item.label)}</h2>
        <div class="tool-page-head"><a class="btn ghost small" href="#/audit/${esc(detail.audit.id)}/tools">← All tools</a><strong>${esc(item.label)}</strong></div>
        ${renderAuditTool(detail, item, { open: true })}
      </section>`;
    }
  }
  const selection = auditToolSelection(detail);
  const groups = TOOL_GROUPS.map((group) => ({ ...group, selectedItems: group.items.filter((item) => selection.has(item.id)) }));
  const totalSelected = groups.reduce((sum, group) => sum + group.selectedItems.length, 0);
  return `<section class="tools-section" aria-labelledby="tools-title">
    <div class="section-head"><div><h2 id="tools-title">Tools for this audit</h2><p>Selected testing and inspection tools are collapsed below. Open a tool to review its results.</p></div><span class="chip soft">${totalSelected} of ${ALL_TOOL_IDS.length} tools</span></div>
    ${groups.map((group) => `<section class="audit-tool-group" aria-labelledby="audit-tool-group-${group.id}">
      <div class="audit-tool-group-head"><h3 id="audit-tool-group-${group.id}">${esc(group.label)}</h3><span class="summary-meta">${group.selectedItems.length} selected</span></div>
      ${group.selectedItems.length ? `<div class="audit-tool-list">${group.selectedItems.map((item) => renderAuditTool(detail, item)).join('')}</div>` : `<div class="empty-mini">No ${group.label.toLowerCase()} were enabled for this audit.</div>`}
    </section>`).join('')}
    <p class="audit-tools-note">Tool selection is saved with this audit. <a href="#/workspace/tools">Change tools for the next audit</a>.</p>
    <details class="tools-references">
      <summary>Standards and open-source foundations</summary>
      <p>These tools combine WCAG 2.2 AA review methods with patterns from open-source accessibility projects. They are review aids, not compliance claims.</p>
      <div class="tools-reference-links">
        <a href="https://www.w3.org/TR/WCAG22/" target="_blank" rel="noopener">W3C WCAG 2.2 ${icon('external')}</a>
        <a href="https://www.w3.org/WAI/ARIA/apg/" target="_blank" rel="noopener">WAI-ARIA Authoring Practices ${icon('external')}</a>
        <a href="https://github.com/dequelabs/axe-core" target="_blank" rel="noopener">axe-core ${icon('external')}</a>
        <a href="https://github.com/IBMa/equal-access" target="_blank" rel="noopener">IBM Equal Access Checker ${icon('external')}</a>
        <a href="https://github.com/GoogleChrome/lighthouse" target="_blank" rel="noopener">Lighthouse ${icon('external')}</a>
        <a href="https://github.com/pa11y/pa11y" target="_blank" rel="noopener">Pa11y ${icon('external')}</a>
        <a href="https://github.com/Myndex/SAPC-APCA" target="_blank" rel="noopener">SAPC / APCA ${icon('external')}</a>
      </div>
    </details>
  </section>`;
}

function renderContrastResult(fg, bg) {
  const preview = document.getElementById('contrast-preview');
  if (preview) { preview.style.background = bg; preview.style.color = fg; }
  const ratio = contrastRatio(fg, bg);
  const ratioEl = document.getElementById('contrast-ratio');
  const label = document.getElementById('contrast-label');
  if (ratioEl) ratioEl.textContent = `${ratio.toFixed(2)}:1`;
  if (label) label.textContent = ratio >= 7 ? 'Very strong' : ratio >= 4.5 ? 'Meets AA for normal text' : ratio >= 3 ? 'Only large text may pass' : 'Below AA';
  document.querySelectorAll('#contrast-checks [data-min]').forEach((el) => {
    const pass = ratio >= Number(el.dataset.min);
    el.className = pass ? 'pass' : 'fail';
    const icon = el.querySelector('span');
    if (icon) icon.textContent = pass ? '✓' : '×';
  });
  const suggestions = document.getElementById('contrast-suggestions');
  if (suggestions) suggestions.innerHTML = contrastSuggestionMarkup(fg, bg);
}

function setContrastColors(fg, bg) {
  const nextFg = normalizeHex(fg) || '#14171c';
  const nextBg = normalizeHex(bg) || '#fffdf8';
  state.tools.contrastFg = nextFg;
  state.tools.contrastBg = nextBg;
  const fgEl = document.getElementById('contrast-fg');
  const bgEl = document.getElementById('contrast-bg');
  const fgText = document.getElementById('contrast-fg-text');
  const bgText = document.getElementById('contrast-bg-text');
  if (fgEl) fgEl.value = nextFg;
  if (bgEl) bgEl.value = nextBg;
  if (fgText) fgText.value = nextFg;
  if (bgText) bgText.value = nextBg;
  renderContrastResult(nextFg, nextBg);
}

function updateContrastTool() {
  const fgEl = document.getElementById('contrast-fg');
  const bgEl = document.getElementById('contrast-bg');
  if (!fgEl || !bgEl) return;
  const fg = normalizeHex(fgEl.value) || '#14171c';
  const bg = normalizeHex(bgEl.value) || '#fffdf8';
  state.tools.contrastFg = fg;
  state.tools.contrastBg = bg;
  const fgText = document.getElementById('contrast-fg-text');
  const bgText = document.getElementById('contrast-bg-text');
  if (fgText) fgText.value = fg;
  if (bgText) bgText.value = bg;
  renderContrastResult(fg, bg);
}

function setVisionMode(mode) {
  state.tools.visionMode = mode;
  document.querySelectorAll('[data-action="vision-mode"]').forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  const image = document.getElementById('vision-image');
  if (image) image.className = `vision-${mode}`;
}

function renderManualTab(detail) {
  const manual = detail.manual;
  const groups = new Map();
  for (const item of manual.criteria) {
    const key = item.principle || '1';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return `<section aria-labelledby="manual-heading">
    <h2 class="sr-only" id="manual-heading">Manual review record</h2>
    <div class="manual-progress-card">
      <div>
        <span class="stat-card-label" style="font:700 10.5px var(--font-mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)">Manual record</span>
        <div class="big"><span id="manual-reviewed">${manual.progress.reviewed}</span><span class="muted" style="font-size:18px"> / ${manual.progress.total}</span></div>
      </div>
      <div class="meter" style="flex:1"><span id="manual-meter" style="width:${manual.progress.percent}%"></span></div>
      <div class="small muted" style="min-width:170px"><span id="manual-percent">${manual.progress.percent}%</span> of criteria recorded.<br>Automated coverage is not a pass.</div>
    </div>
    <p class="lede" style="font-size:13.5px;margin-bottom:18px">Record the checks a machine cannot make: keyboard order, screen-reader tasks, captions, cognitive load, authentication, error recovery and content quality. “Automated checks clear” only means the mapped rule ran without a finding.</p>
    <div class="manual-grid">
      ${[...groups.entries()].map(([principle, items]) => {
        const reviewed = items.filter((i) => i.status !== 'not-reviewed').length;
        return `<details class="manual-principle" open>
          <summary>
            <h2>${esc(PRINCIPLES[principle] || `Principle ${principle}`)}</h2>
            <span class="summary-meta" data-manual-principle="${esc(principle)}">${reviewed} of ${items.length} recorded</span>
            <span data-icon="chevron"></span>
          </summary>
          <div class="manual-items">
            ${items.map(manualItem).join('')}
          </div>
        </details>`;
      }).join('')}
    </div>
  </section>`;
}

function autoStatusLabel(item) {
  if (item.autoStatus === 'fail') return { label: 'Automated fail', cls: 'critical' };
  if (item.autoStatus === 'review') return { label: 'Needs review', cls: 'review' };
  if (item.autoStatus === 'auto-pass') return { label: 'Automated checks clear', cls: 'success' };
  return { label: 'No automated rule mapped', cls: 'neutral' };
}

function manualStatusLabel(item) {
  if (item.status === 'pass') return { label: 'Manual: Pass', cls: 'success' };
  if (item.status === 'fail') return { label: 'Manual: Fail', cls: 'critical' };
  if (item.status === 'na') return { label: 'Manual: Not applicable', cls: 'neutral' };
  return { label: 'Manual: Not reviewed', cls: 'neutral' };
}

function updateManualItemDom(item) {
  if (!item?.id) return;
  const container = document.querySelector(`[data-manual-item="${CSS.escape(item.id)}"]`);
  if (!container) return;
  const manual = manualStatusLabel(item);
  const badge = container.querySelector('[data-manual-badge]');
  if (badge) {
    badge.className = `badge ${manual.cls}`;
    badge.textContent = manual.label;
    badge.setAttribute('style', 'font-size:9px');
  }
  const conflict = ['pass', 'na'].includes(item.status) && item.autoStatus === 'fail';
  const conflictEl = container.querySelector('[data-manual-conflict]');
  if (conflictEl) conflictEl.hidden = !conflict;
  if (item.principle && state.detail?.manual?.criteria) {
    const items = state.detail.manual.criteria.filter((criterion) => String(criterion.principle) === String(item.principle));
    const reviewed = items.filter((criterion) => criterion.status && criterion.status !== 'not-reviewed').length;
    const summary = document.querySelector(`[data-manual-principle="${CSS.escape(String(item.principle))}"]`);
    if (summary) summary.textContent = `${reviewed} of ${items.length} recorded`;
  }
}

function manualItem(item) {
  const auto = autoStatusLabel(item);
  const manual = manualStatusLabel(item);
  const first = item.findings?.[0];
  const conflict = ['pass', 'na'].includes(item.status) && item.autoStatus === 'fail';
  return `<div class="manual-item" data-manual-item="${esc(item.id)}">
    <div>
      <span class="sc">${esc(item.id)}</span>
      <h3>${esc(item.name)} <span class="chip soft" style="font-size:9.5px">${item.version === '508' ? 'Section 508 requirement' : `${esc(item.level)} · WCAG ${esc(item.version)}`}</span></h3>
      <p class="criterion-summary">${esc(item.summary)}</p>
      <div class="criterion-foot">
        <span class="badge ${manual.cls}" data-manual-badge="${esc(item.id)}" style="font-size:9px">${esc(manual.label)}</span>
        <span class="badge ${auto.cls}" style="font-size:9px">${esc(auto.label)}</span>
        ${item.findingCount ? `<button type="button" class="link-button" data-action="view-finding" data-id="${esc(first.id)}">${plural(item.findingCount, 'related finding')} · view evidence</button>` : '<span class="auto-status">No automated findings mapped</span>'}
      </div>
    </div>
    <div class="review-controls">
      <label class="sr-only" for="manual-status-${esc(item.id)}">Review status for ${esc(item.id)} ${esc(item.name)}</label>
      <select class="select" id="manual-status-${esc(item.id)}" data-manual-status data-criterion="${esc(item.id)}">
        <option value="not-reviewed" ${item.status === 'not-reviewed' ? 'selected' : ''}>Not reviewed</option>
        <option value="pass" ${item.status === 'pass' ? 'selected' : ''}>Pass</option>
        <option value="fail" ${item.status === 'fail' ? 'selected' : ''}>Fail</option>
        <option value="na" ${item.status === 'na' ? 'selected' : ''}>Not applicable</option>
      </select>
      <label class="sr-only" for="manual-note-${esc(item.id)}">Review note for ${esc(item.id)}</label>
      <textarea class="input" id="manual-note-${esc(item.id)}" rows="1" data-manual-note data-criterion="${esc(item.id)}" placeholder="Evidence or note…">${esc(item.note || '')}</textarea>
      <p class="manual-conflict" data-manual-conflict="${esc(item.id)}" role="status" ${conflict ? '' : 'hidden'}>Manual status conflicts with an automated failure. Both statuses will appear in the report.</p>
    </div>
  </div>`;
}

function renderAgentTab(detail) {
  const audit = detail.audit;
  const config = detail.agent || { mode: 'local' };
  const selected = state.selected.size;
  const proposals = detail.proposals || [];
  return `<section aria-labelledby="agent-heading">
    <h2 class="sr-only" id="agent-heading">Agent workspace</h2>
    <div class="agent-proposals">
      <div class="agent-proposals-head">
        <div>
          <h2>Fix proposals</h2>
          <p>Reviewable source edits with a backup and a verification scan. Nothing changes until you approve a proposal.</p>
        </div>
        <div class="agent-proposal-actions">
          <span class="chip soft">${plural(proposals.length, 'proposal')}</span>
          <button class="btn accent" type="button" data-action="draft-plan" ${!detail.findings.length || state.busy || !auditFixesReady() ? 'disabled' : ''} title="${auditFixesReady() ? 'Draft a fix plan' : 'Wait for the audit scan to finish'}">${selected ? 'Draft plan for selection' : 'Draft plan for top issues'} ${icon('spark')}</button>
        </div>
      </div>
      ${proposals.length ? `<div class="proposal-list">${proposals.map((proposal) => proposalCard(proposal, detail)).join('')}</div>` : `<div class="empty-mini">No fix plan yet. Select findings, or draft one for the top issues. Nothing is edited until you approve a proposal.</div>`}
    </div>
  </section>`;
}

function proposalReviewClient(proposal) {
  const patches = Array.isArray(proposal?.patches) ? proposal.patches : [];
  const targets = Array.isArray(proposal?.targets) ? proposal.targets : [];
  const reasons = [];
  const low = patches.filter((patch) => String(patch.confidence || '').toLowerCase() !== 'high');
  if (low.length) reasons.push(`${low.length} patch${low.length === 1 ? ' is' : 'es are'} medium or low confidence.`);
  const patched = new Set();
  for (const patch of patches) {
    if (patch.findingId) patched.add(patch.findingId);
    for (const findingId of patch.coversFindingIds || []) patched.add(findingId);
  }
  const uncovered = targets.filter((target) => target.findingId && !patched.has(target.findingId));
  if (uncovered.length) reasons.push(`${uncovered.length} targeted finding${uncovered.length === 1 ? ' has' : 's have'} no source patch.`);
  return { required: reasons.length > 0, reasons };
}

function proposalCard(proposal, detail = null) {
  const status = proposal.status || 'draft';
  const verification = proposal.verification;
  const audit = detail?.audit || state.detail?.audit || null;
  const hasSource = Boolean(audit?.source_root);
  const review = proposalReviewClient(proposal);
  const canApply = status === 'draft' && proposal.patches?.length;
  const canReject = status === 'draft';
  const canAssign = status === 'draft' && !proposal.patches?.length && hasSource;
  const canAccept = status === 'draft' && !proposal.patches?.length;
  const reauditId = proposal.audit_id || audit?.id || state.detail?.audit?.id || '';
  const canReaudit = ['applied', 'verified', 'needs-review'].includes(status) && Boolean(reauditId);
  const targetGroups = [];
  const seenTargets = new Set();
  for (const target of proposal.targets || []) {
    const key = `${target.ruleId}|${target.pageUrl}`;
    if (seenTargets.has(key)) {
      targetGroups.find((t) => t.key === key).count += 1;
      continue;
    }
    seenTargets.add(key);
    targetGroups.push({ ...target, key, count: 1 });
  }
  const targets = targetGroups.slice(0, 5);
  return `<article class="proposal" data-proposal="${esc(proposal.id)}">
    <div class="proposal-head">
      <div>
        <h3>${esc(STATUS_LABEL[status] || status)} fix plan</h3>
        <p>${esc(proposal.summary || '')}</p>
      </div>
      <div class="row" style="gap:6px">
        ${statusBadge(status)}
        <span class="chip soft">${esc(proposal.mode === 'llm' ? (proposal.model || 'model') : 'local engine')}</span>
      </div>
    </div>
    <div class="proposal-body">
      ${targets.length ? `<div class="proposal-targets">${targets.map((t) => `<span class="chip soft" title="${esc(t.pageUrl || '')}">${esc(truncate(t.title, 60))}${t.count > 1 ? ` ×${t.count}` : ''}</span>`).join('')}${targetGroups.length > 5 ? `<span class="chip soft">+${targetGroups.length - 5}</span>` : ''}</div>` : ''}
      ${review.required ? `<div class="warning-box">${icon('alert')}<div><strong>Review required before applying.</strong> ${review.reasons.map((reason) => esc(reason)).join(' ')}</div></div>` : ''}
      ${status === 'draft' && !proposal.patches?.length && !hasSource ? `<div class="warning-box">${icon('alert')}<div><strong>No source is linked, so this plan is guidance only.</strong> ${audit?.sourceType === 'url' ? 'This URL audit has no uploaded source file to patch.' : 'This audit has no uploaded source file to patch.'} ${REMOTE_BROWSER
        ? '<a href="#/new">Start a new audit with pasted HTML, an HTML file, or an uploaded folder</a> to let DAXA propose exact source patches.'
        : `<button class="link-button" type="button" data-action="edit-project" data-id="${esc(audit?.id || '')}">Link a source folder</button> to let DAXA propose exact source patches.`}</div></div>` : ''}
      ${(proposal.warnings || []).length ? `<div class="warning-box">${icon('alert')}<div>${proposal.warnings.map((w) => esc(w)).join('<br>')}</div></div>` : ''}
      ${(proposal.patches || []).map((patch) => `<details class="patch">
        <summary>
          <span data-icon="code"></span>
          <span class="file">${esc(patch.file)}</span>
          <span class="muted">${esc(truncate(patch.explanation, 100))}</span>
          <span class="conf">${esc(patch.confidence || 'medium')} confidence · before/after</span>
        </summary>
        <div class="patch-body">
          <div class="diff">
            <div class="before"><h4>Before</h4><pre>${esc(patch.before || patch.search)}</pre></div>
            <div class="after"><h4>After</h4><pre>${esc(patch.after || patch.replace)}</pre></div>
          </div>
          ${patch.warning ? `<div class="warning-box">${icon('alert')}<span>${esc(patch.warning)}</span></div>` : ''}
        </div>
      </details>`).join('')}
      ${(proposal.snippets || []).length ? `<div class="snippets">${proposal.snippets.slice(0, 8).map((snippet) => `<div class="snippet">
        <h4>${esc(snippet.title || 'Guidance')}</h4>
        <p>${esc(snippet.summary || '')}</p>
        ${snippet.code ? `<pre>${esc(snippet.code)}</pre>` : ''}
        ${snippet.warning ? `<p class="tiny muted" style="margin:7px 0 0">${esc(snippet.warning)}</p>` : ''}
      </div>`).join('')}</div>` : ''}
      ${verification ? renderVerification(verification, proposal) : ''}
      ${proposal.apply?.changeSet ? `<div class="change-set-note">
        <strong>Local before/after copy</strong>
        <code>${esc(proposal.apply.changeSet.folder)}</code>
        <span class="muted">${plural(proposal.apply.changeSet.filesChanged?.length || 0, 'changed file')} · reviewed/ = before · updated/ = after · manifest.json</span>
        ${proposal.apply.changeSet.outputPath ? `<span class="muted">Repository output: <code>${esc(proposal.apply.changeSet.outputPath)}</code></span>` : ''}
      </div>` : ''}
      ${proposal.apply?.snapshotError ? `<div class="warning-box">${icon('alert')}<div><strong>Review folder was not created.</strong> ${esc(proposal.apply.snapshotError)}</div></div>` : ''}
    </div>
    <div class="proposal-actions">
      ${canApply ? `<button class="btn accent" type="button" data-action="apply-proposal" data-id="${esc(proposal.id)}" data-review="${review.required ? '1' : '0'}">${review.required ? 'Review &amp; apply' : 'Apply &amp; re-scan'} ${icon('play')}</button>` : ''}
      ${canAssign ? `<button class="btn accent" type="button" data-action="assign-proposal" data-id="${esc(proposal.id)}">Assign to DAXA ${icon('robot')}</button>` : ''}
      ${canAccept ? `<button class="btn" type="button" data-action="accept-proposal" data-id="${esc(proposal.id)}">Accept guidance</button>` : ''}
      ${canReject ? `<button class="btn danger" type="button" data-action="reject-proposal" data-id="${esc(proposal.id)}">Reject</button>` : ''}
      ${status === 'verifying' && proposal.verification_audit_id ? `<a class="btn" href="#/audit/${esc(proposal.verification_audit_id)}">Watch verification scan</a>` : ''}
      ${status === 'applied' && !proposal.verification_audit_id ? `<a class="btn" href="#/new">New audit after deploying</a>` : ''}
      ${status === 'verified' && proposal.verification_audit_id ? `<a class="btn" href="#/audit/${esc(proposal.verification_audit_id)}">Open verification audit</a>` : ''}
      ${status === 'needs-review' && proposal.verification_audit_id ? `<a class="btn" href="#/audit/${esc(proposal.verification_audit_id)}">Review verification audit</a>` : ''}
      ${canReaudit ? `<button class="btn ${status === 'needs-review' ? 'accent' : ''}" type="button" data-action="reaudit-project" data-id="${esc(reauditId)}" ${state.busy ? 'disabled' : ''}>${status === 'needs-review' ? 'Full re-audit for manual review' : 'Run full re-audit'}</button>` : ''}
    </div>
  </article>`;
}

function renderVerification(verification, proposal) {
  if (proposal.status === 'verifying') {
    return `<div class="verification verifying"><strong>Re-scanning now.</strong> ${esc(verification.message || 'The target is being rendered again and checked against the same rules.')}</div>`;
  }
  if (proposal.status === 'verified') {
    return `<div class="verification verified"><strong>Verified against the patched, rendered target.</strong> ${esc(verification.message || 'The targeted issues are gone and no new critical or serious rule appeared.')} This is a fix check, not a compliance claim.
      ${verification.resolved?.length ? `<br>${plural(verification.resolved.length, 'target')} cleared.` : ''}
    </div>`;
  }
  if (proposal.status === 'needs-review') {
    return `<div class="verification needs-review"><strong>Patch applied; not proven.</strong> ${esc(verification.message || 'Some targeted issues remain, or a new critical/serious rule appeared.')}
      ${verification.remaining?.length ? `<br>Remaining: ${verification.remaining.map((r) => esc(truncate(r.title || r.ruleId, 60))).join('; ')}` : ''}
      ${verification.newCritical?.length ? `<br>New critical/serious: ${verification.newCritical.map((r) => esc(truncate(r.title || r.ruleId, 60))).join('; ')}` : ''}
      ${verification.missingPageViews?.length ? `<br>Missing page views: ${verification.missingPageViews.map((view) => esc(`${view.route}${view.viewport ? ` (${view.viewport})` : ''}`)).join('; ')}` : ''}
    </div>`;
  }
  return `<div class="verification applied">${esc(verification.message || 'Source patched. Deploy the change and run a new audit to verify the rendered site.')}</div>`;
}

function renderPagesTab(detail) {
  const counts = new Map();
  for (const finding of detail.findings) counts.set(finding.page_id, (counts.get(finding.page_id) || 0) + 1);
  return `<section aria-labelledby="pages-heading">
    <h2 class="sr-only" id="pages-heading">Page evidence</h2>
    ${detail.pages.length ? `<div class="pages-grid">${detail.pages.map((page) => {
      const screenshot = page.screenshot ? `/evidence/${page.screenshot}` : null;
      const count = counts.get(page.id) || 0;
      return `<article class="page-card">
        ${screenshot ? `<a class="thumb" href="/evidence/${esc(page.screenshot)}" target="_blank" rel="noopener" aria-label="Open full annotated evidence for ${esc(page.route || page.url)}"><img src="/evidence/${esc(page.screenshot)}" alt="Annotated page evidence for ${esc(page.route || page.url)}" loading="lazy"></a>` : `<div class="thumb" style="display:grid;place-items:center;color:var(--muted)">No screenshot</div>`}
        <div class="body">
          <h3>${esc(page.title || page.route || page.url)}</h3>
          <div class="route">${esc(page.route || page.url)}</div>
          <div class="meta"><span class="chip soft">${esc(pageViewLabel(page))}</span><span>${esc(page.width || '?')} × ${esc(page.height || '?')}</span><span>·</span><span>${plural(count, 'finding')}</span></div>
        </div>
      </article>`;
    }).join('')}</div>` : '<div class="empty-mini">No page evidence was stored.</div>'}
  </section>`;
}

function renderDrawer() {
  const detail = state.detail;
  if (!detail || !state.drawer) return;
  const finding = detail.findings.find((f) => f.id === state.drawer);
  if (!finding) { state.drawer = null; return; }
  const page = finding.page;
  const recipe = finding.recipe || {};
  const evidence = finding.evidence || [];
  const overlayRoot = document.getElementById('overlay-root');
  if (!overlayRoot) return;
  const crops = evidence.filter((node) => node.cropUrl);
  const nodes = finding.nodes || [];
  overlayRoot.innerHTML = `<div class="drawer-backdrop" data-action="drawer-backdrop">
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <div class="drawer-head">
        <div>
          <div class="row" style="gap:6px">${severityBadge(finding.severity)}${layerChip(finding.layer)}${findingFixBadge(finding.fixStatus)}</div>
          <h2 id="drawer-title">${esc(finding.title)}</h2>
          <div class="finding-meta" style="margin-top:7px"><span class="rule">${esc(finding.rule_id)}</span><span>·</span><span>${esc(page?.route || page?.url || 'page')}</span><span>·</span><span>${esc(page?.viewport || 'desktop')}</span></div>
        </div>
        <button class="icon-button close" type="button" data-action="drawer-close" aria-label="Close finding details">${icon('close')}</button>
      </div>
      <div class="drawer-section">
        <div class="row" style="gap:5px;flex-wrap:wrap">${(finding.wcag || []).map((sc) => `<span class="chip wcag">WCAG ${esc(sc)}</span>`).join('') || '<span class="chip soft">Best practice / heuristic</span>'}<span class="chip layer">${esc(finding.recipe?.category || 'Accessibility')}</span></div>
        <p style="margin-top:12px">${esc(finding.description || '')}</p>
      </div>
      <div class="drawer-section">
        <h3>Who this affects</h3>
        <div class="impact-box"><strong>${esc(recipe.affected || 'People using assistive technology, keyboard navigation or magnification.')}</strong></div>
      </div>
      <div class="drawer-section">
        <h3>What to do</h3>
        <p>${esc(recipe.summary || '')}</p>
        ${Array.isArray(recipe.steps) ? `<ol class="steps">${recipe.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>` : ''}
      </div>
      ${recipe.code ? `<div class="drawer-section"><h3>${esc(recipe.codeLabel || 'Example')}</h3><pre class="code-block">${esc(recipe.code)}</pre></div>` : ''}
      ${recipe.warning ? `<div class="drawer-section"><div class="warning-box">${icon('alert')}<span><strong>Check:</strong> ${esc(recipe.warning)}</span></div></div>` : ''}
      <div class="drawer-section">
        <h3>Evidence</h3>
        ${crops.length ? `<div class="evidence-strip">${crops.slice(0, 8).map((node) => `<figure><img src="${esc(node.cropUrl)}" alt="Affected element evidence" loading="lazy"><figcaption>Pin ${esc(node.marker ?? '')} · ${esc(truncate(node.selector, 90))}</figcaption></figure>`).join('')}</div>` : '<p class="muted small">No element crop was captured. Use the page evidence and selector below.</p>'}
        ${page?.screenshot ? `<a class="page-evidence" href="/evidence/${esc(page.screenshot)}" target="_blank" rel="noopener" style="margin-top:10px"><img src="/evidence/${esc(page.screenshot)}" alt="Annotated page evidence" loading="lazy"></a>` : ''}
      </div>
      <div class="drawer-section">
        <h3>Affected elements (${nodes.length})</h3>
        ${nodes.slice(0, 12).map((node) => `<div class="instance">
          <div class="selector">${esc(node.selector || 'selector unavailable')}</div>
          ${node.failure_summary ? `<p class="failure">${esc(node.failure_summary)}</p>` : ''}
          <details><summary>Show HTML</summary><pre class="code-block">${esc(node.html || '')}</pre></details>
        </div>`).join('')}
      </div>
      <div class="drawer-actions">
        <button class="btn accent" type="button" data-action="agent-one" data-id="${esc(finding.id)}" ${auditFixesReady() ? '' : 'disabled'} title="${auditFixesReady() ? 'Draft a fix with the agent' : 'Wait for the audit scan to finish'}">Draft fix with agent ${icon('spark')}</button>
        ${finding.helpUrl ? `<a class="btn" href="${esc(finding.helpUrl)}" target="_blank" rel="noopener">Rule reference ${icon('external')}</a>` : ''}
        <button class="btn ghost" type="button" data-action="drawer-close">Close</button>
      </div>
    </aside>
  </div>`;
  hydrateIcons(overlayRoot);
  document.body.classList.add('drawer-open');
  setTimeout(() => overlayRoot.querySelector('[data-action="drawer-close"]')?.focus(), 40);
}

function openFinding(id) {
  if (!state.detail) return;
  state.drawer = id;
  state.drawerTrigger = document.activeElement;
  renderDrawer();
}

function closeDrawer() {
  document.getElementById('overlay-root').innerHTML = '';
  document.body.classList.remove('drawer-open');
  state.drawer = null;
  if (state.drawerTrigger && document.contains(state.drawerTrigger)) state.drawerTrigger.focus();
  state.drawerTrigger = null;
}

function applyFindingFilters() {
  const rows = document.querySelectorAll('.finding-row');
  if (!rows.length) return;
  const q = state.filter.q.trim().toLowerCase();
  let visible = 0;
  rows.forEach((row) => {
    const search = row.dataset.search || '';
    const match = (state.filter.severity === 'all' || row.dataset.severity === state.filter.severity)
      && (state.filter.layer === 'all' || row.dataset.layer === state.filter.layer)
      && (state.filter.device === 'all' || row.dataset.device === state.filter.device)
      && (!q || search.includes(q));
    row.classList.toggle('hidden', !match);
    if (match) visible += 1;
  });
  document.querySelectorAll('[data-visible-count]').forEach((el) => { el.textContent = String(visible); });
  const empty = document.getElementById('finding-filter-empty');
  if (empty) empty.hidden = visible > 0;
  updateSelectionControls();
}

function updateSelectionControls() {
  const rows = [...document.querySelectorAll('.finding-row:not(.hidden)')];
  const visibleSelected = rows.filter((row) => row.querySelector('[data-finding-check]')?.checked).length;
  const allVisibleSelected = rows.length > 0 && visibleSelected === rows.length;
  const toggle = document.getElementById('findings-select-toggle');
  if (toggle) {
    toggle.textContent = allVisibleSelected ? 'Unselect all' : 'Select all';
    toggle.disabled = rows.length === 0;
    toggle.setAttribute('aria-pressed', String(allVisibleSelected));
  }
  const hint = document.getElementById('findings-select-hint');
  if (hint && rows.length) {
    hint.textContent = allVisibleSelected
      ? `All ${rows.length} visible finding${rows.length === 1 ? '' : 's'} selected. Click Unselect all to clear.`
      : `Selects the findings currently shown by the filters (${rows.length}).`;
  }
}

function updateBulkbar() {
  const count = state.selected.size;
  document.querySelectorAll('[data-selected-count]').forEach((el) => { el.textContent = String(count); });
  const bar = document.getElementById('bulkbar');
  if (bar) bar.hidden = count === 0;
  const label = document.getElementById('bulk-count');
  if (label) label.textContent = `${plural(count, 'finding')} selected`;
  document.querySelectorAll('[data-action="unselect-all-findings"]').forEach((button) => {
    button.disabled = count === 0;
  });
  updateSelectionControls();
}

function updateManualProgressDom() {
  if (!state.detail?.manual) return;
  const criteria = state.detail.manual.criteria;
  const reviewed = criteria.filter((item) => item.status && item.status !== 'not-reviewed').length;
  const percent = criteria.length ? Math.round((reviewed / criteria.length) * 100) : 0;
  state.detail.manual.progress.reviewed = reviewed;
  state.detail.manual.progress.percent = percent;
  const reviewedEl = document.getElementById('manual-reviewed');
  const percentEl = document.getElementById('manual-percent');
  const meter = document.getElementById('manual-meter');
  if (reviewedEl) reviewedEl.textContent = String(reviewed);
  if (percentEl) percentEl.textContent = `${percent}%`;
  if (meter) meter.style.width = `${percent}%`;
  const tab = document.querySelector('.tab[href$="/manual"] .count');
  if (tab) tab.textContent = `${reviewed}/${criteria.length}`;
}

function updateProgressDom(status) {
  const percent = Math.max(0, Math.min(100, Number(status.percent) || 0));
  const ring = document.getElementById('run-ring');
  if (ring) {
    const circumference = 2 * Math.PI * 40;
    ring.setAttribute('stroke-dashoffset', String(circumference * (1 - percent / 100)));
  }
  const percentEl = document.getElementById('run-percent');
  if (percentEl) percentEl.textContent = `${Math.round(percent)}%`;
  const stepEl = document.getElementById('run-step');
  if (stepEl) stepEl.textContent = status.step || 'Scanning';
  const messageEl = document.getElementById('run-message');
  if (messageEl) messageEl.textContent = status.message || '';
  const bar = document.getElementById('run-bar');
  if (bar) bar.style.width = `${percent}%`;
  const barWrap = document.getElementById('run-bar-wrap');
  if (barWrap) barWrap.setAttribute('aria-valuenow', String(Math.round(percent)));
  const events = (status.events || []).slice().reverse();
  const log = document.getElementById('event-log');
  if (log && events.length) {
    log.innerHTML = events.map((event) => `<li><span class="time">${esc(fmtTime(event.time))}</span><span class="${event.level === 'error' ? 'error' : ''}">${esc(event.message)}</span></li>`).join('');
  }
}

/* ===== RECIPES / SETTINGS / ABOUT ===== */

function renderRecipesView() {
  if (state.recipes === null) {
    if (!state.recipesLoading) {
      state.recipesLoading = true;
      loadRecipes().then(() => { state.recipesLoading = false; render(); });
    }
    return `<div class="page"><div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading the solution library…</p></div></div>`;
  }
  const categories = [...new Set(state.recipes.map((r) => r.category).filter(Boolean))].sort();
  const filter = state.recipeFilter || { q: '', category: 'all' };
  return `<div class="page">
    <header class="page-header">
      <h1>Every problem has a next move.</h1>
      <p>Plain-language impact, implementation steps and copy-ready patterns for the rules this tool can detect. These are starting points, not a substitute for testing the fix in context.</p>
    </header>
    <div class="filter-row">
      <div class="search" style="position:relative;flex:1;min-width:240px">
        <span data-icon="search" style="position:absolute;left:12px;top:13px;color:var(--muted)"></span>
        <label class="sr-only" for="recipe-search">Search solutions</label>
        <input class="input" id="recipe-search" type="search" placeholder="Search solutions, rules or categories" value="${esc(filter.q)}" style="padding-left:36px">
      </div>
      <label class="sr-only" for="recipe-category">Category</label>
      <select class="select" id="recipe-category" style="width:auto;min-width:190px">
        <option value="all">All categories</option>
        ${categories.map((category) => `<option value="${esc(category)}" ${filter.category === category ? 'selected' : ''}>${esc(category)}</option>`).join('')}
      </select>
      <span class="chip soft" style="align-self:center">${state.recipes.length} recipes</span>
    </div>
    ${state.recipesError ? `<div class="empty-state"><p>${esc(state.recipesError)}</p></div>` : `<div class="recipe-grid" id="recipe-grid">
      ${state.recipes.map((recipe) => `<article class="recipe-card" data-category="${esc(recipe.category || '')}" data-search="${esc(`${recipe.title} ${recipe.category} ${recipe.summary} ${recipe.ruleId}`.toLowerCase())}">
        <div class="recipe-meta"><span class="chip soft">${esc(recipe.category || 'Accessibility')}</span><span class="chip layer">${esc(recipe.effort || 'Moderate')} fix</span></div>
        <h2>${esc(recipe.title)}</h2>
        <p>${esc(recipe.summary)}</p>
        <p class="tiny muted"><strong style="color:var(--ink-2)">Who it affects:</strong> ${esc(recipe.affected || '')}</p>
        <details>
          <summary>Steps and example code</summary>
          ${Array.isArray(recipe.steps) ? `<ol class="steps">${recipe.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>` : ''}
          ${recipe.code ? `<pre class="code-block">${esc(recipe.code)}</pre>` : ''}
          ${recipe.warning ? `<div class="warning-box" style="margin-top:9px">${icon('alert')}<span>${esc(recipe.warning)}</span></div>` : ''}
          <p class="tiny muted" style="margin-top:9px">Rule: <span class="mono">${esc(recipe.ruleId)}</span>${recipe.learnMore ? ` · <a href="${esc(recipe.learnMore)}" target="_blank" rel="noopener">Reference</a>` : ''}</p>
        </details>
      </article>`).join('')}
      <div id="recipe-empty" class="empty-mini" hidden>No recipes match that search.</div>
    </div>`}
  </div>`;
}

/* ---------- ADA Standards reference service ---------- */

function adaChapterTitle(chapter) {
  return String(chapter?.title || '').replace(/^Chapter\s+\d+:\s*/i, '');
}

function adaTitleParts(section) {
  const title = String(section?.title || '');
  const number = String(section?.number || '');
  if (!number) return { number: '', title };
  const stripped = title.startsWith(number) ? title.slice(number.length).trim() : title;
  return { number, title: stripped || title };
}

function adaTextHtml(text) {
  const value = String(text || '').trim();
  if (!value) return '<p class="muted">This is a section heading. Choose a subsection below to read the requirement.</p>';
  return value.split(/\n{2,}/).map((paragraph) =>
    `<p>${esc(paragraph).replace(/\n/g, '<br>')}</p>`).join('');
}

function renderAdaSource(status) {
  const source = status.source || {};
  const retrieved = source.retrievedAt ? fmtDate(source.retrievedAt) : 'bundled snapshot';
  return `<section class="ada-source" aria-label="Reference source">
    <div class="ada-source-mark" aria-hidden="true">${icon('scale')}</div>
    <div class="ada-source-copy">
      <div class="row" style="gap:7px;flex-wrap:wrap">
        <strong>${esc(source.publisher || 'U.S. Access Board')}</strong>
        <span class="chip soft">Official source</span>
        <span class="chip ${status.loadedFrom === 'cache' ? 'layer' : 'soft'}">${status.loadedFrom === 'cache' ? 'Local snapshot' : 'Bundled snapshot'}</span>
      </div>
      <p>${esc(source.citation || `${source.publisher || 'U.S. Access Board'}. ${source.title || 'ADA Accessibility Standards'}.`)}</p>
      <p class="tiny muted">Retrieved ${esc(retrieved)} · ${status.stats.sectionCount.toLocaleString()} sections across ${status.stats.chapterCount} chapters · The official page remains the controlling source.</p>
    </div>
    <a class="btn small" href="${esc(source.url || 'https://www.access-board.gov/ada/')}" target="_blank" rel="noopener">Open source ${icon('external')}</a>
  </section>
  <div class="ada-scope-note">
    ${icon('alert')}
    <span><strong>Scope:</strong> These ADA Standards govern the built environment. For web content, use the WCAG findings and manual review in an audit. Do not treat a built-environment citation as a web-conformance claim.</span>
  </div>`;
}

function renderAdaChapterCard(chapter) {
  return `<button class="ada-chapter" type="button" data-action="ada-chapter" data-id="${esc(chapter.id)}">
    <span class="ada-chapter-number">${chapter.number ? `Ch ${esc(chapter.number)}` : 'Intro'}</span>
    <strong>${esc(adaChapterTitle(chapter) || chapter.title)}</strong>
    <span class="tiny muted">${chapter.sectionCount} sections</span>
  </button>`;
}

function renderAdaResult(result, activeId) {
  const parts = adaTitleParts(result);
  return `<button class="ada-result ${activeId === result.id ? 'active' : ''}" type="button" data-action="ada-section" data-id="${esc(result.id)}">
    <span class="ada-result-num">${esc(parts.number || '§')}</span>
    <span class="ada-result-copy">
      <strong>${esc(parts.title)}</strong>
      <small>${esc(result.chapterTitle || '')}${result.number ? ` · ${esc(result.number)}` : ''}</small>
      ${result.snippet ? `<span class="ada-snippet">${esc(result.snippet)}</span>` : ''}
    </span>
  </button>`;
}

function renderAdaDetail() {
  const route = state.route;
  const ada = state.ada;
  if (!route.sectionId) {
    return `<div class="ada-detail-empty">
      <span class="ada-detail-mark" aria-hidden="true">${icon('scale')}</span>
      <h2>Read the official text</h2>
      <p>Search by topic or section number, or open a chapter. Results link to the exact section and preserve the Access Board’s wording.</p>
      <dl class="ada-facts">
        <div><dt>Source</dt><dd>U.S. Access Board</dd></div>
        <div><dt>Indexed</dt><dd>${ada.status?.stats?.sectionCount?.toLocaleString() || '—'} sections</dd></div>
        <div><dt>Coverage</dt><dd>Chapters 1–10 plus the ADA introduction and DOJ/DOT material</dd></div>
      </dl>
      <p class="tiny muted">Every result includes a citation and a link back to the official page. This service is a local index, not a replacement for the published standard.</p>
    </div>`;
  }
  if (ada.sectionLoading && (!ada.section || ada.section.id !== route.sectionId)) {
    return `<div class="ada-detail-empty"><div class="boot-mark" aria-hidden="true"></div><p>Loading section…</p></div>`;
  }
  if (ada.sectionError && ada.sectionErrorId === route.sectionId) {
    return `<div class="ada-detail-empty"><h2>Could not load that section</h2><p>${esc(ada.sectionError)}</p><button class="btn" type="button" data-action="ada-section" data-id="${esc(route.sectionId)}">Try again</button></div>`;
  }
  const section = ada.section;
  if (!section || section.id !== route.sectionId) {
    return `<div class="ada-detail-empty"><div class="boot-mark" aria-hidden="true"></div><p>Loading section…</p></div>`;
  }
  const parts = adaTitleParts(section);
  return `<article class="ada-article" id="ada-section" tabindex="-1" aria-labelledby="ada-section-title">
    <div class="row" style="gap:7px;flex-wrap:wrap">
      ${parts.number ? `<span class="chip wcag">§ ${esc(parts.number)}</span>` : '<span class="chip soft">ADA reference</span>'}
      <span class="chip soft">${esc(section.chapterTitle || '')}</span>
    </div>
    <h2 id="ada-section-title">${esc(parts.title)}</h2>
    <p class="ada-citation">${esc(section.citation)}</p>
    ${section.ancestry?.length ? `<nav class="ada-ancestry" aria-label="Section ancestry">${section.ancestry.map((item) => `<span>${esc(item.title)}</span>`).join('<span aria-hidden="true">/</span>')}</nav>` : ''}
    <div class="ada-text">${adaTextHtml(section.text)}</div>
    ${section.children?.length ? `<section class="ada-children" aria-labelledby="ada-children-title">
      <h3 id="ada-children-title">Subsections</h3>
      <div class="ada-result-list">${section.children.map((child) => renderAdaResult(child, section.id)).join('')}</div>
    </section>` : ''}
    <div class="ada-article-actions">
      <button class="btn small" type="button" data-action="ada-copy">Copy citation ${icon('book')}</button>
      <a class="btn small" href="${esc(section.url)}" target="_blank" rel="noopener">Open official section ${icon('external')}</a>
    </div>
  </article>`;
}

function renderAdaView() {
  const ada = state.ada;
  if (!ada.status) {
    if (!ada.loading && !ada.error) loadAdaStatus();
    return `<div class="page">
      <div class="page-head"><div class="audit-title-row"><div><h1 class="audit-title">ADA Standards</h1></div></div></div>
      ${ada.error ? `<div class="empty-state"><div class="empty-mark">${icon('alert')}</div><h2>The ADA Standards service is unavailable</h2><p>${esc(ada.error)}</p><button class="btn" type="button" data-action="ada-retry">Try again</button></div>` : `<div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading the official standards index…</p></div>`}
    </div>`;
  }
  const errorForCurrent = ada.sectionError && ada.sectionErrorId === state.route.sectionId;
  if (state.route.sectionId && (!ada.section || ada.section.id !== state.route.sectionId) && !ada.sectionLoading && !errorForCurrent) {
    loadAdaSection(state.route.sectionId);
  }
  const status = ada.status;
  const chapters = status.chapters || [];
  const chapterOptions = chapters.map((chapter) => `<option value="${esc(chapter.id)}" ${ada.chapter === chapter.id ? 'selected' : ''}>${esc(chapter.number ? `Ch ${chapter.number} · ${adaChapterTitle(chapter)}` : chapter.title)}</option>`).join('');
  const showResults = ada.mode != null;
  const results = ada.results || [];
  const countLabel = ada.searching ? 'Searching…'
    : ada.mode === 'search' ? `${results.length} result${results.length === 1 ? '' : 's'}`
      : ada.mode === 'chapter' ? `${results.length} sections` : `${chapters.length} chapters`;
  return `<div class="page ada-page">
    ${pageHeader({
      title: 'ADA Standards',
      description: `A searchable local index of the official ADA Accessibility Standards. ${status.stats.sectionCount.toLocaleString()} sections, ${status.stats.chapterCount} chapters, and links back to the controlling federal source.`,
      actions: `<button class="btn ${ada.refreshing ? '' : 'accent'}" type="button" data-action="ada-refresh" ${ada.refreshing ? 'disabled' : ''}>${ada.refreshing ? 'Refreshing…' : 'Refresh from source'} ${icon('download')}</button>
        <a class="btn" href="${esc(status.source.url)}" target="_blank" rel="noopener">Open official source ${icon('external')}</a>`,
    })}
    ${renderAdaSource(status)}
    <div class="ada-grid">
      <section class="ada-browse" aria-labelledby="ada-browse-title">
        <div class="ada-toolbar">
          <div>
            <h2 id="ada-browse-title">Search the standards</h2>
            <p class="small muted">Try “ramp slope”, “reach range”, “signage”, or a section number.</p>
          </div>
          <span class="chip soft">${countLabel}</span>
        </div>
        <form class="ada-search" data-form="ada-search" role="search">
          <div class="search ada-search-input">
            <span data-icon="search" aria-hidden="true"></span>
            <label class="sr-only" for="ada-search">Search ADA Standards</label>
            <input class="input" id="ada-search" type="search" value="${esc(ada.query)}" placeholder="Search standards" autocomplete="off">
          </div>
          <label class="sr-only" for="ada-chapter">Limit to chapter</label>
          <select class="select" id="ada-chapter">
            <option value="all">All chapters</option>
            ${chapterOptions}
          </select>
          <button class="btn accent" type="submit">${ada.searching ? 'Searching…' : 'Search'} ${icon('search')}</button>
        </form>
        ${ada.mode ? `<button class="btn ghost small" type="button" data-action="ada-chapters">Back to chapters</button>` : ''}
        <div class="ada-results-region" aria-live="polite" aria-busy="${ada.searching}">
          ${ada.searching ? `<div class="ada-loading"><div class="boot-mark" aria-hidden="true"></div><p>Searching the indexed standards…</p></div>`
            : showResults && results.length ? `<div class="ada-result-list">${results.map((result) => renderAdaResult(result, state.route.sectionId)).join('')}</div>`
              : showResults ? `<div class="empty-mini">No sections match that search. Try a broader phrase or a different chapter.</div>`
                : `<div class="ada-chapter-grid">${chapters.map(renderAdaChapterCard).join('')}</div>`}
        </div>
      </section>
      <aside class="ada-detail" aria-label="ADA section detail">
        ${renderAdaDetail()}
      </aside>
    </div>
    <p class="ada-provenance">Authority: U.S. Access Board, <a href="${esc(status.source.url)}" target="_blank" rel="noopener">${esc(status.source.url)}</a>. Snapshot hash <span class="mono">${esc(String(status.source.contentHash || '').slice(0, 12))}</span>. Use the official page for the current controlling text.</p>
  </div>`;
}

async function loadAdaStatus() {
  if (state.ada.loading) return;
  state.ada.loading = true;
  state.ada.error = null;
  try {
    state.ada.status = await api('/api/ada');
  } catch (error) {
    state.ada.error = error.message;
  } finally {
    state.ada.loading = false;
    if (state.route.name === 'ada') render();
  }
}

function clearAdaSectionRoute() {
  if (state.route.name === 'ada' && state.route.sectionId) {
    state.route = { name: 'ada', sectionId: null };
    if (location.hash !== '#/ada') history.replaceState(null, '', '#/ada');
  }
}

async function loadAdaSection(id) {
  if (!id || state.ada.sectionLoading) return;
  state.ada.sectionLoading = true;
  state.ada.sectionError = null;
  state.ada.sectionErrorId = null;
  render();
  try {
    const data = await api(`/api/ada/sections/${encodeURIComponent(id)}`);
    if (state.route.name !== 'ada' || state.route.sectionId !== id) return;
    state.ada.section = data.section;
    state.focusAfterRender = 'ada-section';
  } catch (error) {
    state.ada.sectionError = error.message;
    state.ada.sectionErrorId = id;
    toast(error.message, 'error', 6000);
  } finally {
    state.ada.sectionLoading = false;
    if (state.route.name === 'ada' && state.route.sectionId === id) render();
  }
}

async function runAdaSearch(form) {
  const query = String(form.querySelector('#ada-search')?.value || '').trim();
  const chapter = String(form.querySelector('#ada-chapter')?.value || 'all');
  state.ada.query = query;
  state.ada.chapter = chapter;
  state.ada.section = null;
  state.ada.sectionError = null;
  state.ada.sectionErrorId = null;
  state.ada.results = [];
  clearAdaSectionRoute();
  if (!query && chapter === 'all') {
    state.ada.mode = null;
    state.ada.searching = false;
    render();
    return;
  }
  state.ada.mode = query ? 'search' : 'chapter';
  state.ada.searching = true;
  render();
  try {
    if (query) {
      const data = await api(`/api/ada/search?q=${encodeURIComponent(query)}&chapter=${encodeURIComponent(chapter === 'all' ? '' : chapter)}&limit=30`);
      if (state.route.name !== 'ada') return;
      state.ada.results = data.results || [];
    } else {
      const data = await api(`/api/ada/chapters/${encodeURIComponent(chapter)}`);
      if (state.route.name !== 'ada') return;
      state.ada.results = data.sections || [];
    }
  } catch (error) {
    state.ada.error = error.message;
    toast(error.message, 'error', 6000);
  } finally {
    state.ada.searching = false;
    if (state.route.name === 'ada') {
      state.focusAfterRender = 'ada-search';
      render();
    }
  }
}

async function selectAdaChapter(id) {
  state.ada.chapter = id;
  state.ada.query = '';
  state.ada.mode = 'chapter';
  state.ada.results = [];
  state.ada.section = null;
  state.ada.sectionError = null;
  state.ada.sectionErrorId = null;
  state.ada.searching = true;
  clearAdaSectionRoute();
  render();
  try {
    const data = await api(`/api/ada/chapters/${encodeURIComponent(id)}`);
    if (state.route.name !== 'ada') return;
    state.ada.results = data.sections || [];
  } catch (error) {
    state.ada.error = error.message;
    toast(error.message, 'error', 6000);
  } finally {
    state.ada.searching = false;
    if (state.route.name === 'ada') render();
  }
}

async function refreshAdaStandards() {
  if (state.ada.refreshing) return;
  state.ada.refreshing = true;
  render();
  try {
    const status = await api('/api/ada/refresh', { method: 'POST' });
    state.ada.status = status;
    state.ada.error = null;
    toast(`ADA Standards refreshed: ${status.stats.sectionCount} sections across ${status.stats.chapterCount} chapters.`, 'success', 6500);
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.ada.refreshing = false;
    render();
  }
}

async function copyAdaCitation() {
  const section = state.ada.section;
  if (!section) return;
  const text = `${section.citation}\n${section.url}`;
  try {
    await navigator.clipboard.writeText(text);
    toast('ADA citation copied.', 'success');
  } catch {
    toast(`Citation: ${text}`, 'error', 9000);
  }
}

function renderAgentSection() {
  const config = state.settings || { mode: 'local' };
  const mode = config.provider === 'opencode' ? 'opencode' : config.mode === 'llm' ? 'llm' : 'local';
  return `<form class="settings-card agent-config-card" data-form="settings">
    <h2>Model access</h2>
    <div class="radio-row">
      <label class="radio-card compact"><input type="radio" name="agent-mode" value="local" ${mode === 'local' ? 'checked' : ''}><span><strong>Local engine</strong></span></label>
      <label class="radio-card compact"><input type="radio" name="agent-mode" value="llm" ${mode === 'llm' ? 'checked' : ''}><span><strong>API model</strong></span></label>
      <label class="radio-card compact"><input type="radio" name="agent-mode" value="opencode" ${mode === 'opencode' ? 'checked' : ''}><span><strong>OpenCode API</strong></span></label>
    </div>
    <div class="llm-fields" ${mode === 'local' ? 'hidden' : ''}>
      <p class="hint" id="agent-opencode-note" ${mode === 'opencode' ? '' : 'hidden'}>Uses the local OpenCode desktop service and its current default model. No API key is stored.${config.opencodeAvailable ? '' : ' OpenCode desktop was not detected; start it before using API mode.'}</p>
      <div id="agent-endpoint-fields" ${mode === 'opencode' ? 'hidden' : ''}>
        <div class="field">
          <label for="model-preset">Model provider</label>
          <select class="select" id="model-preset">
            <option value="">Custom / current</option>
            <option value="openrouter-free" data-base="https://openrouter.ai/api/v1" data-model="openrouter/free">OpenRouter · Free router (auto, $0)</option>
            <option value="groq" data-base="https://api.groq.com/openai/v1" data-model="llama-3.3-70b-versatile">Groq · Llama 3.3 70B</option>
            <option value="ollama" data-base="http://127.0.0.1:11434/v1" data-model="llama3.2">Ollama · local Llama</option>
            <option value="lmstudio" data-base="http://127.0.0.1:1234/v1" data-model="local-model">LM Studio · local</option>
            <option value="openai" data-base="https://api.openai.com/v1" data-model="gpt-4.1-mini">OpenAI · GPT-4.1 mini</option>
            <option value="openrouter-paid" data-base="https://openrouter.ai/api/v1" data-model="anthropic/claude-sonnet-4">OpenRouter · Claude Sonnet (paid)</option>
          </select>
          <p class="hint">OpenRouter · Free router uses <span class="mono">openrouter/free</span> and disables hidden reasoning so free models return usable content. Save an OpenRouter API key first.</p>
        </div>
        <div class="field"><label for="agent-base-url">Base URL</label><input class="input mono" id="agent-base-url" type="text" value="${esc(config.baseUrl || '')}" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false"></div>
        <div class="field"><label for="agent-model">Model</label><input class="input mono" id="agent-model" type="text" value="${esc(config.model || '')}" placeholder="model-id" autocomplete="off" spellcheck="false"></div>
        <div class="field"><label for="agent-api-key">API key ${config.hasApiKey ? '<span class="badge success">saved</span>' : ''}</label><input class="input mono" id="agent-api-key" type="password" value="" placeholder="${config.hasApiKey ? 'Leave blank to keep the saved key' : 'API key'}" autocomplete="new-password"></div>
        <label class="check"><input type="checkbox" id="agent-clear-key"> <span><strong>Clear saved key</strong></span></label>
      </div>
    </div>
    <div class="row" style="margin-top:18px">
      <button class="btn accent" type="submit">Save configuration</button>
      <button class="btn" type="button" data-action="test-agent">Test connection</button>
      <span class="small muted" id="agent-test-result" role="status"></span>
    </div>
  </form>`;
}

function renderAccountView() {
  if (!state.account) {
    if (!state.accountLoading) loadAccount().then(render);
    return `<div class="page"><div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading account settings…</p></div></div>`;
  }
  const account = state.account;
  return `<div class="page account-page">
    ${pageHeader({ title: 'Profile settings' })}
    <form class="settings-card account-card" data-form="account">
      <h2>Profile</h2>
      <div class="two-col">
        <div class="field"><label for="account-owner">Display name</label><input class="input" id="account-owner" name="ownerName" value="${esc(account.ownerName || '')}" autocomplete="name"></div>
        <div class="field"><label for="account-email">Email</label><input class="input" id="account-email" name="email" type="email" value="${esc(account.email || '')}" autocomplete="email"></div>
      </div>
      <div class="two-col">
        <div class="field"><label for="account-phone">Phone</label><input class="input" id="account-phone" name="phone" type="tel" value="${esc(account.phone || '')}" autocomplete="tel"></div>
        <div class="field"><label for="account-billing-email">Billing email</label><input class="input" id="account-billing-email" name="billingEmail" type="email" value="${esc(account.billingEmail || '')}" autocomplete="email"></div>
      </div>
      <h2 style="margin-top:20px">Payment</h2>
      <div class="two-col">
        <div class="field"><label for="account-payment-method">Method</label><select class="select" id="account-payment-method" name="paymentMethod"><option value="" ${!account.paymentMethod ? 'selected' : ''}>Not set</option><option value="card" ${account.paymentMethod === 'card' ? 'selected' : ''}>Card</option><option value="invoice" ${account.paymentMethod === 'invoice' ? 'selected' : ''}>Invoice</option><option value="purchase-order" ${account.paymentMethod === 'purchase-order' ? 'selected' : ''}>Purchase order</option><option value="other" ${account.paymentMethod === 'other' ? 'selected' : ''}>Other</option></select></div>
        <div class="field"><label for="account-payment-reference">Payment reference</label><input class="input" id="account-payment-reference" name="paymentReference" value="${esc(account.paymentReference || '')}" placeholder="Last 4, PO number or billing note"></div>
      </div>
      <div class="row" style="margin-top:18px"><button class="btn accent" type="submit">Save account</button></div>
    </form>
  </div>`;
}

function renderSettingsView() {  if (!state.settings) {
    if (!state.settingsLoading) {
      state.settingsLoading = true;
      loadSettings().then(() => { state.settingsLoading = false; render(); });
    }
    return `<div class="page"><div class="boot"><div class="boot-mark" aria-hidden="true"></div><p>Loading agent settings…</p></div></div>`;
  }
  const config = state.settings;
  const mode = config.provider === 'opencode' ? 'opencode' : config.mode === 'llm' ? 'llm' : 'local';
  const projects = groupProjects(state.audits || []).map((group) => group.latest);
  return `<div class="page">
    <header class="page-header">
      <h1>DAXA agent settings.</h1>
      <p>Choose the deterministic local engine or an open-model endpoint, then link the project folders the bot may read and patch. Either way, it proposes; you approve; the tool backs up the file and re-scans.</p>
    </header>
    <div class="settings-grid">
      <form class="settings-card" data-form="settings">
        <h2>Agent configuration</h2>
        <p class="sub">API keys for external endpoints are stored locally in the workbench database. Use a scoped key with a spending limit.</p>
        <div class="radio-row" style="margin-bottom:18px">
          <label class="radio-card">
            <input type="radio" name="agent-mode" value="local" ${mode === 'local' ? 'checked' : ''}>
            <span><strong>Local fix engine</strong><span>Skill library and deterministic patches. No external requests. Best for straightforward HTML, labels, alt text, focus CSS and media issues.</span></span>
          </label>
          <label class="radio-card">
            <input type="radio" name="agent-mode" value="llm" ${mode === 'llm' ? 'checked' : ''}>
            <span><strong>OpenAI-compatible model</strong><span>Send selected findings, page context and linked source context to your endpoint. Requires a base URL and model. API keys are optional for local model servers.</span></span>
          </label>
          <label class="radio-card">
            <input type="radio" name="agent-mode" value="opencode" ${mode === 'opencode' ? 'checked' : ''}>
            <span><strong>OpenCode API</strong><span>Use the OpenCode desktop service running on this machine and its current default model. No endpoint or API key is needed.</span></span>
          </label>
        </div>

        <div class="llm-fields" ${mode === 'local' ? 'hidden' : ''}>
          <p class="hint" id="agent-opencode-note" ${mode === 'opencode' ? '' : 'hidden'}>Uses the local OpenCode desktop service and its current default model. No API key is stored.${config.opencodeAvailable ? '' : ' OpenCode desktop was not detected; start it before using API mode.'}</p>
          <div id="agent-endpoint-fields" ${mode === 'opencode' ? 'hidden' : ''}>
          <div class="field" style="margin-bottom:13px">
            <label for="model-preset">Open model preset</label>
            <select class="select" id="model-preset">
              <option value="">Custom / current configuration</option>
              <option value="openrouter-free" data-base="https://openrouter.ai/api/v1" data-model="openrouter/free">OpenRouter · Free router (auto, $0)</option>
              <option value="openrouter-paid" data-base="https://openrouter.ai/api/v1" data-model="anthropic/claude-sonnet-4">OpenRouter · Claude Sonnet (paid)</option>
              <option value="groq" data-base="https://api.groq.com/openai/v1" data-model="llama-3.3-70b-versatile">Groq · Llama 3.3 70B</option>
              <option value="ollama" data-base="http://127.0.0.1:11434/v1" data-model="llama3.2">Ollama · local Llama</option>
              <option value="lmstudio" data-base="http://127.0.0.1:1234/v1" data-model="local-model">LM Studio · local OpenAI-compatible</option>
            </select>
            <p class="hint">OpenRouter · Free router (auto, $0) uses <span class="mono">openrouter/free</span> with your saved OpenRouter key and disables hidden reasoning so free models do not spend the reply budget before returning content. You can still edit the base URL and model manually.</p>
          </div>
          <div class="field" style="margin-bottom:13px">
            <label for="agent-base-url">Base URL</label>
            <input class="input mono" id="agent-base-url" type="text" value="${esc(config.baseUrl || '')}" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false">
            <p class="hint">The agent appends <span class="mono">/chat/completions</span>. Works with OpenAI, Azure-compatible gateways, OpenRouter, Groq, Ollama and other OpenAI-compatible servers.</p>
          </div>
          <div class="field" style="margin-bottom:13px">
            <label for="agent-model">Model</label>
            <input class="input mono" id="agent-model" type="text" value="${esc(config.model || '')}" placeholder="gpt-4o-mini" autocomplete="off" spellcheck="false">
          </div>
          <div class="field" style="margin-bottom:13px">
            <label for="agent-api-key">API key ${config.hasApiKey ? '<span class="badge success">saved</span>' : ''}</label>
            <input class="input mono" id="agent-api-key" type="password" value="" placeholder="${config.hasApiKey ? 'Leave blank to keep the saved key' : 'sk-… (leave blank for local servers)'}" autocomplete="new-password">
          </div>
          <label class="check" style="margin-bottom:8px"><input type="checkbox" id="agent-clear-key"> <span><strong>Clear the saved API key</strong><small>Useful before handing the machine to someone else.</small></span></label>
          </div>
        </div>

        <div class="row" style="margin-top:18px">
          <button class="btn primary" type="submit">Save configuration</button>
          <button class="btn" type="button" data-action="test-agent">Test connection</button>
          <span class="small muted" id="agent-test-result" role="status"></span>
        </div>
      </form>

      <aside class="settings-side">
        <div class="note-card"><strong>What is sent where</strong>Local mode: nothing leaves this machine. LLM mode: the selected findings, element snippets, linked source context and the audit target are sent to the endpoint you configure. Full pages and evidence images are not sent.</div>
        <div class="note-card"><strong>The approval gate</strong>A proposal is only a diff. The server refuses to write until you press Apply. It backs up every touched file under <span class="mono">data/backups</span>, then re-scans a local target to verify.</div>
        <div class="note-card"><strong>No autonomous deployment</strong>The agent edits the linked local source. It does not deploy, push, publish, or bypass your review. For live URLs, deploy the change yourself and run a fresh audit.</div>
        <div class="note-card"><strong>Not a compliance oracle</strong>"Verified" means the targeted rule disappeared and no new critical or serious rule appeared in the re-scan. It is not a WCAG conformance claim.</div>
      </aside>
    </div>
    <section class="settings-card settings-folders" aria-labelledby="source-folders-title">
      <div class="settings-folders-head"><div><h2 id="source-folders-title">Project source folders</h2><p>Link a local source folder when the project was audited from a live URL or pasted HTML. The bot reads and patches only inside that folder after your approval.</p></div><span class="chip soft">${projects.length} project${projects.length === 1 ? '' : 's'}</span></div>
      ${projects.length ? `<div class="folder-list">${projects.map((project) => `<div class="folder-row">
        <div class="folder-name"><strong>${esc(projectNameOf(project))}</strong><span>${esc(shortTarget(project))}</span></div>
        <label class="sr-only" for="agent-folder-${esc(project.id)}">Source folder for ${esc(projectNameOf(project))}</label>
        <input class="input mono" id="agent-folder-${esc(project.id)}" data-agent-folder data-id="${esc(project.id)}" value="${esc(project.source_root || '')}" placeholder="C:\\Users\\you\\project">
        <button class="btn small" type="button" data-action="save-agent-folder" data-id="${esc(project.id)}">Save folder</button>
      </div>`).join('')}</div>` : '<div class="empty-mini">No projects yet. Start an audit and return here to link its source folder.</div>'}
      <p class="hint">This is a server-side path on this machine. For a live URL, link the project folder that can produce a local preview for verification.</p>
    </section>
  </div>`;
}

function renderAboutView() {
  return `<div class="page">
    <header class="page-header">
      <h1>A remediation workbench, not another scanner.</h1>
      <p>WCAG Tool exists because detection is the easy part. The hard part is deciding what to change, changing it without breaking the product, and proving that the barrier is gone.</p>
    </header>
    <div class="about-grid">
      <div class="prose">
        <h2>The thesis</h2>
        <p>Accessibility tools have made violations visible. They have not made remediation fast, safe or verifiable. Teams still receive a list of issues and then translate it by hand into tickets, code changes, design decisions and re-tests. The unit of value is not another red row in a dashboard. It is a <strong>verified fix</strong>.</p>
        <p>WCAG Tool is built around one loop: <strong>audit → evidence → solution → agent patch → human approval → re-scan</strong>. Every finding carries a solution. Every source patch is a diff. Every applied patch has a backup and a verification attempt. Nothing is called fixed because a model says so.</p>
        <h3>What it will not do</h3>
        <ul>
          <li>It will not produce an accessibility score or a “compliance percentage.”</li>
          <li>It will not install an overlay or hide symptoms with CSS.</li>
          <li>It will not claim ADA or WCAG compliance from automated checks.</li>
          <li>It will not silently edit source or deploy changes.</li>
          <li>It will not replace disabled users, keyboard testing or assistive-technology testing.</li>
        </ul>
        <h3>What a finding includes</h3>
        <p>Severity, rule identity, WCAG success criteria, affected pages and elements, annotated page evidence, element crops, a plain-language explanation of who is affected, implementation steps, a copy-ready code pattern, and a route into the fix agent.</p>
        <h3>What “verified” means here</h3>
        <p>After an approved local patch, the tool re-renders the target and checks the targeted rules again. A proposal is marked verified when every targeted issue is gone and no new critical or serious rule appears. That is evidence that the patch did what it intended on that render. It is not proof that the experience is accessible, and it is not a legal certification.</p>
        <h3>ADA framing</h3>
        <p>The tool uses WCAG 2.2 AA as its primary technical scope, with WCAG 2.1 AA available as the ADA-baseline lens. WCAG is a technical standard, not the whole of the ADA. Title II and Title III obligations, reasonable modification, effective communication and the actual tasks people need to complete are broader than any automated scan.</p>
        <h3>ADA Standards reference</h3>
        <p>The <a href="#/ada">ADA Standards</a> service is a local, searchable index of the U.S. Access Board’s official ADA Accessibility Standards. It is authoritative reference material for the built environment, not a web-content standard and not a substitute for the official published page or for legal advice.</p>
      </div>
      <aside class="stack">
        <div class="about-quote">
          <p>“The fix is the product. The scan is how we find the work.”</p>
          <small>WCAG Tool product thesis</small>
        </div>
        <div class="method-list" role="group" aria-label="The remediation loop">
          <div class="method-item"><span class="num">01</span><span><strong>Audit</strong><br><span class="muted">Render the target in Chromium and run tagged axe-core rules plus custom heuristics.</span></span></div>
          <div class="method-item"><span class="num">02</span><span><strong>Evidence</strong><br><span class="muted">Capture the page, element crops, selectors and failure details.</span></span></div>
          <div class="method-item"><span class="num">03</span><span><strong>Solution</strong><br><span class="muted">Attach impact, steps and code to every finding.</span></span></div>
          <div class="method-item"><span class="num">04</span><span><strong>Patch</strong><br><span class="muted">The agent proposes a minimal diff against the linked source.</span></span></div>
          <div class="method-item"><span class="num">05</span><span><strong>Approve</strong><br><span class="muted">A human reviews the diff. Files are backed up before writing.</span></span></div>
          <div class="method-item"><span class="num">06</span><span><strong>Re-scan</strong><br><span class="muted">The target is rendered again. The claim is tested, not asserted.</span></span></div>
        </div>
        <div class="note-card"><strong>Local-first by design</strong>Audit data, screenshots, findings and source stay in the project folder. There is no account, cloud store or telemetry. The optional LLM endpoint is the only outbound path, and only when you enable it.</div>
      </aside>
    </div>
  </div>`;
}

/* ===== EVENTS & BOOT ===== */

function setButtonBusy(button, busy, label = 'Working…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(label)}`;
  } else if (button.dataset.originalHtml) {
    button.disabled = false;
    button.innerHTML = button.dataset.originalHtml;
    delete button.dataset.originalHtml;
  }
}

function setMenu(open) {
  state.menuOpen = Boolean(open);
  document.body.classList.toggle('menu-open', state.menuOpen);
  const button = document.querySelector('[data-action="toggle-menu"]');
  if (button) {
    button.setAttribute('aria-expanded', String(state.menuOpen));
    button.setAttribute('aria-label', state.menuOpen ? 'Close navigation' : 'Open navigation');
  }
}

async function saveManual(criterionId, status, note) {
  if (!state.detail) return;
  const item = state.detail.manual.criteria.find((c) => c.id === criterionId);
  if (!item) return;
  const previous = { status: item.status, note: item.note };
  item.status = status;
  item.note = note;
  updateManualProgressDom();
  updateManualItemDom(item);
  try {
    await api(`/api/audits/${encodeURIComponent(state.detail.audit.id)}/manual`, {
      method: 'POST',
      body: JSON.stringify({ criterionId, status, note }),
    });
    toast(`Saved ${criterionId}`, 'success', 2400);
  } catch (error) {
    item.status = previous.status;
    item.note = previous.note;
    updateManualProgressDom();
    updateManualItemDom(item);
    toast(error.message, 'error');
  }
}

function llmFallbackWarning(proposal) {
  const warnings = Array.isArray(proposal?.warnings) ? proposal.warnings : [];
  return warnings.find((item) => /^LLM agent unavailable:/i.test(String(item))) || '';
}

function llmFallbackReason(warning) {
  return String(warning || '')
    .replace(/^LLM agent unavailable:\s*/i, '')
    .replace(/\.?\s*Used the local fix engine instead\.?\s*$/i, '')
    .replace(/\.\s*$/, '')
    .trim();
}

function llmFallbackToast(warning, { patches = 0 } = {}) {
  const reason = llmFallbackReason(warning);
  if (patches > 0) {
    return `API model unavailable — drafted ${plural(patches, 'local patch', 'local patches')} with the local engine instead: ${reason}.`;
  }
  return `API model unavailable: ${reason}. No source patch was drafted; guidance is ready.`;
}

async function refreshWorkflowView(auditId, { showProcess = null } = {}) {
  if (showProcess !== null) state.showProcess = showProcess;
  await loadAudit(auditId, { silent: true });
  if (state.route.name === 'audit' && state.route.tab !== 'findings') {
    navigate(`#/audit/${auditId}/findings`);
  } else {
    render();
  }
}

async function applyAllFixes(button = null) {
  if (state.busy || !state.detail) return;
  const auditId = state.detail.audit.id;
  if (!auditFixesReady()) {
    toast('The audit is still scanning. Applying fixes unlocks as soon as it finishes.', 'info', 6000);
    return;
  }
  const hasSource = Boolean(state.detail.audit.source_root);
  const ok = window.confirm(hasSource
    ? 'Global fix will draft every viable automated finding in one proposal. Low/medium-confidence edits pause for your review; high-confidence edits are applied with backup, before/after copies and a verification scan. Continue?'
    : 'Global fix will prepare guidance and replacement examples for every finding. This URL audit has no linked source file, so no remote page will be edited. Continue?');
  if (!ok) return;
  state.busy = true;
  setButtonBusy(button, true, 'Drafting…');
  try {
    const result = await api(`/api/audits/${encodeURIComponent(auditId)}/agent/fix-all`, {
      method: 'POST',
      body: '{}',
    });
    const drafted = result.drafted || result.proposal || null;
    const fallback = llmFallbackWarning(drafted);
    if (result.applied) {
      const files = result.applied.files?.length || 0;
      const assessments = result.applied.assessmentsApplied || result.assessmentsApplied || 0;
      const base = `Applied ${plural(result.applied.applied || 0, 'patch', 'patches')} across ${plural(files, 'file')}${assessments ? ` and saved DAXA assessments for ${plural(assessments, 'finding')}` : ''}.${result.verificationAuditId ? ' A verification scan is running.' : ''}`;
      if (fallback) {
        toast(`${base} The API model was unavailable, so the local engine drafted these patches: ${llmFallbackReason(fallback)}.`, 'error', 11000);
      } else {
        toast(base, 'success', 7000);
      }
      await refreshWorkflowView(auditId, { showProcess: false });
    } else if (result.reviewRequired) {
      const fallbackNote = fallback ? ` API model unavailable — the local engine drafted this plan: ${llmFallbackReason(fallback)}.` : '';
      toast(`Global fix paused for review: ${(result.reviewReasons || []).join(' ')} Review the draft in Show process, then apply.${fallbackNote}`, fallback ? 'error' : 'info', 12000);
      await refreshWorkflowView(auditId, { showProcess: true });
    } else if (fallback) {
      toast(llmFallbackToast(fallback, { patches: drafted?.patches?.length || 0 }), 'error', 11000);
      await refreshWorkflowView(auditId, { showProcess: true });
    } else if (result.assessmentsApplied) {
      toast(`Global fix saved DAXA assessment solutions for ${plural(result.assessmentsApplied, 'finding')} and marked them solved with commit history.`, 'success', 11000);
      await refreshWorkflowView(auditId, { showProcess: false });
    } else if (result.guidanceOnly || !hasSource) {
      toast('Global fix prepared guidance and replacement examples for all findings in Show process. No remote page was edited because this audit has no linked source file.', 'info', 12000);
      await refreshWorkflowView(auditId, { showProcess: true });
    } else {
      toast('No safe source patch was found. Guidance is ready in Show process.', 'info', 8000);
      await refreshWorkflowView(auditId, { showProcess: true });
    }
    state.selected.clear();
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

function auditFixesReady() {
  const audit = state.detail?.audit;
  if (!audit || audit.status !== 'complete') return false;
  return !['queued', 'running'].includes(state.live?.status);
}

async function waitForAuditCompletion(auditId, timeoutMs = 120000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const status = await api(`/api/audits/${encodeURIComponent(auditId)}/status`);
    if (status.status === 'complete') return status;
    if (status.status === 'failed') throw new Error(status.error || 'The audit failed before fixes could be drafted.');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error('The audit is still running. Try drafting fixes again once it finishes.');
}

async function askAiFinding(findingId, button = null, instructions = '') {
  if (state.busy || !state.detail) return;
  const auditId = state.detail.audit.id;
  if (!auditFixesReady()) {
    toast('The audit is still scanning. DAXA can answer as soon as it finishes.', 'info', 6000);
    return;
  }
  state.busy = true;
  setButtonBusy(button, true, 'Asking DAXA…');
  try {
    const ask = () => api(`/api/audits/${encodeURIComponent(auditId)}/agent/proposals`, {
      method: 'POST',
      body: JSON.stringify({ findingIds: [findingId], instructions: instructions || undefined }),
    });
    let result;
    try {
      result = await ask();
    } catch (error) {
      if (!/Wait for the audit to finish before asking for fixes/i.test(error.message || '')) throw error;
      setButtonBusy(button, true, 'Waiting for audit…');
      await waitForAuditCompletion(auditId);
      setButtonBusy(button, true, 'Asking DAXA…');
      result = await ask();
    }
    const proposal = result.proposal || {};
    const patches = proposal.patches?.length || 0;
    const snippets = proposal.snippets?.length || 0;
    state.findingAnswers = { ...(state.findingAnswers || {}), [findingId]: { proposal, at: Date.now() } };
    state.solutionDraft = findingId;
    state.solutionText = instructions;
    const fallback = llmFallbackWarning(proposal);
    if (fallback) {
      toast(llmFallbackToast(fallback, { patches }), 'error', 10000);
    } else if (patches) {
      toast(`DAXA prepared ${plural(patches, 'source patch', 'source patches')} for this finding. Review the answer below.`, 'success', 7000);
    } else {
      toast(`DAXA prepared a ready answer for this finding${snippets ? ` (${plural(snippets, 'guidance item')})` : ''}.`, 'success', 7000);
    }
    await loadAudit(auditId, { silent: true });
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
    if (state.route.name === 'audit' && state.detail) render();
  }
}

async function draftFixes(ids, button = null, { instructions = '' } = {}) {
  if (state.busy || !state.detail) return;
  const auditId = state.detail.audit.id;
  if (!auditFixesReady()) {
    toast('The audit is still scanning. Drafting fixes unlocks as soon as it finishes.', 'info', 6000);
    return;
  }
  state.busy = true;
  setButtonBusy(button, true, 'Drafting…');
  try {
    const draft = () => api(`/api/audits/${encodeURIComponent(auditId)}/agent/proposals`, {
      method: 'POST',
      body: JSON.stringify({ findingIds: ids, instructions: instructions || undefined }),
    });
    let result;
    try {
      result = await draft();
    } catch (error) {
      if (!/Wait for the audit to finish before asking for fixes/i.test(error.message || '')) throw error;
      setButtonBusy(button, true, 'Waiting for audit…');
      toast('Waiting for the audit to finish before drafting fixes…', 'info', 7000);
      await waitForAuditCompletion(auditId);
      setButtonBusy(button, true, 'Drafting…');
      result = await draft();
    }
    const proposal = result.proposal || {};
    const patches = proposal.patches?.length || 0;
    const fallback = llmFallbackWarning(proposal);
    if (fallback) {
      toast(llmFallbackToast(fallback, { patches }), 'error', 11000);
    } else if (patches) {
      toast(`Fix plan drafted: ${plural(patches, 'patch', 'patches')}. Review it before applying.`, 'success', 6000);
    } else {
      const hasSource = Boolean(state.detail?.audit?.source_root);
      toast(hasSource
        ? 'Fix plan drafted with guidance only: no safe source patch was found. Review it in Show process.'
        : 'Fix plan drafted with guidance only because this audit has no linked source. Review it in Show process.', 'info', 8500);
    }
    state.selected.clear();
    state.solutionDraft = null;
    state.solutionText = '';
    closeDrawer();
    await refreshWorkflowView(auditId, { showProcess: true });
  } catch (error) {
    toast(error.message, 'error', 7000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

async function applyFix(proposalId, button) {
  if (state.busy) return;
  const proposal = state.detail?.proposals?.find((item) => item.id === proposalId);
  const review = proposalReviewClient(proposal);
  const prefix = review.required
    ? `Review required: ${review.reasons.join(' ')}\n\nApply this proposal anyway?`
    : 'Apply this source patch?';
  const ok = window.confirm(`${prefix} The tool will back up every touched file, save before/after copies in the project folder, then re-scan the local target to verify the change.`);
  if (!ok) return;
  state.busy = true;
  setButtonBusy(button, true, 'Applying…');
  try {
    const auditId = state.detail.audit.id;
    const result = await api(`/api/proposals/${encodeURIComponent(proposalId)}/apply`, {
      method: 'POST',
      body: JSON.stringify(review.required ? { acknowledgeReview: true } : {}),
    });
    toast(result.verificationAuditId ? 'Patch applied with before/after copies. A verification scan is starting.' : 'Patch applied with before/after copies.', 'success', 7000);
    await refreshWorkflowView(auditId, { showProcess: false });
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

async function rejectFix(proposalId, button) {
  if (state.busy) return;
  if (!window.confirm('Reject this fix proposal? No source file will be changed.')) return;
  state.busy = true;
  setButtonBusy(button, true, 'Rejecting…');
  try {
    await api(`/api/proposals/${encodeURIComponent(proposalId)}/reject`, { method: 'POST' });
    toast('Proposal rejected. No files changed.', 'success');
    await refreshWorkflowView(state.detail.audit.id, { showProcess: true });
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

function agentSkillIds() {
  try {
    const value = JSON.parse(localStorage.getItem('wcga-agent-skills') || 'null');
    return Array.isArray(value) ? value.map(String) : [];
  } catch { return []; }
}

async function assignFix(proposalId, button) {
  if (state.busy) return;
  state.busy = true;
  setButtonBusy(button, true, 'Assigning…');
  try {
    const result = await api(`/api/proposals/${encodeURIComponent(proposalId)}/assign`, {
      method: 'POST',
      body: JSON.stringify({ skillIds: agentSkillIds() }),
    });
    const proposal = result.proposal || {};
    const patches = proposal.patches?.length || 0;
    const fallback = llmFallbackWarning(proposal);
    const hasSource = Boolean(state.detail?.audit?.source_root);
    if (fallback) {
      toast(llmFallbackToast(fallback, { patches }), 'error', 11000);
    } else if (patches) {
      toast(`DAXA prepared ${plural(patches, 'source patch', 'source patches')}. Review them, then apply.`, 'success', 7000);
    } else if (!hasSource) {
      toast('DAXA returned guidance only because this audit has no linked source. Start a new audit with an upload to enable source patches.', 'info', 10000);
    } else {
      toast('DAXA reviewed the findings and found no safe source patch. Guidance is ready for review.', 'info', 8000);
    }
    await refreshWorkflowView(state.detail.audit.id, { showProcess: true });
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

async function acceptFix(proposalId, button) {
  if (state.busy) return;
  if (!window.confirm('Accept this guidance without changing source files?')) return;
  state.busy = true;
  setButtonBusy(button, true, 'Accepting…');
  try {
    await api(`/api/proposals/${encodeURIComponent(proposalId)}/accept`, { method: 'POST' });
    toast('Guidance accepted. No source files were changed.', 'success');
    await refreshWorkflowView(state.detail.audit.id, { showProcess: true });
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

async function deleteAudit(auditId) {
  if (!window.confirm('Delete this audit and its evidence? Source files and backups are not touched.')) return;
  try {
    await api(`/api/audits/${encodeURIComponent(auditId)}`, { method: 'DELETE' });
    state.detail = null;
    state.currentAuditId = null;
    state.audits = null;
    toast('Audit deleted.', 'success');
    navigate('#/workspace/projects');
    await loadAudits(true);
    render();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function deleteProject(id) {
  let all = state.audits;
  if (!all) {
    try { all = (await api('/api/audits?limit=100')).audits || []; } catch (error) { toast(error.message, 'error', 7000); return; }
  }
  const audit = all.find((item) => item.id === id);
  if (!audit) return;
  const key = sourceKey(audit);
  const runs = all.filter((item) => !item.verificationOf && sourceKey(item) === key);
  const confirmed = window.confirm(`Delete this project and ${runs.length === 1 ? 'its audit run' : `all ${runs.length} audit runs`}? Evidence will be removed. Source files and backups are not touched.`);
  if (!confirmed) return;
  try {
    for (const run of runs.length ? runs : [audit]) {
      await api(`/api/audits/${encodeURIComponent(run.id)}`, { method: 'DELETE' });
    }
    if (runs.some((run) => run.id === state.detail?.audit?.id)) {
      state.detail = null;
      state.currentAuditId = null;
      navigate('#/workspace/projects');
    }
    state.audits = null;
    await loadAudits(true);
    toast('Project deleted.', 'success');
    render();
  } catch (error) {
    toast(error.message, 'error', 8000);
    state.audits = null;
    await loadAudits(true);
    render();
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

async function encodeJsonRequest(payload) {
  const json = JSON.stringify(payload);
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
      const body = await new Response(stream).blob();
      return { body, headers: { 'content-type': 'application/octet-stream', 'x-wcga-json-encoding': 'gzip' } };
    } catch { /* fall back to plain JSON */ }
  }
  return { body: json, headers: {} };
}

async function loadHtmlUploadFile(file) {
  if (!file) throw new Error('Choose an HTML file first.');
  if (!/\.html?$/i.test(file.name) && file.type !== 'text/html') throw new Error('Choose an .html or .htm file.');
  if (Number(file.size) > MAX_HTML_UPLOAD_BYTES) {
    throw new Error(`That HTML file is too large (${MAX_HTML_UPLOAD_BYTES / (1024 * 1024)} MB limit).`);
  }
  const text = await file.text();
  state.form.htmlUpload = { name: file.name, size: Number(file.size) || text.length, text };
  state.form.targets.html = '';
  return state.form.htmlUpload;
}

async function loadFolderUploadFiles(fileList) {
  const entries = [...(fileList || [])];
  if (!entries.length) throw new Error('Choose a folder to upload.');
  const firstPath = String(entries[0].webkitRelativePath || entries[0].name || '').replaceAll('\\', '/');
  const rootName = firstPath.includes('/') ? firstPath.split('/')[0] : 'uploaded-folder';
  const files = [];
  let totalBytes = 0;
  let skipped = 0;
  let tooLarge = false;
  for (const file of entries) {
    let rel = String(file.webkitRelativePath || file.name || '').replaceAll('\\', '/').replace(/^\/+/, '');
    if (rel.startsWith(`${rootName}/`)) rel = rel.slice(rootName.length + 1);
    const parts = rel.split('/').filter(Boolean);
    if (!parts.length || parts.some((part) => part === 'node_modules' || part.startsWith('.'))) {
      skipped += 1;
      continue;
    }
    if (files.length >= MAX_FOLDER_UPLOAD_FILES || Number(file.size) > MAX_FOLDER_FILE_BYTES) {
      skipped += 1;
      continue;
    }
    if (totalBytes + Number(file.size) > MAX_FOLDER_UPLOAD_BYTES) {
      tooLarge = true;
      continue;
    }
    totalBytes += Number(file.size) || 0;
    files.push({ file, path: parts.join('/') });
  }
  const htmlFiles = files.filter((item) => /\.html?$/i.test(item.path));
  if (!htmlFiles.length) throw new Error('That folder has no .html or .htm file to audit.');
  if (tooLarge) {
    throw new Error(`That folder is too large (${MAX_FOLDER_UPLOAD_BYTES / (1024 * 1024)} MB upload limit). Choose a smaller build folder.`);
  }
  const rootIndex = files.find((item) => /^index\.html?$/i.test(item.path));
  const preferred = rootIndex || [...htmlFiles].sort((a, b) => (a.path.split('/').length - b.path.split('/').length) || a.path.localeCompare(b.path))[0];
  state.form.folderUpload = { name: rootName, files, entry: preferred.path, totalBytes, skipped };
  state.form.targets.folder = rootName;
  return state.form.folderUpload;
}

async function submitNewAudit(form, button) {
  const config = state.form;
  const sourceType = config.sourceType;
  const htmlUpload = config.htmlUpload && (sourceType === 'html' || (REMOTE_BROWSER && sourceType === 'file')) ? config.htmlUpload : null;
  const folderUpload = config.folderUpload && sourceType === 'folder' ? config.folderUpload : null;
  let target = String(config.targets[sourceType] || '').trim();
  if (REMOTE_BROWSER && sourceType === 'file' && !htmlUpload) {
    toast('Choose an HTML file from this computer first.', 'error');
    document.getElementById('html-file-picker')?.focus();
    return;
  }
  if (REMOTE_BROWSER && sourceType === 'folder' && !folderUpload) {
    toast('Choose a folder from this computer first.', 'error');
    document.getElementById('folder-upload-picker')?.focus();
    return;
  }
  if (!htmlUpload && !folderUpload && !target) {
    toast('Add a URL, choose a file or folder, or paste HTML first.', 'error');
    (document.getElementById('target-input') || document.getElementById('folder-upload-picker') || document.getElementById('html-file-picker'))?.focus();
    return;
  }
  if (sourceType === 'url' && !/^https?:\/\//i.test(target)) {
    target = `https://${target}`;
    config.targets.url = target;
  }
  const scanLinked = config.scanScope === 'linked';
  saveScanPreference(config.scanScope, config.rememberScanScope);
  const tools = [...currentToolSelection()];
  const payload = {
    sourceType,
    target,
    profile: config.standard,
    standard: config.standard,
    maxPages: scanLinked ? 5 : 1,
    viewports: ['desktop', 'tablet', 'mobile'],
    includeBestPractices: config.includeBestPractices,
    interactionStates: config.interactionStates,
    engines: ['chromium', ...(config.engines || []).filter((engine) => engine !== 'chromium')],
    headed: config.headed,
    crawl: scanLinked,
    tools,
  };
  if (sourceType === 'url' && config.agentSourceRoot.trim()) payload.agentSourceRoot = config.agentSourceRoot.trim();
  if (sourceType === 'folder' && !folderUpload && config.entry.trim()) payload.entry = config.entry.trim();
  setButtonBusy(button, true, folderUpload ? 'Uploading folder…' : htmlUpload ? 'Uploading file…' : 'Starting…');
  try {
    if (folderUpload) {
      const files = [];
      for (const item of folderUpload.files) {
        const buffer = await item.file.arrayBuffer();
        files.push({ path: item.path, data: arrayBufferToBase64(buffer) });
      }
      payload.sourceType = 'folder';
      payload.target = '';
      payload.files = files;
      payload.entry = folderUpload.entry;
      payload.projectName = (humanizeTitle(folderUpload.name) || 'Uploaded folder').slice(0, 120);
      payload.originalName = folderUpload.name;
      payload.uploaded = true;
    } else if (htmlUpload) {
      payload.sourceType = 'html';
      payload.target = htmlUpload.text;
      payload.projectName = (humanizeTitle(htmlUpload.name.replace(/\.html?$/i, '')) || 'Uploaded HTML').slice(0, 120);
      payload.originalName = htmlUpload.name;
      payload.uploaded = true;
      delete payload.entry;
    }
    const request = await encodeJsonRequest(payload);
    const result = await api('/api/audits', { method: 'POST', headers: request.headers, body: request.body });
    state.audits = null;
    state.currentAuditId = result.auditId;
    state.detail = null;
    state.live = null;
    state.selected.clear();
    state.agentChat = [];
    state.form.htmlUpload = null;
    state.form.folderUpload = null;
    state.form.targets.html = '';
    state.form.targets.folder = '';
    toast('Audit started. Evidence will appear page by page.', 'success', 4000);
    navigate(`#/audit/${result.auditId}`);
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    setButtonBusy(button, false);
  }
}

function wireNewAuditDrop(root) {
  const card = root.querySelector('#new-audit-card');
  if (!card) return;
  const highlight = (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    card.classList.add('is-dragover');
  };
  const clearHighlight = () => card.classList.remove('is-dragover');
  card.addEventListener('dragenter', highlight);
  card.addEventListener('dragover', highlight);
  card.addEventListener('dragleave', (event) => {
    if (!card.contains(event.relatedTarget)) clearHighlight();
  });
  card.addEventListener('drop', async (event) => {
    event.preventDefault();
    clearHighlight();
    const transfer = event.dataTransfer;
    if (!transfer) return;
    const file = transfer.files?.[0];
    if (file) {
      if (!/\.html?$/i.test(file.name)) {
        toast('Drop an HTML file, or open the new-audit form to choose another source.', 'error', 6500);
        return;
      }
      try {
        await loadHtmlUploadFile(file);
        state.form.sourceType = 'html';
        navigate('#/new');
        toast(`Loaded ${file.name}. Review the audit profile before running.`, 'success', 5000);
      } catch (error) {
        toast(error.message || 'That HTML file could not be read.', 'error', 7000);
      }
      return;
    }
    const target = (transfer.getData('text/uri-list') || transfer.getData('text/plain') || '').trim();
    if (/^https?:\/\//i.test(target)) {
      state.form.sourceType = 'url';
      state.form.targets.url = target;
      navigate('#/new');
      toast('URL loaded. Review the audit profile before running.', 'success', 5000);
      return;
    }
    toast('Drop an HTML file or a public http(s) URL.', 'error', 6000);
  });
}

function applyProjectFilter() {
  const query = String(state.projectQuery || '').toLowerCase();
  const standard = state.projectFilter || 'all';
  const cards = [...document.querySelectorAll('.project-card')];
  const matches = [];
  cards.forEach((card) => {
    const standardOk = standard === 'all' || card.dataset.projectProfile === standard;
    const searchOk = !query || (card.dataset.projectSearch || '').includes(query);
    if (standardOk && searchOk) matches.push(card);
    else card.hidden = true;
  });
  const pageSize = state.projectPageSize || 6;
  const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
  if (state.projectPage > pageCount) state.projectPage = pageCount;
  if (state.projectPage < 1) state.projectPage = 1;
  const start = (state.projectPage - 1) * pageSize;
  matches.forEach((card, index) => { card.hidden = index < start || index >= start + pageSize; });
  const empty = document.getElementById('project-empty');
  if (empty) empty.hidden = matches.length > 0;
  const pagination = document.getElementById('project-pagination');
  if (pagination) {
    pagination.hidden = matches.length <= pageSize;
    const label = document.getElementById('project-page-label');
    if (label) label.textContent = `Page ${state.projectPage} of ${pageCount} · ${matches.length} projects`;
    const prev = pagination.querySelector('[data-page="prev"]');
    const next = pagination.querySelector('[data-page="next"]');
    if (prev) prev.disabled = state.projectPage <= 1;
    if (next) next.disabled = state.projectPage >= pageCount;
  }
}

function scrollLandingSection(targetId) {
  const target = document.getElementById(targetId);
  if (!target) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

function resetAuth({ mode = null, method = null } = {}) {
  state.auth = {
    mode: mode || state.auth.mode || 'login',
    method: 'email',
    step: 1,
    draft: { name: '', email: '', phone: '', password: '', code: '' },
  };
  state.loginError = null;
  state.loginNotice = null;
}

function authErrorMessage(error) {
  const message = String(error?.message || '');
  if (/invalid login credentials/i.test(message)) return 'Incorrect email or password.';
  if (/email not confirmed/i.test(message)) return 'Confirm your email address first, then sign in.';
  if (/user already registered|already been registered/i.test(message)) return 'That email already has an account. Sign in instead.';
  if (/rate limit|too many/i.test(message)) return 'Too many attempts. Wait a moment and try again.';
  if (/password/i.test(message) && /(6|short|characters)/i.test(message)) return 'Use a password with at least 6 characters.';
  return message || 'Authentication failed. Try again.';
}

async function completeAuth({ name, email, phone, method, auth = null }) {
  const emailName = email
    ? email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase())
    : '';
  if (SUPABASE_READY) {
    const session = sessionFromSupabaseAuth(auth || {}, name);
    if (!session.access_token) throw new Error('Sign in did not return a session. Check your email and try again.');
    state.session = session;
  } else {
    state.session = {
      name: name || emailName || 'Reviewer',
      email: email || '',
      phone: phone || '',
      method,
      createdAt: Date.now(),
    };
  }
  state.loginError = null;
  state.loginNotice = null;
  saveSession(state.session);
  state.audits = null;
  state.auditsError = null;
  state.settings = null;
  state.account = null;
  updateProfileChrome();
  state.form.standard = state.standard;
  try { await loadAccount(true); } catch { /* account settings can load with the workspace */ }
  const next = state.loginNext || '#/workspace';
  state.loginNext = null;
  navigate(next);
}

async function handleAuthSubmit(form, submitButton = null) {
  const auth = state.auth;
  const draft = auth.draft;
  const value = (name) => String(form.querySelector(`[name="${name}"]`)?.value || '').trim();
  if (auth.step === 1) {
    if (auth.mode === 'signup') draft.name = value('name');
    if (auth.method === 'phone') {
      state.loginError = 'Phone sign-in is not enabled. Use your email address.';
      render();
      return;
    }
    draft.email = value('email');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email)) {
      state.loginError = 'Enter a valid email address.';
      render();
      return;
    }
    auth.step = 2;
    state.loginError = null;
    state.loginNotice = null;
    render();
    return;
  }
  if (auth.method === 'phone') {
    state.loginError = 'Phone sign-in is not enabled. Use your email address.';
    render();
    return;
  }
  draft.password = value('password');
  if (draft.password.length < 8) {
    state.loginError = 'Use a password with at least 8 characters.';
    render();
    return;
  }
  if (!SUPABASE_READY) {
    state.loginError = 'Authentication is not configured for this build.';
    render();
    return;
  }
  setButtonBusy(submitButton, true, auth.mode === 'signup' ? 'Creating account…' : 'Signing in…');
  try {
    if (auth.mode === 'signup') {
      const data = await supabaseSignUp(draft.email.trim(), draft.password, draft.name);
      if (data?.access_token) {
        await completeAuth({ name: draft.name || '', email: draft.email, phone: '', method: 'email', auth: data });
        return;
      }
      state.loginNotice = 'Account created. Check your email inbox to confirm your address, then sign in.';
      state.auth = {
        mode: 'login',
        method: 'email',
        step: 1,
        draft: { name: '', email: draft.email, phone: '', password: '', code: '' },
      };
      state.loginError = null;
      render();
      return;
    }
    const data = await supabaseSignIn(draft.email.trim(), draft.password);
    await completeAuth({ name: draft.name || '', email: draft.email, phone: '', method: 'email', auth: data });
  } catch (error) {
    state.loginError = authErrorMessage(error);
    state.loginNotice = null;
    render();
  } finally {
    setButtonBusy(submitButton, false);
  }
}

function logout() {
  if (SUPABASE_READY && state.session?.access_token) {
    supabaseRequest('/auth/v1/logout', { method: 'POST', token: state.session.access_token }).catch(() => {});
  }
  saveSession(null);
  state.session = null;
  state.audits = null;
  state.auditsError = null;
  state.settings = null;
  state.account = null;
  state.detail = null;
  state.currentAuditId = null;
  state.selected.clear();
  state.loginNext = null;
  resetAuth();
  closeDrawer();
  setMenu(false);
  navigate('#/login');
}

async function openProjectData(auditId) {
  state.projectDataTrigger = document.activeElement;
  state.projectData = { loading: true, auditId };
  state.projectDataError = '';
  renderProjectDataModal();
  try {
    const data = await api(`/api/audits/${encodeURIComponent(auditId)}/project`);
    state.projectData = { ...data.project, auditId };
    state.projectDataError = '';
  } catch (error) {
    state.projectData = { auditId };
    state.projectDataError = error.message;
  }
  renderProjectDataModal();
  setTimeout(() => document.querySelector('[data-action="project-data-close"]')?.focus(), 40);
}

function closeProjectData() {
  document.getElementById('overlay-root').innerHTML = '';
  document.body.classList.remove('drawer-open');
  state.projectData = null;
  state.projectDataError = '';
  if (state.projectDataTrigger && document.contains(state.projectDataTrigger)) state.projectDataTrigger.focus();
  state.projectDataTrigger = null;
}

function renderProjectDataModal() {
  const root = document.getElementById('overlay-root');
  if (!root || !state.projectData) return;
  const project = state.projectData;
  const auditId = project.auditId;
  const loading = project.loading;
  const files = project.files || [];
  const sourceVersions = project.sourceVersions || [];
  const audits = [...(project.audits || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const snapshotRows = audits.length ? audits.map((item) => `<tr>
    <td><a href="#/audit/${esc(item.id)}">${esc(item.id)}</a></td>
    <td>${esc(item.profileLabel || item.profile || 'Audit')}</td>
    <td>${esc(fmtShortDate(item.createdAt))}</td>
    <td>${item.findingsTotal == null ? '—' : esc(item.findingsTotal)}</td>
    <td><a href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(item.snapshot)}" download>JSON</a></td>
  </tr>`).join('') : '<tr><td colspan="5" class="muted">No audit snapshots yet.</td></tr>';
  const versionRows = sourceVersions.length ? sourceVersions.map((item) => `<tr>
    <td><a href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(item.file)}" download>${esc(item.file)}</a></td>
    <td>v${esc(item.version)}</td>
    <td><a href="#/audit/${esc(item.auditId)}">${esc(item.auditId)}</a></td>
  </tr>`).join('') : '<tr><td colspan="3" class="muted">No saved source versions yet.</td></tr>';
  const fileRows = files.length ? files.map((file) => `<li><code>${esc(file.rel)}</code><span>${esc((file.bytes / 1024).toFixed(1))} KB</span></li>`).join('') : '<li class="muted">No project files yet.</li>';
  root.innerHTML = `<div class="drawer-backdrop project-data-backdrop" data-action="project-data-backdrop">
    <section class="project-data-modal" role="dialog" aria-modal="true" aria-labelledby="project-data-title">
      <div class="drawer-head"><div><h2 id="project-data-title">Project data</h2></div><button class="icon-button close" type="button" data-action="project-data-close" aria-label="Close project data">${icon('close')}</button></div>
      ${loading ? `<div class="boot"><p>Building project folder and snapshots…</p></div>` : state.projectDataError ? `<div class="project-data-error" role="alert">${esc(state.projectDataError)}</div>` : `
      <div class="project-data-body">
        <div class="project-data-path"><span>Project folder</span><code>${esc(project.folder)}</code><button class="btn small ghost" type="button" data-action="copy-project-path" data-path="${esc(project.folder)}">Copy path</button></div>
        ${project.sourceFolder ? `<div class="project-data-path"><span>Source folder</span><code>${esc(project.sourceFolder)}</code><button class="btn small ghost" type="button" data-action="copy-project-path" data-path="${esc(project.sourceFolder)}">Copy path</button></div>` : ''}
        ${project.pageFiles?.auditedExists ? `<div class="project-data-path"><span>Audited page</span><code>${esc(project.pageFiles.auditedPath)}</code><a class="btn small ghost" href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(project.pageFiles.audited)}" target="_blank" rel="noopener">Open</a><a class="btn small ghost" href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(project.pageFiles.audited)}" download>Download</a></div>` : ''}
        ${project.pageFiles?.outputExists ? `<div class="project-data-path"><span>Solutions output</span><code>${esc(project.pageFiles.outputPath)}</code><a class="btn small ghost" href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(project.pageFiles.output)}" target="_blank" rel="noopener">Open</a><a class="btn small ghost" href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(project.pageFiles.output)}" download>Download</a></div>` : project.pageFiles?.manifestExists ? `<div class="project-data-path"><span>Solutions output</span><code>${esc(project.pageFiles.solutionsDir)}</code><a class="btn small ghost" href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(project.pageFiles.manifest)}" download>Manifest</a><a class="btn small ghost" href="/api/audits/${esc(auditId)}/project/file?path=${encodeURIComponent(project.pageFiles.history)}" download>History</a></div>` : ''}
        <div class="row">
          <a class="btn accent" href="/api/audits/${esc(auditId)}/project.zip">${icon('download')} Download project ZIP</a>
          ${project.pageFiles?.outputExists ? `<a class="btn accent" href="/api/audits/${esc(auditId)}/output" download>${icon('download')} Download updated HTML</a>` : ''}
          ${project.sourceType === 'html' ? `<a class="btn" href="/api/audits/${esc(auditId)}/source.zip">${icon('download')} Download source ZIP</a>` : ''}
          <button class="btn" type="button" data-action="edit-project" data-id="${esc(auditId)}">${icon('folder')} Edit source folder</button>
        </div>
        <p class="hint">Each audit stores the complete audited page under <span class="mono">audited/&lt;audit-id&gt;/index.html</span> and a repository-ready solutions file under <span class="mono">output/&lt;audit-id&gt;/index.html</span>, plus source versions and audit snapshots. Apply fixes to update the output file; manually upload it to your repository.</p>
        <h3>Source versions</h3>
        <div class="project-data-table"><table><thead><tr><th>File</th><th>Version</th><th>Audit</th></tr></thead><tbody>${versionRows}</tbody></table></div>
        <h3>Audit snapshots</h3>
        <div class="project-data-table"><table><thead><tr><th>Audit</th><th>Standard</th><th>Created</th><th>Findings</th><th>Data</th></tr></thead><tbody>${snapshotRows}</tbody></table></div>
        <h3>Project files</h3>
        <ul class="project-data-files">${fileRows}</ul>
      </div>`}
    </section>
  </div>`;
  document.body.classList.add('drawer-open');
}

function openProjectEditor(id) {
  const audit = state.audits?.find((item) => item.id === id) || (state.detail?.audit?.id === id ? state.detail.audit : null);
  if (!audit) return;
  state.projectEdit = {
    id,
    name: projectNameOf(audit),
    folder: audit.source_root || '',
    source: audit.source || '',
  };
  state.projectEditTrigger = document.activeElement;
  renderProjectEditor();
}

function closeProjectEditor() {
  document.getElementById('overlay-root').innerHTML = '';
  document.body.classList.remove('drawer-open');
  state.projectEdit = null;
  if (state.projectEditTrigger && document.contains(state.projectEditTrigger)) state.projectEditTrigger.focus();
  state.projectEditTrigger = null;
}

function renderProjectEditor() {
  const root = document.getElementById('overlay-root');
  if (!root || !state.projectEdit) return;
  const edit = state.projectEdit;
  const remote = REMOTE_BROWSER;
  const folderField = remote
    ? `<input class="input mono" id="project-edit-folder" value="${esc(edit.folder)}" aria-describedby="project-edit-folder-hint" readonly><span class="chip soft">managed</span>`
    : `<input class="input mono" id="project-edit-folder" value="${esc(edit.folder)}" placeholder="C:\\Users\\you\\project" aria-describedby="project-edit-folder-hint"><button class="btn ghost" type="button" data-action="pick-edit-folder">${icon('folder')} Browse</button>`;
  const folderHint = remote
    ? (edit.folder
      ? 'This source folder was created by the uploaded content for this audit. DAXA can propose patches against it after your approval. To replace the source, start a new audit with a browser upload.'
      : 'Hosted audits only patch uploaded source. Start a new audit with pasted HTML, an HTML file, or an uploaded folder so DAXA can propose source patches.')
    : 'The folder the agent may read and patch. Leave blank for guidance only.';
  const uploadAction = remote && !edit.folder
    ? '<button class="btn" type="button" data-action="project-edit-upload">New upload audit</button>'
    : '';
  root.innerHTML = `<div class="drawer-backdrop project-edit-backdrop" data-action="project-edit-backdrop">
    <section class="project-edit-modal" role="dialog" aria-modal="true" aria-labelledby="project-edit-title">
      <div class="drawer-head"><div><h2 id="project-edit-title">Edit project</h2></div><button class="icon-button close" type="button" data-action="project-edit-close" aria-label="Close project editor">${icon('close')}</button></div>
      <form class="project-edit-form" data-form="project-edit">
        <div class="field"><label for="project-edit-name">Project name</label><input class="input" id="project-edit-name" value="${esc(edit.name)}"></div>
        <div class="field"><label for="project-edit-folder">${icon('folder')} Source folder</label><div class="folder-input-row">${folderField}</div><p class="hint" id="project-edit-folder-hint">${folderHint}</p></div>
        <div class="project-edit-target">${esc(edit.source)}</div>
        <div class="row" style="justify-content:flex-end">${uploadAction}<button class="btn ghost" type="button" data-action="project-edit-close">Cancel</button><button class="btn accent" type="submit">Save project</button></div>
      </form>
    </section>
  </div>`;
  document.body.classList.add('drawer-open');
  setTimeout(() => document.getElementById('project-edit-name')?.focus(), 40);
}

async function saveProjectEdit(form, button) {
  if (!state.projectEdit) return;
  const name = form.querySelector('#project-edit-name')?.value.trim() || '';
  const folder = REMOTE_BROWSER
    ? (state.projectEdit.folder || '')
    : (form.querySelector('#project-edit-folder')?.value.trim() || '');
  if (!name) { toast('Project name cannot be empty.', 'error'); return; }
  let all = state.audits;
  if (!all) {
    try { all = (await api('/api/audits?limit=100')).audits || []; } catch (error) { toast(error.message, 'error', 7000); return; }
  }
  const audit = all.find((item) => item.id === state.projectEdit.id) || state.detail?.audit;
  if (!audit) { toast('Project not found.', 'error'); return; }
  const key = sourceKey(audit);
  const runs = all.filter((item) => !item.verificationOf && sourceKey(item) === key);
  setButtonBusy(button, true, 'Saving…');
  try {
    for (const run of runs.length ? runs : [audit]) {
      await api(`/api/audits/${encodeURIComponent(run.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ projectName: name, agentSourceRoot: folder }),
      });
    }
    if (state.detail?.audit && (runs.some((run) => run.id === state.detail.audit.id) || audit.id === state.detail.audit.id)) {
      state.detail.audit = { ...state.detail.audit, projectName: name, source_root: folder || null };
    }
    closeProjectEditor();
    state.audits = null;
    await loadAudits(true);
    toast('Project saved.', 'success');
    render();
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    setButtonBusy(button, false);
  }
}

async function renameProject(id) {
  let all = state.audits;
  if (!all) {
    try { all = (await api('/api/audits?limit=100')).audits || []; } catch (error) { toast(error.message, 'error', 7000); return; }
  }
  const audit = all.find((item) => item.id === id) || (state.detail?.audit?.id === id ? state.detail.audit : null);
  if (!audit) return;
  const next = window.prompt('Project name', projectNameOf(audit));
  if (next == null) return;
  const name = next.trim();
  if (!name) { toast('Project name cannot be empty.', 'error'); return; }
  try {
    const key = sourceKey(audit);
    const runs = all.filter((item) => !item.verificationOf && sourceKey(item) === key);
    for (const run of runs.length ? runs : [audit]) {
      await api(`/api/audits/${encodeURIComponent(run.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ projectName: name }),
      });
    }
    if (state.detail?.audit && runs.some((run) => run.id === state.detail.audit.id)) {
      state.detail.audit = { ...state.detail.audit, projectName: name };
    }
    state.audits = null;
    await loadAudits(true);
    toast(runs.length > 1 ? `Project renamed across ${runs.length} runs.` : 'Project renamed.', 'success');
    render();
  } catch (error) {
    toast(error.message, 'error', 7000);
  }
}

async function reauditProject(id, button) {
  setButtonBusy(button, true, 'Starting.');
  try {
    const result = await api(`/api/audits/${encodeURIComponent(id)}/reaudit`, { method: 'POST' });
    state.audits = null;
    state.currentAuditId = result.auditId;
    state.detail = null;
    state.live = null;
    state.selected.clear();
    toast(
      result.source === 'verification'
        ? 'Full re-audit started from the patched source as a separate run. Review the changes and manual-review items there.'
        : 'Re-audit started with the same source and standard.',
      'success',
      6000,
    );
    navigate(`#/audit/${result.auditId}`);
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    setButtonBusy(button, false);
  }
}

async function saveSolution(findingId, button) {
  if (state.busy || !state.detail) return;
  const textarea = document.querySelector(`[data-solution-input="${CSS.escape(findingId)}"]`);
  let solution = String(textarea?.value || state.solutionText || '').trim();
  if (!solution) {
    const answer = state.findingAnswers?.[findingId]?.proposal;
    if (answer) {
      const snippet = answer.snippets?.[0];
      const patch = answer.patches?.[0];
      solution = snippet
        ? [snippet.title, snippet.summary, snippet.code].filter(Boolean).join('\n').trim()
        : patch
          ? [patch.explanation || 'Source patch', patch.after || patch.replace || ''].filter(Boolean).join('\n').trim()
          : String(answer.summary || '').trim();
    }
    if (!solution) solution = 'Marked solved manually.';
  }
  state.busy = true;
  setButtonBusy(button, true, 'Saving…');
  try {
    const auditId = state.detail.audit.id;
    await api(`/api/audits/${encodeURIComponent(auditId)}/findings/${encodeURIComponent(findingId)}/solution`, {
      method: 'POST',
      body: JSON.stringify({ solution, status: 'solved' }),
    });
    state.solutionDraft = null;
    state.solutionText = '';
    toast('Solution saved to the project output file. Finding marked solved and added to history.', 'success', 7000);
    await refreshWorkflowView(auditId);
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
    if (state.route.name === 'audit' && state.detail) render();
  }
}

async function clearSolution(findingId, button) {
  if (state.busy || !state.detail) return;
  if (!window.confirm('Clear this manual solution and reopen the finding?')) return;
  state.busy = true;
  setButtonBusy(button, true, 'Clearing…');
  try {
    const auditId = state.detail.audit.id;
    await api(`/api/audits/${encodeURIComponent(auditId)}/findings/${encodeURIComponent(findingId)}/solution`, { method: 'DELETE' });
    state.solutionDraft = null;
    state.solutionText = '';
    toast('Manual solution cleared.', 'success');
    await refreshWorkflowView(auditId);
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
    if (state.route.name === 'audit' && state.detail) render();
  }
}

async function markSolved(button) {
  if (state.busy || !state.detail) return;
  state.busy = true;
  setButtonBusy(button, true, 'Saving…');
  try {
    const auditId = state.detail.audit.id;
    await api(`/api/audits/${encodeURIComponent(auditId)}/outcome`, { method: 'POST', body: JSON.stringify({ note: '' }) });
    state.showProcess = false;
    toast('Audit workflow marked as solved. All details remain available through Show process.', 'success', 7000);
    await refreshWorkflowView(auditId, { showProcess: false });
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
    if (state.route.name === 'audit' && state.detail) render();
  }
}

async function reopenAudit(button) {
  if (state.busy || !state.detail) return;
  state.busy = true;
  setButtonBusy(button, true, 'Reopening…');
  try {
    const auditId = state.detail.audit.id;
    await api(`/api/audits/${encodeURIComponent(auditId)}/outcome`, { method: 'DELETE' });
    state.showProcess = true;
    toast('Workflow reopened. Findings and unfinished items are visible again.', 'success');
    await refreshWorkflowView(auditId, { showProcess: true });
  } catch (error) {
    toast(error.message, 'error', 8000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
    if (state.route.name === 'audit' && state.detail) render();
  }
}

async function reverseChanges(button) {
  if (state.busy || !state.detail) return;
  const auditId = state.detail.audit.id;
  const active = activeChangeProposals(state.detail).slice().sort((a, b) => (
    (a.apply?.appliedAt || a.created_at || 0) - (b.apply?.appliedAt || b.created_at || 0)
  ));
  if (!active.length) {
    toast('There are no applied source changes to reverse.', 'info');
    return;
  }
  const ok = window.confirm('Reverse all applied source changes for this project and restore the source from the saved backups? The before/after review folders and backups stay on disk.');
  if (!ok) return;
  state.busy = true;
  setButtonBusy(button, true, 'Reversing…');
  try {
    const result = await api(`/api/audits/${encodeURIComponent(auditId)}/agent/rollback`, {
      method: 'POST',
      body: JSON.stringify({ proposalId: active[0].id }),
    });
    const restored = result.restored?.length || 0;
    state.showProcess = false;
    toast(`Reversed ${plural(result.rolledBack?.length || 0, 'change step')}; restored ${plural(restored, 'file')}.`, 'success', 7000);
    await refreshWorkflowView(auditId, { showProcess: false });
  } catch (error) {
    toast(error.message, 'error', 9000);
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
    if (state.route.name === 'audit' && state.detail) render();
  }
}

async function sendChat(form) {
  const input = form.querySelector('textarea');
  const text = String(input?.value || '').trim();
  if (!text || state.chatPending || !state.detail) return;
  state.agentChat.push({ role: 'user', content: text });
  state.chatPending = true;
  render();
  scrollChat();
  try {
    const result = await api(`/api/audits/${encodeURIComponent(state.detail.audit.id)}/agent/chat`, {
      method: 'POST',
      body: JSON.stringify({ messages: state.agentChat }),
    });
    state.agentChat.push({ role: 'assistant', content: result.answer || 'No answer was returned.' });
  } catch (error) {
    state.agentChat.push({ role: 'assistant', content: `I could not answer that: ${error.message}` });
    toast(error.message, 'error');
  } finally {
    state.chatPending = false;
    state.focusAfterRender = 'chat-input';
    render();
    scrollChat();
  }
}

function scrollChat() {
  requestAnimationFrame(() => {
    const log = document.getElementById('chat-log');
    if (log) log.scrollTop = log.scrollHeight;
  });
}

function filterRecipes() {
  const filter = state.recipeFilter || { q: '', category: 'all' };
  let visible = 0;
  document.querySelectorAll('#recipe-grid .recipe-card').forEach((card) => {
    const match = (filter.category === 'all' || card.dataset.category === filter.category)
      && (!filter.q || card.dataset.search.includes(filter.q.toLowerCase()));
    card.hidden = !match;
    if (match) visible += 1;
  });
  const empty = document.getElementById('recipe-empty');
  if (empty) empty.hidden = visible > 0;
}

async function openAuthenticatedApiLink(anchor) {
  const href = anchor.getAttribute('href') || '';
  if (!href.startsWith('/api/')) return;
  const targetBlank = anchor.getAttribute('target') === '_blank';
  let blankWindow = null;
  if (targetBlank) {
    blankWindow = window.open('', '_blank');
    if (blankWindow) {
      try {
        blankWindow.document.title = 'Loading…';
        blankWindow.document.body.textContent = 'Loading report…';
      } catch { /* cross-origin placeholders are fine */ }
    }
  }
  try {
    const headers = {};
    if (SUPABASE_READY && state.session) {
      try {
        const session = await ensureSupabaseSession();
        if (session?.access_token) headers.authorization = `Bearer ${session.access_token}`;
      } catch (error) {
        blankWindow?.close();
        expireSession(error?.message || 'Your session expired. Sign in again.');
        return;
      }
    }
    const response = await fetch(href, { headers });
    if (response.status === 401) {
      blankWindow?.close();
      expireSession('Your session expired. Sign in again.');
      return;
    }
    if (!response.ok) {
      let message = `That download failed (${response.status}).`;
      try {
        const data = await response.json();
        if (data?.error) message = data.error;
      } catch { /* not JSON */ }
      blankWindow?.close();
      toast(message, 'error', 8000);
      return;
    }
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    if (targetBlank) {
      if (blankWindow) blankWindow.location.replace(blobUrl);
      else window.open(blobUrl, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      return;
    }
    const disposition = response.headers.get('content-disposition') || '';
    const dispositionName = disposition.match(/filename\*?=(?:UTF-8''|")?([^";]+)"?/i)?.[1] || '';
    let filename = dispositionName || anchor.getAttribute('download') || '';
    if (!filename) {
      const segment = href.split('/').filter(Boolean).pop() || 'download';
      filename = segment.split('?')[0];
    }
    try { filename = decodeURIComponent(filename); } catch { /* keep raw name */ }
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename || 'download';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
  } catch (error) {
    blankWindow?.close();
    toast(error.message || 'That link could not be opened.', 'error', 8000);
  }
}

document.addEventListener('click', async (event) => {
  if (event.target.closest('.skip-link')) {
    event.preventDefault();
    setMenu(false);
    const main = document.getElementById('main');
    main?.focus();
    main?.scrollIntoView({ block: 'start' });
    return;
  }
  const apiLink = event.target.closest('a[href^="/api/"]');
  if (apiLink) {
    event.preventDefault();
    await openAuthenticatedApiLink(apiLink);
    return;
  }
  if (event.target.closest('.side-nav a, .brand')) setMenu(false);
  const sectionLink = event.target.closest('.side-nav a[data-workspace-section]');
  if (sectionLink) {
    event.preventDefault();
    const target = sectionLink.dataset.workspaceSection;
    const key = target.replace(/^workspace-/, '');
    if (state.route.name === 'workspace') {
      history.replaceState(null, '', `#/workspace/${key}`);
      state.route = { ...state.route, section: key };
      updateChrome();
      scrollToWorkspaceSection(target);
    } else {
      state.workspaceTarget = target;
      navigate(`#/workspace/${key}`);
    }
    return;
  }
  const actionEl = event.target.closest('[data-action]');
  if (!actionEl) {
    if (state.menuOpen && !event.target.closest('#sidebar') && !event.target.closest('[data-action="toggle-menu"]')) setMenu(false);
    return;
  }
  const action = actionEl.dataset.action;
  if (action === 'close-workflow-modal') {
    if (actionEl.classList.contains('workflow-modal-backdrop') && event.target !== actionEl) return;
    dismissWorkflowIntro();
    render();
    return;
  }
  if (actionEl.closest('.workflow-modal')) dismissWorkflowIntro();

  if (action === 'auth-mode') {
    resetAuth({ mode: actionEl.dataset.mode === 'signup' ? 'signup' : 'login' });
    render();
    return;
  }
  if (action === 'auth-method') {
    resetAuth({ method: actionEl.dataset.method === 'phone' ? 'phone' : 'email' });
    render();
    return;
  }
  if (action === 'auth-back') {
    state.auth.step = 1;
    state.loginError = null;
    state.loginNotice = null;
    render();
    return;
  }

  if (action === 'drawer-backdrop' && event.target !== actionEl) return;
  if (action === 'project-edit-backdrop' && event.target !== actionEl) return;
  if (action === 'project-data-backdrop' && event.target !== actionEl) return;
  if (action === 'profile-backdrop' && event.target !== actionEl) return;

  if (action === 'open-profile') {
    await openProfileModal(actionEl);
    return;
  }
  if (action === 'profile-close' || (action === 'profile-backdrop' && event.target === actionEl)) {
    closeProfileModal();
    return;
  }
  if (action === 'profile-account-link') {
    closeProfileModal({ restoreFocus: false });
    return;
  }
  if (action === 'profile-avatar') {
    document.getElementById('profile-avatar-input')?.click();
    return;
  }
  if (action === 'profile-edit-email') {
    const form = actionEl.closest('form');
    const view = form?.querySelector('[data-profile-email-view]');
    const editor = form?.querySelector('[data-profile-email-editor]');
    const input = form?.querySelector('#profile-email');
    if (view && editor && input) {
      view.hidden = true;
      editor.hidden = false;
      input.disabled = false;
      input.focus();
      input.select();
    }
    return;
  }
  if (action === 'profile-email-done') {
    const form = actionEl.closest('form');
    const view = form?.querySelector('[data-profile-email-view]');
    const editor = form?.querySelector('[data-profile-email-editor]');
    const input = form?.querySelector('#profile-email');
    const display = form?.querySelector('[data-profile-email-value]');
    if (view && editor && input) {
      const value = input.value.trim();
      if (value && !input.checkValidity()) {
        input.reportValidity();
        return;
      }
      if (display) display.textContent = value || 'No email set';
      editor.hidden = true;
      view.hidden = false;
      input.disabled = true;
      view.querySelector('[data-action="profile-edit-email"]')?.focus();
    }
    return;
  }
  if (action === 'profile-delete') {
    await deleteProfileAccount();
    return;
  }

  if (action === 'project-data-close' || (action === 'project-data-backdrop' && event.target === actionEl)) {
    closeProjectData();
    return;
  }
  if (action === 'project-data') {
    await openProjectData(actionEl.dataset.id);
    return;
  }
  if (action === 'copy-project-path') {
    try {
      await navigator.clipboard.writeText(actionEl.dataset.path || '');
      toast('Project path copied.', 'success');
    } catch {
      toast(actionEl.dataset.path || 'Project path unavailable.', 'error', 8000);
    }
    return;
  }
  if (action === 'project-edit-close' || (action === 'project-edit-backdrop' && event.target === actionEl)) {
    closeProjectEditor();
    return;
  }
  if (action === 'project-edit-upload') {
    closeProjectEditor();
    state.form.sourceType = 'html';
    navigate('#/new');
    setTimeout(() => (document.getElementById('html-file-picker') || document.getElementById('target-input'))?.focus(), 80);
    return;
  }
  if (action === 'edit-project') {
    if (state.projectData) closeProjectData();
    openProjectEditor(actionEl.dataset.id);
    return;
  }
  if (action === 'pick-edit-folder') {
    if (REMOTE_BROWSER) {
      toast('Hosted workspaces use browser uploads. Start a new audit with pasted HTML, an HTML file, or an uploaded folder.', 'info', 8000);
      return;
    }
    setButtonBusy(actionEl, true, 'Opening…');
    try {
      const path = await pickNativeFolder();
      if (path) {
        const input = document.getElementById('project-edit-folder');
        if (input) {
          input.value = path;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        }
        toast('Source folder selected.', 'success', 4500);
      }
    } catch (error) {
      toast(`${error.message} Enter the path manually.`, 'error', 9000);
    } finally {
      setButtonBusy(actionEl, false);
    }
    return;
  }
  if (action === 'close-menu') {
    setMenu(false);
    document.querySelector('[data-action="toggle-menu"]')?.focus();
    return;
  }
  if (action === 'toggle-menu') {
    const open = !state.menuOpen;
    setMenu(open);
    if (open) setTimeout(() => document.querySelector('.side-nav a')?.focus(), 40);
    return;
  }
  if (action === 'scroll-landing') {
    scrollLandingSection(actionEl.dataset.target);
    return;
  }
  if (action === 'vision-mode') {
    setVisionMode(actionEl.dataset.mode || 'none');
    return;
  }
  if (action === 'tab') {
    if (state.detail?.audit) navigate(`#/audit/${state.detail.audit.id}/${actionEl.dataset.tab || 'findings'}`);
    return;
  }
  if (action === 'logout') {
    logout();
    return;
  }
  if (action === 'reaudit-project') {
    await reauditProject(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'rename-project') {
    await renameProject(actionEl.dataset.id);
    return;
  }
  if (action === 'delete-project') {
    await deleteProject(actionEl.dataset.id);
    return;
  }
  if (action === 'save-agent-folder') {
    const id = actionEl.dataset.id;
    const input = document.querySelector(`[data-agent-folder][data-id="${id}"]`);
    if (!input) return;
    setButtonBusy(actionEl, true, 'Saving.');
    try {
      const result = await api(`/api/audits/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ agentSourceRoot: input.value.trim() }),
      });
      if (state.audits) {
        const index = state.audits.findIndex((audit) => audit.id === id);
        if (index >= 0) state.audits[index] = { ...state.audits[index], source_root: result.audit.source_root };
      }
      toast('Agent source folder updated.', 'success');
    } catch (error) {
      toast(error.message, 'error', 8000);
    } finally {
      setButtonBusy(actionEl, false);
    }
    return;
  }
  if (action === 'new-audit') {
    setMenu(false);
    navigate('#/new');
    setTimeout(() => document.getElementById('target-input')?.focus(), 80);
    return;
  }
  if (action === 'source-type') {
    state.form.sourceType = actionEl.dataset.type;
    render();
    setTimeout(() => (document.getElementById('target-input') || document.getElementById('folder-upload-picker') || document.getElementById('html-file-picker') || document.getElementById('folder-picker'))?.focus(), 30);
    return;
  }
  if (action === 'choose-html-file') {
    document.getElementById('html-file-input')?.click();
    return;
  }
  if (action === 'choose-folder-upload') {
    document.getElementById('folder-upload-input')?.click();
    return;
  }
  if (action === 'clear-html-upload') {
    state.form.htmlUpload = null;
    state.form.targets.html = '';
    render();
    setTimeout(() => (document.getElementById('target-input') || document.getElementById('html-file-picker') || document.getElementById('folder-upload-picker'))?.focus(), 30);
    return;
  }
  if (action === 'manual-folder') {
    state.form.folderManual = true;
    render();
    setTimeout(() => document.getElementById('target-input')?.focus(), 30);
    return;
  }
  if (action === 'browse-folder') {
    state.form.folderManual = false;
    render();
    setTimeout(() => document.getElementById('folder-picker')?.focus(), 30);
    return;
  }
  if (action === 'pick-folder') {
    if (REMOTE_BROWSER) {
      document.getElementById('folder-upload-input')?.click();
      return;
    }
    setButtonBusy(actionEl, true, 'Opening folder picker…');
    toast('Choose a folder in the system dialog.', 'info', 5000);
    try {
      const path = await pickNativeFolder();
      if (path) {
        state.form.sourceType = 'folder';
        state.form.folderManual = false;
        state.form.targets.folder = path;
        render();
        toast('Project folder selected.', 'success', 4500);
      } else {
        setButtonBusy(actionEl, false);
      }
    } catch (error) {
      state.form.folderManual = true;
      render();
      toast(`${error.message} You can enter the path manually, or use a browser upload on the hosted app.`, 'error', 9000);
    }
    return;
  }
  if (action === 'focus-new') {
    navigate('#/new');
    setTimeout(() => document.getElementById('target-input')?.focus(), 80);
    return;
  }
  if (action === 'project-page') {
    const direction = actionEl.dataset.page === 'next' ? 1 : -1;
    state.projectPage = Math.max(1, Number(state.projectPage || 1) + direction);
    applyProjectFilter();
    return;
  }
  if (action === 'project-view') {
    state.projectView = actionEl.dataset.view === 'list' ? 'list' : 'cards';
    render();
    return;
  }
  if (action === 'retry-audit') {
    await loadAudit(state.route.id);
    return;
  }
  if (action === 'ada-refresh') {
    await refreshAdaStandards();
    return;
  }
  if (action === 'ada-retry') {
    state.ada.error = null;
    loadAdaStatus();
    return;
  }
  if (action === 'ada-chapter') {
    await selectAdaChapter(actionEl.dataset.id);
    return;
  }
  if (action === 'ada-chapters') {
    state.ada.mode = null;
    state.ada.query = '';
    state.ada.chapter = 'all';
    state.ada.results = [];
    state.ada.section = null;
    state.ada.sectionError = null;
    state.ada.sectionErrorId = null;
    clearAdaSectionRoute();
    navigate('#/ada');
    return;
  }
  if (action === 'ada-section') {
    const id = actionEl.dataset.id;
    if (!id) return;
    state.ada.sectionError = null;
    state.ada.sectionErrorId = null;
    if (state.route.name === 'ada' && state.route.sectionId === id) {
      if (!state.ada.section || state.ada.section.id !== id) await loadAdaSection(id);
      return;
    }
    navigate(`#/ada/s/${encodeURIComponent(id)}`);
    return;
  }
  if (action === 'ada-copy') {
    await copyAdaCitation();
    return;
  }
  if (action === 'delete-audit') {
    await deleteAudit(actionEl.dataset.id);
    return;
  }
  if (action === 'swap-contrast') {
    const { fg, bg } = contrastValues();
    setContrastColors(bg, fg);
    return;
  }
  if (action === 'reset-contrast') {
    setContrastColors('#14171c', '#fffdf8');
    return;
  }
  if (action === 'apply-contrast-suggestion') {
    setContrastColors(actionEl.dataset.fg || state.tools.contrastFg, actionEl.dataset.bg || state.tools.contrastBg);
    return;
  }
  if (action === 'toggle-process') {
    state.showProcess = !state.showProcess;
    render();
    return;
  }
  if (action === 'show-before-after') {
    state.showProcess = true;
    render();
    setTimeout(() => {
      const panel = document.querySelector('.process-panel');
      if (panel) {
        panel.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth', block: 'start' });
        panel.querySelector('.patch summary')?.focus?.();
      }
    }, 30);
    return;
  }
  if (action === 'open-solution') {
    const finding = state.detail?.findings?.find((item) => item.id === actionEl.dataset.id);
    state.solutionDraft = actionEl.dataset.id || null;
    state.solutionText = finding?.manualSolution?.solution || '';
    render();
    setTimeout(() => document.querySelector(`[data-solution-input="${CSS.escape(actionEl.dataset.id || '')}"]`)?.focus(), 50);
    return;
  }
  if (action === 'close-solution') {
    state.solutionDraft = null;
    state.solutionText = '';
    render();
    return;
  }
  if (action === 'save-solution') {
    await saveSolution(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'ask-ai-finding') {
    const findingId = actionEl.dataset.id;
    const textarea = document.querySelector(`[data-solution-input="${CSS.escape(findingId || '')}"]`);
    const instructions = String(textarea?.value || state.solutionText || '').trim();
    await askAiFinding(findingId, actionEl, instructions);
    return;
  }
  if (action === 'open-process') {
    state.showProcess = true;
    render();
    setTimeout(() => document.querySelector('.process-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
    return;
  }
  if (action === 'clear-solution') {
    await clearSolution(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'mark-solved') {
    await markSolved(actionEl);
    return;
  }
  if (action === 'reopen-audit') {
    await reopenAudit(actionEl);
    return;
  }
  if (action === 'reverse-changes') {
    await reverseChanges(actionEl);
    return;
  }
  if (action === 'toggle-daxa') {
    state.daxaOpen = !state.daxaOpen;
    syncDaxaDock();
    if (state.daxaOpen) {
      setTimeout(() => document.querySelector('#daxa-mount .wcga-chat-input')?.focus(), 80);
    }
    return;
  }
  if (action === 'view-finding') {
    openFinding(actionEl.dataset.id);
    return;
  }
  if (action === 'drawer-close' || (action === 'drawer-backdrop' && event.target === actionEl)) {
    closeDrawer();
    return;
  }
  if (action === 'apply-all') {
    await applyAllFixes(actionEl);
    return;
  }
  if (action === 'toggle-select-all-findings') {
    const rows = [...document.querySelectorAll('.finding-row:not(.hidden)')];
    const allSelected = rows.length > 0 && rows.every((row) => row.querySelector('[data-finding-check]')?.checked);
    if (allSelected) {
      state.selected.clear();
      document.querySelectorAll('[data-finding-check]').forEach((checkbox) => { checkbox.checked = false; });
    } else {
      rows.forEach((row) => {
        const checkbox = row.querySelector('[data-finding-check]');
        if (!checkbox) return;
        checkbox.checked = true;
        state.selected.add(checkbox.value);
      });
    }
    updateBulkbar();
    return;
  }
  if (action === 'select-all-findings') {
    const rows = [...document.querySelectorAll('.finding-row:not(.hidden)')];
    rows.forEach((row) => {
      const checkbox = row.querySelector('[data-finding-check]');
      if (!checkbox) return;
      checkbox.checked = true;
      state.selected.add(checkbox.value);
    });
    updateBulkbar();
    return;
  }
  if (action === 'unselect-all-findings' || action === 'clear-selection') {
    state.selected.clear();
    document.querySelectorAll('[data-finding-check]').forEach((checkbox) => { checkbox.checked = false; });
    updateBulkbar();
    return;
  }
  if (action === 'filter-device') {
    state.filter.device = actionEl.dataset.device || 'all';
    document.querySelectorAll('[data-action="filter-device"]').forEach((button) => {
      const active = button.dataset.device === state.filter.device;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    applyFindingFilters();
    return;
  }
  if (action === 'draft-selected') {
    if (!state.selected.size) { toast('Select at least one finding first.', 'error'); return; }
    await draftFixes([...state.selected], actionEl);
    return;
  }
  if (action === 'reload-projects') {
    actionEl.disabled = true;
    actionEl.textContent = 'Loading…';
    await loadAudits(true);
    render();
    return;
  }
  if (action === 'tools-select-all') {
    const selection = currentToolSelection();
    state.toolsSelection = selection.size === ALL_TOOL_IDS.length ? new Set() : new Set(ALL_TOOL_IDS);
    saveToolSelection();
    updateToolSettingsUi();
    return;
  }
  if (action === 'draft-plan') {
    await draftFixes([...state.selected], actionEl);
    return;
  }
  if (action === 'agent-one') {
    await draftFixes([actionEl.dataset.id], actionEl);
    return;
  }
  if (action === 'apply-proposal') {
    await applyFix(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'reject-proposal') {
    await rejectFix(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'assign-proposal') {
    await assignFix(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'accept-proposal') {
    await acceptFix(actionEl.dataset.id, actionEl);
    return;
  }
  if (action === 'test-agent') {
    const resultEl = document.getElementById('agent-test-result');
    setButtonBusy(actionEl, true, 'Testing…');
    if (resultEl) resultEl.textContent = '';
    try {
      const result = await api('/api/settings/agent/test', { method: 'POST' });
      const apiLabel = result.provider === 'opencode' ? 'OpenCode API' : result.model;
      if (resultEl) resultEl.textContent = result.mode === 'local' ? 'Local engine ready.' : `Connected to ${apiLabel} in ${result.latencyMs}ms.`;
      toast(result.mode === 'local' ? 'Local fix engine is ready.' : `Connected to ${apiLabel}.`, 'success');
    } catch (error) {
      if (resultEl) resultEl.textContent = error.message;
      toast(error.message, 'error', 7000);
    } finally {
      setButtonBusy(actionEl, false);
    }
  }
});

document.addEventListener('wcga-agent-updated', (event) => {
  const detail = event.detail || {};
  if (detail.text) toast(detail.text, detail.tone || 'info', 7000);
  if (state.detail?.audit?.id && state.route.name === 'audit') {
    loadAudit(state.detail.audit.id, { silent: true });
  }
});

document.addEventListener('change', async (event) => {
  const el = event.target;
  if (el.id === 'html-file-input') {
    const file = el.files?.[0];
    if (!file) return;
    try {
      const upload = await loadHtmlUploadFile(file);
      render();
      toast(`Loaded ${upload.name}. Review the audit profile before running.`, 'success', 5000);
    } catch (error) {
      toast(error.message || 'That HTML file could not be read.', 'error', 7000);
    } finally {
      el.value = '';
    }
    return;
  }
  if (el.id === 'folder-upload-input') {
    try {
      const upload = await loadFolderUploadFiles(el.files);
      render();
      const skipped = upload.skipped ? ` Skipped ${upload.skipped} hidden, node_modules, or oversized file${upload.skipped === 1 ? '' : 's'}.` : '';
      toast(`Loaded folder ${upload.name} (${upload.files.length} file${upload.files.length === 1 ? '' : 's'}).${skipped}`, 'success', 6500);
    } catch (error) {
      toast(error.message || 'That folder could not be read.', 'error', 8000);
    } finally {
      el.value = '';
    }
    return;
  }
  if (el.matches('[data-tool-setting]')) {
    const selection = currentToolSelection();
    if (el.checked) selection.add(el.dataset.toolSetting);
    else selection.delete(el.dataset.toolSetting);
    saveToolSelection();
    updateToolSettingsUi();
    return;
  }
  if (el.matches('[data-profile-avatar-input]')) {
    const file = el.files?.[0];
    if (!file) return;
    readAvatarFile(file)
      .then((dataUrl) => {
        state.profileAvatarDraft = dataUrl;
        updateProfileAvatarPreview();
      })
      .catch((error) => toast(error.message, 'error', 6000));
    return;
  }
  if (el.id === 'model-preset') {
    const option = el.selectedOptions?.[0];
    const base = option?.dataset?.base;
    const model = option?.dataset?.model;
    if (base) { const field = document.getElementById('agent-base-url'); if (field) field.value = base; }
    if (model) { const field = document.getElementById('agent-model'); if (field) field.value = model; }
    return;
  }
  if (el.id === 'workspace-standard') {
    const value = el.value;
    if (value === 'ada-standards') { navigate('#/ada'); return; }
    state.standard = value;
    state.form.standard = value;
    saveStandard(value);
    const formStandard = document.getElementById('standard-select');
    if (formStandard) formStandard.value = value;
    toast(`Next audits will use ${PROFILE_LABEL[value] || value}.`, 'success', 3500);
    return;
  }
  if (el.id === 'project-standard-filter') {
    state.projectFilter = el.value;
    state.projectPage = 1;
    applyProjectFilter();
    return;
  }
  if (el.id === 'vision-page') {
    const pages = (state.detail?.pages || []).filter((page) => page.screenshotUrl || page.screenshot);
    const page = pages[Number(el.value)];
    state.tools.visionPage = Number(el.value) || 0;
    const image = document.getElementById('vision-image');
    const caption = document.getElementById('vision-caption');
    if (page && image) {
      image.src = page.screenshotUrl || `/evidence/${page.screenshot}`;
      image.alt = `Audited page evidence for ${page.route || page.url}`;
      if (caption) caption.textContent = `${page.route || page.url} · ${pageViewLabel(page)}`;
    }
    return;
  }
  if (el.matches('[data-viewport]')) {
    if (el.dataset.viewport === 'mobile') {
      state.form.viewports = el.checked ? [...new Set([...state.form.viewports, 'mobile'])] : state.form.viewports.filter((v) => v !== 'mobile');
    }
    return;
  }
  if (el.id === 'best-practices') { state.form.includeBestPractices = el.checked; return; }
  if (el.id === 'interaction-states') { state.form.interactionStates = el.checked; return; }
  if (el.id === 'headed-browser') { state.form.headed = el.checked; return; }
  if (el.id === 'engine-firefox' || el.id === 'engine-webkit') {
    const engine = el.id === 'engine-firefox' ? 'firefox' : 'webkit';
    state.form.engines = el.checked
      ? [...new Set([...state.form.engines, engine])]
      : state.form.engines.filter((value) => value !== engine);
    return;
  }
  if (el.id === 'standard-select') {
    state.form.standard = el.value;
    state.standard = el.value;
    saveStandard(el.value);
    const workspaceStandard = document.getElementById('workspace-standard');
    if (workspaceStandard) workspaceStandard.value = el.value;
    return;
  }
  if (el.matches('[data-scan-scope]')) {
    state.form.scanScope = el.value === 'linked' ? 'linked' : 'screen';
    if (state.form.rememberScanScope) saveScanPreference(state.form.scanScope, true);
    return;
  }
  if (el.id === 'remember-scan-scope') {
    state.form.rememberScanScope = el.checked;
    saveScanPreference(state.form.scanScope, el.checked);
    return;
  }
  if (el.id === 'ada-chapter') { state.ada.chapter = el.value; return; }
  if (el.id === 'severity-filter') { state.filter.severity = el.value; applyFindingFilters(); return; }
  if (el.id === 'layer-filter') { state.filter.layer = el.value; applyFindingFilters(); return; }
  if (el.matches('[data-finding-check]')) {
    if (el.checked) state.selected.add(el.value);
    else state.selected.delete(el.value);
    updateBulkbar();
    return;
  }
  if (el.matches('[data-manual-status]')) {
    const item = el.closest('.manual-item');
    const note = item?.querySelector('[data-manual-note]')?.value || '';
    saveManual(el.dataset.criterion, el.value, note);
    return;
  }
  if (el.name === 'agent-mode') {
    const form = el.closest('form');
    const fields = form?.querySelector('.llm-fields');
    const endpointFields = form?.querySelector('#agent-endpoint-fields');
    const opencodeNote = form?.querySelector('#agent-opencode-note');
    if (fields) fields.hidden = el.value === 'local';
    if (endpointFields) endpointFields.hidden = el.value !== 'llm';
    if (opencodeNote) opencodeNote.hidden = el.value !== 'opencode';
    return;
  }
  if (el.id === 'recipe-category') {
    state.recipeFilter = { ...(state.recipeFilter || { q: '' }), category: el.value };
    filterRecipes();
    return;
  }
});

document.addEventListener('input', (event) => {
  const el = event.target;
  if (el.matches?.('[data-solution-input]')) {
    state.solutionText = el.value;
    return;
  }
  if (el.id === 'contrast-fg' || el.id === 'contrast-bg') {
    updateContrastTool();
    return;
  }
  if (el.matches?.('[data-contrast-hex]')) {
    const normalized = normalizeHex(el.value);
    if (!normalized) return;
    if (el.dataset.contrastHex === 'fg') {
      state.tools.contrastFg = normalized;
      const picker = document.getElementById('contrast-fg');
      if (picker) picker.value = normalized;
      renderContrastResult(normalized, contrastValues().bg);
    } else {
      state.tools.contrastBg = normalized;
      const picker = document.getElementById('contrast-bg');
      if (picker) picker.value = normalized;
      renderContrastResult(contrastValues().fg, normalized);
    }
    return;
  }
  if (el.id === 'project-search') {
    state.projectQuery = el.value;
    state.projectPage = 1;
    applyProjectFilter();
    return;
  }
  if (el.matches('[data-auth-field]')) {
    if (el.name in state.auth.draft) state.auth.draft[el.name] = el.value;
    return;
  }
  if (el.id === 'target-input') {
    state.form.targets[state.form.sourceType] = el.value;
    if (state.form.sourceType === 'html' && state.form.htmlUpload) state.form.htmlUpload = null;
    const preview = document.getElementById('project-name-preview');
    if (preview) preview.textContent = deriveProjectNameClient(state.form.sourceType, el.value);
    return;
  }
  if (el.id === 'agent-source-root') { state.form.agentSourceRoot = el.value; return; }
  if (el.id === 'entry-path') { state.form.entry = el.value; return; }
  if (el.id === 'finding-search') {
    state.filter.q = el.value;
    applyFindingFilters();
    return;
  }
  if (el.id === 'recipe-search') {
    state.recipeFilter = { ...(state.recipeFilter || { category: 'all' }), q: el.value };
    filterRecipes();
    return;
  }
  if (el.id === 'ada-search') {
    state.ada.query = el.value;
    return;
  }
  if (el.matches('[data-manual-note]')) {
    const item = state.detail?.manual?.criteria.find((c) => c.id === el.dataset.criterion);
    if (item) item.note = el.value;
  }
});

document.addEventListener('focusout', (event) => {
  const el = event.target;
  if (!el.matches('[data-manual-note]')) return;
  const itemEl = el.closest('.manual-item');
  const status = itemEl?.querySelector('[data-manual-status]')?.value || 'not-reviewed';
  saveManual(el.dataset.criterion, status, el.value);
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (form.matches('[data-form="profile"]')) {
    event.preventDefault();
    await saveProfileForm(form, form.querySelector('button[type="submit"]'));
    return;
  }
  if (form.matches('[data-form="new-audit"]')) {
    event.preventDefault();
    await submitNewAudit(form, form.querySelector('button[type="submit"]'));
    return;
  }
  if (form.matches('[data-form="auth"]')) {
    event.preventDefault();
    await handleAuthSubmit(form, form.querySelector('button[type="submit"]'));
    return;
  }
  if (form.matches('[data-form="chat"]')) {
    event.preventDefault();
    await sendChat(form);
    return;
  }
  if (form.matches('[data-form="ada-search"]')) {
    event.preventDefault();
    await runAdaSearch(form);
    return;
  }
  if (form.matches('[data-form="project-edit"]')) {
    event.preventDefault();
    await saveProjectEdit(form, form.querySelector('button[type="submit"]'));
    return;
  }
  if (form.matches('[data-form="settings"]')) {
    event.preventDefault();
    const mode = form.querySelector('input[name="agent-mode"]:checked')?.value || 'local';    const baseUrl = form.querySelector('#agent-base-url')?.value.trim() || '';
    const model = form.querySelector('#agent-model')?.value.trim() || '';
    const apiKey = form.querySelector('#agent-api-key')?.value.trim() || '';
    const clearApiKey = Boolean(form.querySelector('#agent-clear-key')?.checked);
    if (mode === 'llm' && (!baseUrl || !model)) {
      toast('Add an OpenAI-compatible base URL and a model before enabling the LLM agent.', 'error');
      return;
    }
    const button = form.querySelector('button[type="submit"]');
    setButtonBusy(button, true, 'Saving…');
    try {
      const payload = { mode, baseUrl, model, clearApiKey };
      if (apiKey) payload.apiKey = apiKey;
      const result = await api('/api/settings/agent', { method: 'PUT', body: JSON.stringify(payload) });
      state.settings = result.config;
      toast('Agent configuration saved locally.', 'success');
      render();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setButtonBusy(button, false);
    }
    return;
  }
  if (form.matches('[data-form="account"]')) {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    setButtonBusy(button, true, 'Saving…');
    try {
      const payload = {
        ownerName: form.querySelector('#account-owner')?.value || '',
        email: form.querySelector('#account-email')?.value || '',
        phone: form.querySelector('#account-phone')?.value || '',
        billingEmail: form.querySelector('#account-billing-email')?.value || '',
        paymentMethod: form.querySelector('#account-payment-method')?.value || '',
        paymentReference: form.querySelector('#account-payment-reference')?.value || '',
      };
      const result = await api('/api/settings/account', { method: 'PUT', body: JSON.stringify(payload) });
      state.account = result.account;
      state.session = {
        ...(state.session || {}),
        name: payload.ownerName || state.session?.name || 'Reviewer',
        email: payload.email || state.session?.email || '',
      };
      saveSession(state.session);
      toast('Profile settings saved locally.', 'success');
      render();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setButtonBusy(button, false);
    }
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (document.querySelector('.workflow-modal')) {
      dismissWorkflowIntro();
      render();
      return;
    }
    if (state.profileOpen) { closeProfileModal(); return; }
    if (state.projectEdit) { closeProjectEditor(); return; }
    if (state.projectData) { closeProjectData(); return; }
    if (state.drawer) { closeDrawer(); return; }
    if (state.menuOpen) {
      setMenu(false);
      document.querySelector('[data-action="toggle-menu"]')?.focus();
      return;
    }
  }
  if (event.key === 'Tab' && (state.drawer || state.projectEdit || state.projectData || state.profileOpen || document.querySelector('.workflow-modal'))) {
    const modal = document.querySelector('.workflow-modal') || document.querySelector(state.profileOpen ? '.profile-modal' : state.projectEdit ? '.project-edit-modal' : state.projectData ? '.project-data-modal' : '.drawer');
    if (!modal) return;
    const focusable = [...modal.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});

window.addEventListener('hashchange', () => {
  const next = parseRoute();
  state.route = next;
  closeDrawer();
  closeProjectEditor();
  closeProfileModal({ restoreFocus: false });
  stopAgentPolling();
  setMenu(false);
  if (next.name !== 'audit') {
    stopAuditPolling();
    state.selected.clear();
    state.agentChat = [];
    state.currentAuditId = null;
    state.detail = null;
    state.live = null;
    state.showProcess = false;
    state.solutionDraft = null;
    state.solutionText = '';
  } else if (next.id !== state.currentAuditId) {
    stopAuditPolling();
    state.currentAuditId = next.id;
    state.detail = null;
    state.live = null;
    state.auditError = null;
    state.selected.clear();
    state.agentChat = [];
    state.showProcess = Boolean(next.legacyProcess);
    state.solutionDraft = null;
    state.solutionText = '';
  } else if (next.legacyProcess) {
    state.showProcess = true;
  }
  if (next.name === 'audit') {
    render();
    if (!state.detail) loadAudit(next.id);
    focusRouteMain();
    return;
  }
  if (next.name === 'workspace') {
    state.workspaceTarget = location.hash === '#/workspace' ? null : `workspace-${next.section || 'projects'}`;
    render();
    if (next.focusForm) {
      state.focusAfterRender = 'target-input';
      setTimeout(() => document.getElementById('target-input')?.focus(), 80);
    } else if (!state.workspaceTarget) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    return;
  }
  render();
  if (next.focusForm) {
    state.focusAfterRender = 'target-input';
    setTimeout(() => document.getElementById('target-input')?.focus(), 80);
  } else if (!['landing', 'login'].includes(next.name)) {
    focusRouteMain();
  }
});

async function boot() {
  hydrateIcons(document);
  if (SUPABASE_READY) {
    if (state.session && !state.session.access_token && !state.session.refresh_token) {
      state.session = null;
      saveSession(null);
    } else if (state.session?.refresh_token) {
      try {
        await ensureSupabaseSession();
      } catch {
        state.session = null;
        saveSession(null);
      }
    }
  }
  updateProfileChrome();
  const signedIn = Boolean(state.session);
  await Promise.allSettled([
    signedIn ? loadAudits() : Promise.resolve(),
    signedIn ? loadSettings() : Promise.resolve(),
    signedIn ? loadAccount() : Promise.resolve(),
  ]);
  state.route = parseRoute();
  if (state.route.name === 'audit') {
    state.currentAuditId = state.route.id;
    await loadAudit(state.route.id);
  } else {
    if (state.route.name === 'recipes' && state.recipes === null) await loadRecipes();
    if (state.route.name === 'workspace') {
      state.workspaceTarget = location.hash === '#/workspace' ? null : `workspace-${state.route.section || 'projects'}`;
    }
    if (state.route.name === 'account' && state.account === null) await loadAccount();
    render();
  }
  if (state.route.focusForm) {
    state.focusAfterRender = 'target-input';
    render();
  }
  api('/api/health').then((health) => {
    const version = document.getElementById('app-version');
    if (version && health.version) version.textContent = health.version;
  }).catch(() => {});
}

boot();

