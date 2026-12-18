import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  MessagePrimitive,
  ComposerPrimitive,
  AuiIf,
  useLocalRuntime,
} from '@assistant-ui/react';
import './styles.css';

const chatMemory = (globalThis.__wcgaAgentChat ??= {});
const skillMemory = (globalThis.__wcgaAgentSkills ??= {});
const tabMemory = (globalThis.__wcgaAgentTab ??= {});
const SKILLS_KEY = 'wcga-agent-skills';
const MODE_KEY = 'wcga-agent-mode';
const SESSION_KEY = 'wcga.session';
const EXPIRED_MESSAGE = 'Your session expired. Sign in again to continue.';
let authRefreshPromise = null;

const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`;

function readAuthSession() {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

function writeAuthSession(session) {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* localStorage can be unavailable */ }
}

async function refreshAuthSession(session) {
  if (authRefreshPromise) return authRefreshPromise;
  const latest = readAuthSession() || session;
  const config = globalThis.WCGA_CONFIG || {};
  const supabaseUrl = String(config.supabaseUrl || '').replace(/\/+$/, '');
  const supabaseKey = String(config.supabaseKey || '');
  if (!latest?.refresh_token || !supabaseUrl || !supabaseKey) return '';
  authRefreshPromise = (async () => {
    let response;
    try {
      response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: supabaseKey, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: latest.refresh_token }),
      });
    } catch {
      throw new Error('Could not reach the authentication service. Check your connection and try again.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      const error = new Error(data.error_description || data.msg || data.message || EXPIRED_MESSAGE);
      error.sessionExpired = true;
      throw error;
    }
    const current = readAuthSession() || latest;
    const next = {
      ...current,
      access_token: data.access_token,
      refresh_token: data.refresh_token || current.refresh_token || latest.refresh_token,
      expires_at: Number(data.expires_at) || (data.expires_in ? Math.floor(Date.now() / 1000) + Number(data.expires_in) : 0),
      userId: data.user?.id || current.userId || '',
      email: data.user?.email || current.email || '',
    };
    writeAuthSession(next);
    return next.access_token;
  })().finally(() => { authRefreshPromise = null; });
  return authRefreshPromise;
}

async function getAccessToken({ force = false, staleToken = '' } = {}) {
  const session = readAuthSession();
  if (!session) return '';
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Number(session.expires_at) || 0;
  const valid = Boolean(session.access_token) && (!expiresAt || expiresAt > now + 30);
  if (valid && (!force || session.access_token !== staleToken)) return session.access_token;
  if (session.refresh_token) return refreshAuthSession(session);
  return valid ? session.access_token : '';
}

function expireAuthSession() {
  if (!readAuthSession()) return;
  writeAuthSession(null);
  globalThis.dispatchEvent(new CustomEvent('wcga-auth-expired'));
}

async function authFetch(path, options = {}, allowRetry = true) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
  let token = '';
  try {
    token = await getAccessToken();
  } catch (error) {
    if (error?.sessionExpired) {
      expireAuthSession();
      throw new Error(EXPIRED_MESSAGE);
    }
    throw error;
  }
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && allowRetry) {
    let refreshed = '';
    try {
      refreshed = await getAccessToken({ force: true, staleToken: token });
    } catch (error) {
      if (error?.sessionExpired) {
        expireAuthSession();
        throw new Error(EXPIRED_MESSAGE);
      }
      throw error;
    }
    if (refreshed) return authFetch(path, options, false);
    if (readAuthSession()) {
      expireAuthSession();
      throw new Error(EXPIRED_MESSAGE);
    }
  }
  return response;
}

function textFromMessages(messages) {
  return messages.map((message) => ({
    role: message.role,
    content: typeof message.content === 'string'
      ? message.content
      : (message.content || [])
        .filter((part) => part.type === 'text')
        .map((part) => part.text || '')
        .join('\n'),
  })).filter((message) => message.content.trim());
}

function makeAdapter(auditId, skillsRef, modeRef) {
  return {
    async run({ messages, abortSignal }) {
      const input = textFromMessages(messages);
      chatMemory[auditId] = input;
      const response = await authFetch(`/api/audits/${encodeURIComponent(auditId)}/agent/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: input,
          skillIds: skillsRef.current,
          mode: modeRef.current,
        }),
        signal: abortSignal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Agent request failed (${response.status})`);
      const answer = data.answer || 'No answer was returned.';
      chatMemory[auditId] = [...input, { role: 'assistant', content: answer }];
      return { content: [{ type: 'text', text: answer }] };
    },
  };
}

async function requestJson(path, options = {}) {
  const response = await authFetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function readStoredSkills() {
  try {
    const value = JSON.parse(localStorage.getItem(SKILLS_KEY) || 'null');
    if (!Array.isArray(value) || !value.length) return null;
    return value.map(String);
  } catch { return null; }
}

function readStoredMode(fallback) {
  const value = localStorage.getItem(MODE_KEY);
  return value === 'llm' || value === 'local' ? value : fallback;
}

function formatDate(value) {
  if (!value) return 'Unknown time';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
  } catch { return 'Unknown time'; }
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / 104857.6) / 10} MB`;
}

