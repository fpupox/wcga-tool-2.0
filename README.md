# WCAG Tool 2.0

**A local-first accessibility remediation workbench for websites and web apps.**

WCAG Tool renders a page in a real browser, audits it against ADA-relevant WCAG 2.2 AA
criteria (with a WCAG 2.1 AA baseline), explains every finding, and connects each one to a
concrete fix. Its agent can draft a source patch, apply it only after human approval, and
then re-render and re-scan the local target to verify what changed.

It is deliberately **not** an overlay, a score dashboard, or a compliance certificate.

> **Version 2.0:** this folder is the unified workspace release. The earlier single-page-per-area
> build is preserved in `../wcga-tool` (v0.1.0) with its own data snapshot.

> **Naming:** “WCAG” stands for **Web Content Accessibility Guidelines**. The visible product
> brand is **WCAG Tool**; repository paths, package names and environment variables keep
> their historical `wcga` identifiers for compatibility.

---

## Status

**v2.0.0 — implemented and runnable.** The public landing page, local workspace login,
unified Projects / Tools / Agent workspace, audit pipeline, evidence capture, design-review
tools, manual review record, fix engine, approval-gated agent, verification loop, reports,
and SPA are in this repository.
There is no separate “definition phase” placeholder.

The included `fixtures/inaccessible-checkout.html` page is deliberately broken and exists so
the complete find → fix → verify loop can be exercised locally.

---

## What it does