const CHANGE_STATUS = {
  applied: 'Applied',
  verifying: 'Verifying',
  verified: 'Verified',
  'needs-review': 'Needs review',
  'rolled-back': 'Rolled back',
};

function DaxaMark({ busy = false, small = false }) {
  return (
    <span className={`wcga-daxa-mark${busy ? ' is-busy' : ''}${small ? ' is-small' : ''}`} aria-hidden="true">
      <img src="/daxatech-logo.svg" alt="" />
    </span>
  );
}

function TextPart({ text }) {
  return <div className="wcga-chat-text">{text}</div>;
}

function UserMessage() {
  return (
    <MessagePrimitive.Root className="wcga-chat-message wcga-chat-message-user">
      <MessagePrimitive.Parts components={{ Text: TextPart }} />
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="wcga-chat-message wcga-chat-message-assistant">
      <div className="wcga-chat-author"><DaxaMark small /><span>DAXA</span></div>
      <MessagePrimitive.Parts components={{ Text: TextPart }} />
      <MessagePrimitive.Error />
    </MessagePrimitive.Root>
  );
}

function Composer() {
  return (
    <ComposerPrimitive.Root className="wcga-chat-composer">
      <ComposerPrimitive.Input
        className="wcga-chat-input"
        placeholder="Ask DAXA to explain, review or fix…"
        rows={1}
        submitMode="enter"
      />
      <AuiIf condition={(state) => state.composer.canCancel}>
        <ComposerPrimitive.Cancel className="wcga-chat-cancel" aria-label="Stop response">Stop</ComposerPrimitive.Cancel>
      </AuiIf>
      <ComposerPrimitive.Send className="wcga-chat-send" aria-label="Send message">Send</ComposerPrimitive.Send>
    </ComposerPrimitive.Root>
  );
}

function ChatPanel({ auditId, mode, skillsRef, modeRef, stats }) {
  const adapter = React.useMemo(() => makeAdapter(auditId, skillsRef, modeRef), [auditId, skillsRef, modeRef]);
  const initialMessages = React.useMemo(() => {
    const saved = chatMemory[auditId];
    return Array.isArray(saved) ? saved : [];
  }, [auditId]);
  const runtime = useLocalRuntime(adapter, { initialMessages });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="wcga-chat-shell">
        <ThreadPrimitive.Root className="wcga-chat-thread">
          <ThreadPrimitive.Viewport className="wcga-chat-viewport">
            <AuiIf condition={(state) => state.thread.isEmpty}>
              <div className="wcga-chat-intro">
                <DaxaMark small />
                <div>
                  <strong>DAXA is listening</strong>
                  <span>Ask about this audit, review the UX impact, or use Fix everything to draft, back up and apply every safe change.</span>
                </div>
              </div>
            </AuiIf>
            <ThreadPrimitive.Messages>
              {({ message }) => (message.role === 'user' ? <UserMessage /> : <AssistantMessage />)}
            </ThreadPrimitive.Messages>
          </ThreadPrimitive.Viewport>
          <ThreadPrimitive.ViewportFooter className="wcga-chat-footer">
            <div className="wcga-chat-context">
              <span>{plural(stats?.findings ?? 0, 'finding')}</span>
              <span>{plural(stats?.sourceFiles ?? 0, 'source file')}</span>
              <span>{plural(stats?.changes ?? 0, 'saved step')}</span>
            </div>
            <Composer />
          </ThreadPrimitive.ViewportFooter>
        </ThreadPrimitive.Root>
      </div>
    </AssistantRuntimeProvider>
  );
}

function WorkspacePanel({ workspace }) {
  if (!workspace) return <BotLoading />;
  const files = workspace.files || [];
  const groups = new Map();
  for (const file of files) {
    if (!groups.has(file.dir)) groups.set(file.dir, []);
    groups.get(file.dir).push(file);
  }
  const folders = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="wcga-panel-scroll">
      <div className="wcga-workspace-grid">
        <article className="wcga-panel-card wcga-folder-card">
          <div className="wcga-panel-title">
            <div>
              <span className="wcga-kicker">Source</span>
              <h3>Project folder</h3>
            </div>
            <span className="wcga-count">{files.length} files</span>
          </div>
          {workspace.sourceRoot ? (
            <div className="wcga-source-path">{workspace.sourceRoot}</div>
          ) : (
            <div className="wcga-empty-inline">
              No source folder is linked. <a href={`#/audit/${workspace.audit.id}`}>Open the project</a> and add one so DAXA can patch code.
            </div>
          )}
          {workspace.project?.projectFolder ? (
            <div className="wcga-project-note">
              Project data: <span>{workspace.project.projectFolder}</span> · {workspace.project.sourceVersions?.length || 0} source versions · {workspace.project.audits?.length || 0} audit snapshots
            </div>
          ) : null}
          {folders.length ? (
            <div className="wcga-file-tree">
              {folders.map(([dir, items], index) => (
                <details key={dir} open={index === 0}>
                  <summary>
                    <span className="wcga-folder-name">{dir === '.' ? 'Root' : dir}</span>
                    <span className="wcga-count">{items.length}</span>
                  </summary>
                  <ul>
                    {items.map((file) => (
                      <li key={file.rel}>
                        <span className="wcga-file-ext">{file.ext.replace('.', '') || 'file'}</span>
                        <span className="wcga-file-name" title={file.rel}>{file.name}</span>
                        <span className="wcga-file-size">{formatBytes(file.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          ) : (
            <div className="wcga-empty-inline">DAXA has no source files in this workspace yet.</div>
          )}
        </article>
        <article className="wcga-panel-card">
          <div className="wcga-panel-title">
            <div>
              <span className="wcga-kicker">Audit snapshot</span>
              <h3>What DAXA can see</h3>
            </div>
          </div>
          <dl className="wcga-stat-list">
            <div><dt>Findings</dt><dd>{workspace.stats.findings}</dd></div>
            <div><dt>Critical</dt><dd>{workspace.stats.critical}</dd></div>
            <div><dt>Pages</dt><dd>{workspace.stats.pages}</dd></div>
            <div><dt>Changed files</dt><dd>{workspace.stats.filesChanged}</dd></div>
            <div><dt>Saved steps</dt><dd>{workspace.stats.changes}</dd></div>
          </dl>
          <div className="wcga-quicklinks">
            <a href={`#/audit/${workspace.audit.id}`}>Open findings</a>
            <a href={`#/audit/${workspace.audit.id}/manual`}>Manual review</a>
            <a href="#/agent">Agent settings</a>
          </div>
        </article>
      </div>
    </div>
  );
}

function SkillsPanel({ workspace, skills, onToggle, onSelectAll }) {
  if (!workspace) return <BotLoading />;
  const selected = new Set(skills);
  return (
    <div className="wcga-panel-scroll">
      <div className="wcga-panel-heading">
        <div>
          <span className="wcga-kicker">Specialists</span>
          <h3>Skills attached to DAXA</h3>
          <p>Skills guide the conversation and source drafting. They never bypass approval, backups or the verification scan.</p>
        </div>
        <button type="button" className="wcga-ghost-button" onClick={onSelectAll}>
          {selected.size === workspace.skills.length ? 'Clear all' : 'Select all'}
        </button>
      </div>
      <div className="wcga-skills-grid">
        {workspace.skills.map((skill) => {
          const active = selected.has(skill.id);
          return (
            <label key={skill.id} className={`wcga-skill-card${active ? ' is-active' : ''}`}>
              <input type="checkbox" checked={active} onChange={() => onToggle(skill.id)} />
              <span className="wcga-skill-dot" style={{ background: skill.color }} aria-hidden="true" />
              <span className="wcga-skill-copy">
                <span className="wcga-skill-top"><strong>{skill.name}</strong><span>{skill.category}</span></span>
                <small>{skill.tagline}</small>
                <span className="wcga-skill-description">{skill.description}</span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function ChangesPanel({ workspace, busy, onRollback, onFixAll }) {
  if (!workspace) return <BotLoading />;
  const changes = workspace.changes || [];
  if (!changes.length) {
    return (
      <div className="wcga-changes-empty">
        <DaxaMark />
        <h3>No saved changes yet</h3>
        <p>Every applied project change becomes a checkpoint here. You can restore the source to the state before any step.</p>
        <button type="button" className="wcga-primary-button" onClick={onFixAll}>Fix everything</button>
      </div>
    );
  }
  return (
    <div className="wcga-panel-scroll">
      <div className="wcga-panel-heading">
        <div>
          <span className="wcga-kicker">Checkpoints</span>
          <h3>Change history</h3>
          <p>Project-wide change history. Restore to before any step; the selected step and every later step are reverted newest-first.</p>
        </div>
        <span className="wcga-count">{changes.length} steps</span>
      </div>
      <ol className="wcga-changes-list">
        {changes.map((change) => (
          <li key={change.id} className={`wcga-change${change.status === 'rolled-back' ? ' is-rolled-back' : ''}`}>
            <span className="wcga-change-marker" aria-hidden="true" />
            <article className="wcga-change-card">
              <div className="wcga-change-top">
                <div>
                  <span className="wcga-step">Step {change.step}</span>
                  <strong>{change.summary || 'Applied fix set'}</strong>
                </div>
                <span className={`wcga-status ${change.status}`}>{CHANGE_STATUS[change.status] || change.status}</span>
              </div>
              <div className="wcga-change-meta">
                <span>{formatDate(change.appliedAt)}</span>
                <span>{change.files.length} file{change.files.length === 1 ? '' : 's'}</span>
                <span>{change.patches.length} patch{change.patches.length === 1 ? '' : 'es'}</span>
                {change.auditId ? <a href={`#/audit/${change.auditId}`}>Source audit</a> : null}
                {change.verification?.auditId ? <a href={`#/audit/${change.verification.auditId}`}>Verification scan</a> : null}
              </div>
              <details className="wcga-change-details">
                <summary>See what changed</summary>
                {change.changeSet ? (
                  <div className="wcga-project-note">
                    Local review copy: <span>{change.changeSet.folder}</span> · reviewed/ = before · updated/ = after
                  </div>
                ) : null}
                {change.files.length ? <div className="wcga-change-files">{change.files.map((file) => <code key={file}>{file}</code>)}</div> : null}
                {change.targets.length ? (
                  <div className="wcga-change-targets">
                    {change.targets.slice(0, 8).map((target) => (
                      <span key={`${target.ruleId}-${target.pageUrl}-${target.findingId}`} className="wcga-target-chip">
                        {target.title || target.ruleId}
                      </span>
                    ))}
                    {change.targets.length > 8 ? <span className="wcga-target-chip">+{change.targets.length - 8}</span> : null}
                  </div>
                ) : null}
                {change.patches.map((patch) => (
                  <div className="wcga-patch" key={patch.id || `${change.id}-${patch.file}`}>
                    <div className="wcga-patch-head"><code>{patch.file}</code><span>{patch.explanation}</span></div>
                    <div className="wcga-patch-diff">
                      <div><span>Before</span><pre>{patch.before}</pre></div>
                      <div><span>After</span><pre>{patch.after}</pre></div>
                    </div>
                  </div>
                ))}
              </details>
              <div className="wcga-change-actions">
                {change.canRollback ? (
                  <button
                    type="button"
                    className="wcga-danger-button"
                    onClick={() => onRollback(change)}
                    disabled={Boolean(busy)}
                  >
                    {busy === change.id ? 'Restoring…' : `Restore to before Step ${change.step}`}
                  </button>
                ) : (
                  <span className="wcga-change-note">
                    {change.status === 'rolled-back' ? 'Source restored to this checkpoint.' : 'Rollback is available after verification.'}
                  </span>
                )}
              </div>
            </article>
          </li>
        ))}
      </ol>
    </div>
  );
}

function BotLoading() {
  return (
    <div className="wcga-bot-loading">
      <DaxaMark busy small />
      <span>Reading the workspace…</span>
    </div>
  );
}

function Bot({ auditId, mode: initialMode, onUpdated }) {
  const [tab, setTab] = React.useState(tabMemory[auditId] || 'chat');
  const [workspace, setWorkspace] = React.useState(null);
  const [loadError, setLoadError] = React.useState(null);
  const storedSkills = React.useMemo(() => readStoredSkills(), []);
  const [skills, setSkills] = React.useState(storedSkills || []);
  const [mode, setMode] = React.useState(() => readStoredMode(initialMode === 'llm' ? 'llm' : 'local'));
  const [busy, setBusy] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  const skillsRef = React.useRef(skills);
  const modeRef = React.useRef(mode);

  React.useEffect(() => {
    skillsRef.current = skills;
    localStorage.setItem(SKILLS_KEY, JSON.stringify(skills));
  }, [skills]);
  React.useEffect(() => {
    modeRef.current = mode;
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);
  React.useEffect(() => {
    tabMemory[auditId] = tab;
  }, [auditId, tab]);
  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 9000);
    return () => clearTimeout(timer);
  }, [notice]);

  const loadWorkspace = React.useCallback(async (quiet = false) => {
    if (!quiet) setLoadError(null);
    try {
      const data = await requestJson(`/api/audits/${encodeURIComponent(auditId)}/agent/workspace`);
      setWorkspace(data.workspace);
      setLoadError(null);
    } catch (error) {
      if (!quiet) setLoadError(error.message);
    }
  }, [auditId]);

  React.useEffect(() => {
    setWorkspace(null);
    setLoadError(null);
    loadWorkspace();
  }, [auditId, loadWorkspace]);

  React.useEffect(() => {
    const verifying = (workspace?.changes || []).some((change) => change.status === 'verifying');
    if (!verifying) return undefined;
    const timer = setInterval(() => loadWorkspace(true), 2600);
    return () => clearInterval(timer);
  }, [workspace, loadWorkspace]);

  React.useEffect(() => {
    if (!workspace?.skills) return;
    const saved = skillMemory[auditId] || readStoredSkills();
    if (saved) {
      setSkills(saved.filter((id) => workspace.skills.some((skill) => skill.id === id)));
    } else {
      setSkills(workspace.skills.map((skill) => skill.id));
    }
  }, [auditId, workspace]);

  React.useEffect(() => {
    if (!workspace?.agent) return;
    if (mode === 'llm' && !workspace.agent.configured) setMode('local');
  }, [workspace, mode]);

  const toggleSkill = (id) => {
    setSkills((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      skillMemory[auditId] = next;
      return next;
    });
  };

  const selectAllSkills = () => {
    if (!workspace?.skills) return;
    const all = workspace.skills.map((skill) => skill.id);
    setSkills((current) => {
      const next = current.length === all.length ? [] : all;
      skillMemory[auditId] = next;
      return next;
    });
  };

  const notify = (tone, text) => setNotice({ tone, text });

  const fixAll = async () => {
    if (busy) return;
    const ok = window.confirm('DAXA will draft every viable automated finding in one change set. Patches with medium/low confidence or partial coverage will pause for review instead of being applied. Continue?');
    if (!ok) return;
    setBusy('fix-all');
    notify('info', 'DAXA is drafting a fix-all plan…');
    try {
      const result = await requestJson(`/api/audits/${encodeURIComponent(auditId)}/agent/fix-all`, {
        method: 'POST',
        body: JSON.stringify({ skillIds: skillsRef.current, mode: modeRef.current }),
      });
      await loadWorkspace(true);
      if (result.applied) {
        const message = `Applied ${plural(result.applied.applied, 'patch', 'patches')} across ${plural(result.applied.files?.length || 0, 'file')}.${result.verificationAuditId ? ' A verification scan is running.' : ''}`;
        notify('success', message);
        onUpdated?.({ tone: 'success', text: message });
        setTab('changes');
      } else if (result.reviewRequired) {
        const message = `Fix-all paused for review: ${(result.reviewReasons || []).join(' ')}`;
        notify('warning', message);
        onUpdated?.({ tone: 'warning', text: message });
        setTab('changes');
      } else {
        const message = 'DAXA found no safe source patch. The proposal is waiting for review on the project page.';
        notify('warning', message);
        onUpdated?.({ tone: 'warning', text: message });
        setTab('changes');
      }
    } catch (error) {
      notify('error', error.message);
    } finally {
      setBusy(null);
    }
  };

  const rollback = async (change) => {
    if (busy) return;
    const count = workspace.changes.filter((item) => item.step >= change.step && item.status !== 'rolled-back').length;
    const ok = window.confirm(`Restore the source to before Step ${change.step}? This reverts Step ${change.step}${count > 1 ? ` and ${count - 1} later step${count - 1 === 1 ? '' : 's'}` : ''}. The backups stay on disk.`);
    if (!ok) return;
    setBusy(change.id);
    notify('info', `Restoring the source to before Step ${change.step}…`);
    try {
      const result = await requestJson(`/api/audits/${encodeURIComponent(auditId)}/agent/rollback`, {
        method: 'POST',
        body: JSON.stringify({ proposalId: change.id }),
      });
      setWorkspace(result.workspace);
      const message = `Restored ${result.restored?.length || 0} file${result.restored?.length === 1 ? '' : 's'} to before Step ${change.step}.`;
      notify('success', message);
      onUpdated?.({ tone: 'success', text: message });
    } catch (error) {
      notify('error', error.message);
    } finally {
      setBusy(null);
    }
  };

  const tabs = [
    ['chat', 'Chat'],
    ['workspace', 'Workspace'],
    ['skills', 'Skills'],
    ['changes', 'Changes'],
  ];
  const configured = Boolean(workspace?.agent?.configured);
  const activeSkillCount = skills.filter((id) => workspace?.skills?.some((skill) => skill.id === id)).length;

  return (
    <div className="wcga-bot">
      <header className="wcga-bot-head">
        <div className="wcga-bot-id">
          <DaxaMark busy={Boolean(busy)} />
          <div>
            <div className="wcga-bot-name">DAXA <span>accessibility agent</span></div>
            <div className="wcga-bot-sub">
              <span className="wcga-live-dot" aria-hidden="true" />
              {workspace
                ? `${plural(workspace.stats.findings, 'finding')} · ${plural(workspace.stats.sourceFiles, 'source file')} · ${plural(workspace.stats.changes, 'saved step')}`
                : 'Reading the audit…'}
            </div>
          </div>
        </div>
        <div className="wcga-bot-actions">
          <div className="wcga-mode-switch" role="group" aria-label="Agent mode">
            <button type="button" className={mode === 'local' ? 'is-active' : ''} onClick={() => setMode('local')} aria-pressed={mode === 'local'}>Local</button>
            <button
              type="button"
              className={mode === 'llm' ? 'is-active' : ''}
              onClick={() => configured && setMode('llm')}
              aria-pressed={mode === 'llm'}
              disabled={!configured}
              title={configured ? 'Use the configured API model' : 'Add an API endpoint and model in Agent settings first'}
            >
              API
            </button>
          </div>
          {!configured ? <a className="wcga-config-link" href="#/workspace/agent">Configure API</a> : null}
          <button type="button" className="wcga-primary-button" onClick={fixAll} disabled={Boolean(busy) || !workspace}>
            {busy === 'fix-all' ? 'Applying…' : 'Fix everything'}
          </button>
        </div>
      </header>

      <div className="wcga-bot-tabs" role="tablist" aria-label="DAXA workspace">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`wcga-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`wcga-panel-${id}`}
            className={tab === id ? 'is-active' : ''}
            onClick={() => setTab(id)}
          >
            {label}
            {id === 'changes' && workspace?.changes?.length ? <span className="wcga-tab-count">{workspace.changes.length}</span> : null}
            {id === 'skills' && workspace?.skills?.length ? <span className="wcga-tab-count">{activeSkillCount}</span> : null}
          </button>
        ))}
      </div>

      <div className="wcga-bot-body">
        {loadError && !workspace ? (
          <div className="wcga-bot-error">
            <strong>Could not load the workspace</strong>
            <span>{loadError}</span>
            <button type="button" className="wcga-ghost-button" onClick={() => loadWorkspace()}>Try again</button>
          </div>
        ) : null}
        <section id="wcga-panel-chat" role="tabpanel" aria-labelledby="wcga-tab-chat" hidden={tab !== 'chat'} className="wcga-bot-panel">
          <ChatPanel auditId={auditId} mode={mode} skillsRef={skillsRef} modeRef={modeRef} stats={workspace?.stats} />
        </section>
        <section id="wcga-panel-workspace" role="tabpanel" aria-labelledby="wcga-tab-workspace" hidden={tab !== 'workspace'} className="wcga-bot-panel">
          <WorkspacePanel workspace={workspace} />
        </section>
        <section id="wcga-panel-skills" role="tabpanel" aria-labelledby="wcga-tab-skills" hidden={tab !== 'skills'} className="wcga-bot-panel">
          <SkillsPanel workspace={workspace} skills={skills} onToggle={toggleSkill} onSelectAll={selectAllSkills} />
        </section>
        <section id="wcga-panel-changes" role="tabpanel" aria-labelledby="wcga-tab-changes" hidden={tab !== 'changes'} className="wcga-bot-panel">
          <ChangesPanel workspace={workspace} busy={busy} onRollback={rollback} onFixAll={fixAll} />
        </section>
      </div>

      {notice ? (
        <div className={`wcga-bot-notice ${notice.tone}`} role="status">
          <span>{notice.text}</span>
          <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}>×</button>
        </div>
      ) : null}
    </div>
  );
}

class WcgaAgentChat extends HTMLElement {
  connectedCallback() {
    if (this._root) return;
    const auditId = this.getAttribute('audit-id') || '';
    const mode = this.getAttribute('mode') || 'local';
    this._root = createRoot(this);
    this._root.render(
      <Bot
        auditId={auditId}
        mode={mode}
        onUpdated={(detail) => this.dispatchEvent(new CustomEvent('wcga-agent-updated', { bubbles: true, composed: true, detail }))}
      />,
    );
  }

  disconnectedCallback() {
    this._root?.unmount();
    this._root = null;
  }
}

if (!customElements.get('wcga-agent-chat')) {
  customElements.define('wcga-agent-chat', WcgaAgentChat);
}