| Area | Implementation |
|---|---|
| Entry | A public landing page describes the workbench; a local workspace profile opens the internal app |
| Project library | Every audited source becomes a named project, with grouped run history, re-audit, rename, fix and delete actions |
| Sources | Public live URL, local folder, single HTML file, or pasted HTML |
| Detection | axe-core 4.14.1 with WCAG 2.2 A/AA tags, `target-size`, custom Playwright checks, an accessibility-tree name review, and failed-resource inspection |
| Evidence | Full-page annotated screenshots, per-element crops, selectors, HTML snippets, failure explanations |
| Interaction states | Opens up to three closed menus, dialogs and disclosures per desktop render, rescans each opened state, and stores it as its own page view |
| Cross-browser | Optional Firefox and WebKit axe passes report only rules the Chromium scan did not find |
| Findings | Separates confirmed axe violations, axe “needs review” items, custom heuristics, technical resource failures, and best-practice checks |
| Solutions | 41 recipe entries, merged into each project as a project-specific solution library |
| Audit profiles | WCAG 2.2 AA, ADA Title II, ADA Title III, and Section 508, with separate technical, manual and legal-reference layers |
| Design tools | Saved tool settings for Contrast, Typography, Vision Simulator, Automatic Monitoring, Alt-Text, Headings, Language, Touch Targets, Focus Order and Landmarks; selected testing and inspection results appear collapsed in each audit |
| Devices | Desktop, tablet and mobile scans by default, with per-device finding filters and a visible browser option for debugging |
| Manual review | A persistent record for the applicable WCAG A/AA criteria plus Section 508 ICT requirements, grouped by principle |
| ADA reference | Searchable local index of all 1,025 sections of the official U.S. Access Board ADA Standards, with citations and agent grounding |
| Agent | **DAXA**, shown as a floating bubble at the bottom-right of an audit: deterministic local engine by default, optional OpenRouter free router / OpenAI-compatible endpoint or local OpenCode API, per-project source folders, specialist skills and a Local/API switch |
| Simple review workflow | A four-step findings checklist: choose findings, enter a manual solution or use Agent fix / Global fix, inspect before/after verification, then mark the audit solved with review or reverse-change actions |
| Fix everything | Global fix drafts every viable automated finding into one checked change set, backs up every touched file, applies or pauses for review, then starts verification |
| Change history | Each applied proposal is a saved checkpoint with changed files, patch diff, verification link, a local **reviewed/** + **updated/** copy under `projects/<project>/change-sets/<project>-<date>/`, and a **Restore to before this step** action |
| Approval gate | Draft → human review → apply or reject; backups are written before any source file is touched. Known rules use deterministic local edits, and the API model is never trusted to invent source text. |
| Verification | Applies a patch, re-renders the local target, compares the same rule/layer family before and after, and marks the proposal verified, needs review, or applied/manual-deploy |
| Reports | Standalone HTML with embedded evidence, JSON, CSV, and PDF |
| UX guarantees | No overlays, no numerical score, no automated compliance claim |

The value is a **verified fix**, not a longer list of issues.

---

## Quick start

### Requirements

- Node.js 24 or newer (tested with Node 25.8 and the built-in `node:sqlite` module).
- A Chromium-based browser. The tool looks for, in order:
  1. A path in `WCGA_CHROMIUM`
  2. A Playwright Chromium build in the local Playwright cache
  3. Installed Google Chrome or Microsoft Edge

If no browser is found, install Chrome/Edge or a Playwright Chromium build and set
`WCGA_CHROMIUM` to its executable.

Firefox and WebKit validation are optional. Install the Playwright builds to enable the
cross-browser checkboxes in **New audit → Advanced scan options**:

```powershell
node node_modules/playwright-core/cli.js install firefox webkit
```

The audit API reports engine availability at `GET /api/system/capabilities`. If an engine is
selected but unavailable, the audit continues and records the reason in its events and summary.

### Run

```powershell
cd wcga-tool-2.0
npm install
npm start
```

Open **http://127.0.0.1:4747**. The public landing page explains the workbench; choose
**Sign in** and continue with an email address to open the internal project workspace.
**Create account** provides the matching two-step sign-up flow. This is a local mockup: no email
is sent, phone access is intentionally deferred, and the profile is not an authentication boundary.

### Supabase / hosted backend

See [`supabase/README.md`](supabase/README.md) for the Postgres schema, RLS policies, Storage
buckets, queue helper, and required worker/API setup. Environment variables are listed in
`.env.example`.

### Vercel preview

`vercel.json` builds the frontend into `public/` with `npm run build:agent-ui`; Vercel should use
the `web` branch for production. Vercel serves the static landing, sign-in, and UI shell only.
The full audit backend (Node server, SQLite, Playwright, source patching) must run locally with
`npm start`.

For development with automatic server restarts:

```powershell
npm run dev
```

> **Audit warning:** `npm run dev` uses `node --watch`. Any source edit restarts the server and
> marks in-flight audits as failed. Use `npm start` while running real scans.

The fixture helper is available as `npm run fixtures`. Run the regression tests with `npm test`.

The Agent conversation is a React/assistant-ui custom element. Its compiled assets are in
`public/agent-ui`; after editing `agent-ui/src`, rebuild them with:

```powershell
npm run build:agent-ui
```

### Try the complete loop

1. Log in and choose **New audit**.
2. Choose **HTML file** and enter `fixtures/inaccessible-checkout.html` (the absolute path is
   also fine).
3. Select **Mobile 390** as a second viewport, optionally set the standard, then run the audit.
4. The project name is assigned from the source. Open the project and inspect the summary,
   findings, project solution library and design tools.
5. Open a finding, inspect the evidence and recipe, and select one or more findings.
6. For each finding, use **Enter solution** to record a manual resolution or **Agent fix** to
   draft a source patch; or select findings and choose **Agent fix selected** / **Global fix**.
7. Open **Show process**, review the source diff, then **Apply & re-scan**. The agent backs up
   every touched file, writes a local before/after copy under the project folder, starts a
   verification audit, and reports targeted findings as resolved or remaining.
8. Use **Before & after** or **Show process** to inspect drafts and changed code. Once every
   finding is resolved, choose **Mark as solved** for the clean done view; **Review changes**
   and **Reverse changes** remain available from that view. The DAXA assistant is a bubble at
   the bottom-right corner.
9. From the project library or audit header, use **Re-audit** to run the same source and
   standard again. A full re-audit is a separate normal audit of the patched source, distinct
   from the targeted verification scan.

### Scan layers

1. **Automated** — Chromium + axe-core with the selected WCAG tags, `target-size`, and reflow at 320 px.
2. **Structure and interaction** — accessibility-tree name review, keyboard focus walk, and up
   to three opened menus, dialogs or disclosures. Each opened state is stored as its own page
   view with its own screenshot and findings.
3. **Technical evidence** — failed requests and 4xx/5xx subresources, recorded as review items
   rather than WCAG failures.
4. **Manual** — the persistent WCAG/508 review record. Automation never marks a criterion
   conformant.

Chromium is the primary engine. Firefox and WebKit are optional cross-browser comparisons and
only add rules that were not already detected in Chromium. Selecting **Show the browser** runs
the audit with a visible Chromium window for debugging.

### Project workspace and design tools

The internal workspace keeps the audit and the solution library together. A project has
tabs for **Findings**, **Solutions**, **Tools**, **Manual review** and **Pages**.

- **Findings** can be filtered by **All devices**, **Desktop**, **Tablet** or **Mobile**.
- **Solutions** is the project-specific library: every detected rule is paired with impact,
  steps, code, evidence and an agent action. The full recipe library remains accessible.
- **Tools** contains the interactive contrast checker, typography measurements and vision
  simulator, plus inspection views for alt text, headings, language, touch targets, focus
  order and landmarks. The global **Tools** section saves which tools are included with new
  audits. Each audit records that selection and shows the testing and inspection results in
  collapsed sections of its **Tools** tab.
- **Manual review** records the technical criteria and, for Section 508, the additional ICT
  requirements.
- **Pages** shows rendered evidence for every device.

Project names are derived from the URL or source path and can be renamed. Projects are grouped
by source: re-auditing adds a run to the same project, and the project card exposes the run
history. The new-audit form chooses the profile for the next audit; a project keeps the profile
it was audited against.

For **Local folder** on a local server, the folder field opens the operating system's native
folder picker on the machine running the server. The selected path is returned to the form and
used as the audit source. Hosted deployments use browser uploads instead: pasted HTML, an HTML
file, or an uploaded folder is stored on the server, and hosted **Edit project** shows that
managed source read-only rather than calling a native picker. The local picker requires a
desktop session; if it is unavailable, the form falls back to manual path entry.

Audit profiles preserve three separate layers:

1. **Technical standard** — the rules the scanner and manual record execute, such as WCAG 2.2 AA,
   WCAG 2.1 AA or WCAG 2.0 A/AA.
2. **Manual-review requirements** — criteria that require human or assistive-technology
   evaluation, plus Section 508 ICT review items where applicable.
3. **Legal/standards reference** — the law or standard against which the report is organized.

Reports never turn the technical result into a legal compliance claim. ADA Title II maps to
WCAG 2.1 AA; Section 508 maps to WCAG 2.0 A/AA plus additional ICT requirements; the ADA
Standards for Accessible Design remain a separate built-environment reference under Tools.

The project edit dialog stores the logical project name and source folder association without
moving the underlying evidence files.

Useful project APIs:

```
POST  /api/audits/:id/reaudit
PATCH /api/audits/:id          { "projectName": "...", "agentSourceRoot": "C:\\path" }
POST  /api/system/pick-folder  -> { "path": "C:\\path" } or { "path": null } on cancel
```

### ADA Standards reference service

Open **Tools** and choose **ADA Standards**. The app indexes the U.S. Access Board's official
[ADA Accessibility Standards](https://www.access-board.gov/ada/) into 1,025 searchable
sections across 11 chapters, including the introduction and DOJ/DOT material.

- Search by topic or section number, browse chapters, and open individual provisions.
- Every result carries a citation and a direct link back to the controlling official page.
- The local agent uses the same index for chat references when a question is relevant.
- **Refresh from source** re-imports the official page and updates the local cache.

The ADA Standards govern the **built environment**. They are not the WCAG web-content
standard, and a citation from this service is never presented as a web-conformance claim.

A bundled seed lives at `resources/ada-standards.json`. Refreshes write
`data/ada-standards.json`. To regenerate the seed from the command line:

```powershell
npm run ada:import
```

API endpoints:

```
GET  /api/ada
GET  /api/ada/search?q=ramp%20slope&chapter=a4&limit=20
GET  /api/ada/chapters/a4
GET  /api/ada/sections/ada-405_2
POST /api/ada/refresh
```

---

## Agent and verification

The default mode is **local and deterministic**. It does not send page content to an external
service. It scans the linked source root for supported file types and generates minimal
search/replace patches for rules it can handle safely. Other findings receive a recipe and
code snippet instead of a guessed edit.

Open **Agent** in the sidebar to:

- choose the local engine, the local OpenCode desktop API, or another API model;
- pick a model preset such as **OpenRouter · Free router (auto, $0)** (`openrouter/free`),
  OpenRouter Claude Sonnet (paid), Groq, Ollama, LM Studio or OpenAI, or enter any compatible
  base URL and model;
- keep API keys local to the database. OpenRouter requires a saved OpenRouter API key.
  OpenRouter requests include attribution headers and, for free models, automatically disable
  hidden reasoning (`reasoning: { enabled: false }`) so free models spend their output budget on
  usable content; transient 429/5xx/empty responses are retried. The OpenCode option reuses the
  desktop service on this machine and its current default model, so it stores no key.

Large uploaded HTML files (up to 25 MB in the hosted browser picker) are read by the agent and
by the local engine (32 MB per HTML file and 40 MB total source per audit). Source context sent
to an API model uses targeted excerpts around the selected findings' markup, attributes,
selectors and text for large files, so the model sees the relevant CSS and markup instead of
only the start of the file. Workspace file listings read metadata only and stay fast.

### DAXA workspace

The audit **Agent** tab is a full-width bot surface, not a sidebar. DAXA keeps four tabs:

- **Chat** — ask for triage, a code review, a UX/UI pass or a fix plan. The compact
  **Local / API** switch selects the deterministic local skill library or the configured
  model for that conversation.
- **Workspace** — the linked source folder, file counts, audit snapshot and quick links.
- **Skills** — five specialists: Code surgeon, UX / UI designer, Accessibility engineer,
  Content strategist and Regression guard. Skills shape the chat prompt and patch drafting;
  they never bypass approval, backups or verification.
- **Changes** — every applied proposal as a checkpoint, newest first. Expand **See what
  changed** for the target findings, affected files and before/after patch diff. **Restore to
  before Step N** reverts that step and every later step newest-first; the original backups
  stay on disk.

**Fix everything** drafts all viable automated findings into one proposal, backs up every
touched file, applies the patches, and starts a verification scan. If no safe local patch
exists, the proposal stays in the review queue with recipes and snippets instead. A
guidance-only proposal with a linked source folder can be **Assigned to DAXA** for a re-draft
with the selected skills, or **Accepted** as guidance without changing source files. Guidance
for an audit with no linked source (such as a live URL audit) does not show **Assign to DAXA**;
the card instead explains that a new audit with pasted HTML, an HTML file, or an uploaded
folder is needed for source patches. API fallback warnings are surfaced clearly in the toast
and on the proposal.

The gear icon in the topbar opens **Account settings** for owner name, email, phone, billing
email and local payment reference. It is also linked from the Agent screen. The agent model
configuration and account ownership are intentionally separate.

Project source folders are edited from the project library: use the folder **Edit** action on a
project card (or **Edit project** in the audit header) to change the project name and the local
source folder the agent may read and patch. The bot proposes; **Apply & re-scan** remains a
separate human action.

Every project also gets a project-data folder. Open **Project data** in the audit header (or the
project card menu) to see the folder path, file list, versioned source copies and audit snapshots,
then download the project ZIP or the pasted-source ZIP. Source versions use the original file name
plus a version number (`index.1.html`, `index.2.html`), and each audit run stores a JSON snapshot
with its profile, standard, selected tools, findings and manual-review data. The project ZIP also
contains the audit evidence folders. DAXA receives the linked source path and source content in
chat, so it can answer from the actual file rather than only the finding snippets.

An optional OpenAI-compatible endpoint or the local OpenCode desktop API can be configured in
**Agent**. When no API is configured, DAXA shows a **Configure API** link in the audit Agent
header. The model must return strict JSON patch proposals; it never writes files directly.
Applying is always a separate, confirmed action.

A proposal with medium/low-confidence patches, any targeted finding without a source patch, or
fewer patches than affected instances is marked **review required**. Fix-all will draft it but will
not write it automatically; a human must review it and explicitly confirm the apply action.

Verification is causal: the verification audit must be linked to the proposal, start after the
patch was recorded, cover the same target page routes and viewports, and finish with no failed
page views. A target is resolved only when its rule is absent on the matching page view. The
proposal is **verified** only when every target page view was rescanned, every target is gone, and
no new critical or serious rule appears. A live URL patched through a local preview can at most be
**local-preview verified**; it remains needs-review until the live site is deployed and audited.

Applied proposals form a **project-wide** change history. Any audit in the same project sees the
same step numbers, files, backups, verification links and rollback controls; the source root is
recorded in the change record rather than inferred from the audit that opened the page. Without a
linked source folder, live URL fixes are guidance-only.

When a verification scan finishes, the proposal and the affected findings update automatically.
Findings show **Verifying fix**, **Fixed · verified**, or **Fix needs review**, and the findings
footer reports the number marked verified fixed. The Changes panel also polls while a step is
verifying so its status changes without a manual reload.

---

## Data, reset, and privacy

Everything stays under the project directory:

```
data/
  wcga.db                 SQLite audit data
  audits/<audit-id>/      screenshots, crops and evidence
  projects/<slug-hash>/   project.json, versioned source and audit snapshots
  backups/<proposal-id>/  pre-edit copies of touched source files
  ada-standards.json      refreshed local copy of the ADA Standards index
```

The bundled ADA seed is in `resources/ada-standards.json`. Removing `data/` leaves the
bundled standards snapshot available; the app can refresh it again from the Access Board.

- The server binds to `127.0.0.1` and has no authentication. The landing-page sign-in and
  create-account flows are an email-only local mockup: the session stays in local storage, no email
  is sent, and the profile is **not** an authentication boundary. This is a single-user local tool;
  do not expose it to a network.
- Project names are stored in SQLite and derived from the source URL/path on creation; they can
  be renamed without changing the target.
- Deleting an audit removes its database row and evidence folder. Source files and backups
  are not deleted.
- To reset the workbench, stop the server and remove `data/`.
- Live URL mode rejects loopback, private, link-local, CGNAT, and reserved addresses after DNS
  resolution. To audit a local dev server, use **Local folder** or **HTML file** mode instead.

---

## Architecture

```
Browser (SPA: public/index.html, public/app.js, public/styles.css)
        │  JSON + hash routes
        ▼
Node HTTP server (src/server.js, bound to 127.0.0.1:4747)
        │
        ├── SQLite (src/db.js via node:sqlite)
        ├── audit runner (src/audit.js)
        │     ├── ephemeral loopback static server (src/static-server.js)
        │     ├── Playwright: Chromium primary, Firefox/WebKit optional (src/browser.js)
        │     ├── axe-core, accessibility tree, interaction states, network checks (src/checks.js)
        │     └── evidence capture
        ├── WCAG criteria and coverage (src/wcag.js)
        ├── 41 remediation recipes (src/recipes.js)
        ├── ADA Standards import/search/reference service (src/ada-standards.js)
        ├── deterministic patch engine (src/fix-engine.js)
        ├── approval-gated agent + optional LLM (src/agent.js)
        ├── verification comparison (src/verification.js)
        └── reports (src/report.js)
```

---

## Project map

| Path | Purpose |
|---|---|
| `src/server.js` | HTTP API, report endpoints, static assets, evidence serving |
| `src/audit.js` | Audit job lifecycle, crawling, interaction states, cross-engine validation, finding persistence, progress |
| `src/browser.js` | Chromium/Firefox/WebKit launch, page loading, axe execution, screenshots and markers |
| `src/checks.js` | Accessibility-tree review, interaction discovery, network failures, focus, skip-link, link-text, alt-quality, reflow and typography collection |
| `src/wcag.js` | WCAG criteria, levels, WCAG-EM-style manual review structure, coverage |
| `src/recipes.js` | Remediation library used by findings and the project solution tab |
| `src/ada-standards.js` | Official ADA Standards importer, search index, citations and refresh service |
| `src/fix-engine.js` | Source scanning, patch generation, backups and writes |
| `src/agent.js` | Local/LLM proposal drafting, fix-all, accept/reject/assign, checkpoints, rollback, chat, settings |
| `src/llm-http.js` | OpenAI-compatible/OpenRouter request building, free-model reasoning controls, retries and response parsing |
| `src/source-excerpts.js` | Targeted large-file source context/excerpt builder for LLM prompts |
| `src/agent-skills.js` | Skill definitions, selection normalization and prompt fragments for DAXA |
| `src/project-store.js` | Per-project folders, versioned source copies, audit snapshots and exports |
| `src/zip.js` | Dependency-free ZIP writer for project and source exports |
| `src/folder-picker.js` | Native OS folder picker for local-folder audits |
| `src/verification.js` | Before/after comparison and proposal status |
| `src/report.js` | HTML, JSON, CSV and PDF reports |
| `public/app.js` | SPA: landing, local login, projects, findings, solutions, tools, manual review, DAXA agent, proposals, ADA reference, pages, settings |
| `agent-ui/src/main.jsx` | assistant-ui runtime and the DAXA workspace custom element (`<wcga-agent-chat>`) |
| `agent-ui/src/styles.css` | DAXA mark, chat, workspace, skills and change-history styling |
| `public/agent-ui` | Compiled DAXA bundle loaded by the SPA |
| `fixtures/inaccessible-checkout.html` | Deliberately inaccessible test target |
| `resources/ada-standards.json` | Bundled seed of the official ADA Standards snapshot |
| `scripts/make-fixtures.js` | Fixture helper |
| `scripts/import-ada-standards.mjs` | CLI importer that refreshes and bundles the ADA Standards seed |

---

## Scope and honest limits

- Automated checks are a **floor**. Passing them is not evidence of ADA or WCAG compliance.
- The local sign-in/create-account screens are an email-only mockup gate, not real authentication;
  the server has no account system, email delivery or password protection.
- The typography measurements and vision filters are design-review aids, not clinical or
  conformance tools.
- The manual review record is a workbench, not an automated WCAG-EM audit.
- Heuristic custom checks are marked separately and may need human confirmation.
- Accessibility is about disabled people, not just rule counts. Screen-reader, keyboard,
  magnification, cognitive, and content-quality testing remain human work.
- The built-in API path is optional. The local OpenCode API is verified on this machine; other
  endpoints still require their own key and connection check. The local engine is always
  available.
- This is a local single-user build, not a hardened multi-tenant service.

Reports disclose what was tested, what was not, and how coverage was calculated. They never
print a score or a conformance claim.

---

## Documents

| Doc | What it covers |
|---|---|
| [01 — Project definition](docs/01-project-definition.md) | Problem, users, scope, principles, journeys, success metrics |
| [02 — Research & decisions](docs/02-research-and-decisions.md) | Tool landscape, evidence, WCAG 2.2, legal context, feasibility, ADRs |
| [THESIS.md](THESIS.md) | The product thesis: verified fixes over issue lists |

The implementation is documented directly in the source map above and in the UI’s
**About & method** page.
