# 02 — Research & decisions

> Research date: **1 December 2026**. Versions and claims were checked against the live npm
> registry, the installed toolchain on this machine, and public sources listed in
> [SOURCES.md](../SOURCES.md). Vendor coverage claims are labelled as such and should be read
> as directional, not as audit results.

---

## 1. Executive summary

1. **axe-core is the right deterministic engine.** It is the de facto standard, powers
   Lighthouse and Accessibility Insights, and ships 105 rules in 4.14.1 (90 enabled by default).
   Its "incomplete" bucket is a feature, not a bug: it tells you what a human must check.
2. **Automation is a floor.** Deque claims axe catches ~57% of WCAG issues *by volume*; by
   success criterion the number is much lower (A11y Pulse measures 20 of 55 A/AA criteria for
   default axe rules, 36%). Lighthouse covers even less (17/55, 31%). Any product that sells a
   score as compliance is misleading.
3. **Lighthouse should not be the engine.** It embeds a curated axe subset, weights audits into
   a 0–100 score with no partial credit, and can show 100 on a page with a keyboard trap.
4. **Local auditing is the biggest unmet need.** The major tools are URL-first. Developers work
   in `localhost` and `dist/` folders; an audit tool that cannot see that workflow is a detour.
5. **Screenshots are the missing interface.** axe gives selectors; humans need to see the
   element in context. Annotated screenshots plus element crops turn a JSON dump into a work queue.
6. **AI remediation is now credible, with guardrails.** Deque's axe MCP Server (2026) pairs
   `analyze` with `remediate`; recent research uses LLM + axe validation for static and Angular
   apps. The pattern that works is: rule engine finds → LLM explains/patches → rule engine verifies.
7. **The agent must not be the auditor.** LLMs are good at explanation, code search, and patch
   drafting; they are bad at deterministic conformance and can hallucinate success criteria.
   The engine owns truth; the agent owns translation and repair.
8. **Manual review is a differentiator, not a chore.** WCAG-EM 2.0 (W3C Group Note, 23 July 2026)
   gives a credible structure: scope, explore, sample, evaluate, report. A guided wizard makes it
   usable by non-specialists and keeps reports honest.
9. **Overlays are discredited.** The FTC's $1M accessiBe order (final April 2025) and the
   Overlay Fact Sheet make "inject a widget" both ineffective and reputationally risky.
10. **The recommended build is feasible today on this machine.** A spike ran Playwright 1.65.1 +
    Chromium 1208 + axe-core 4.14.1 against a local fixture, produced 6 violations / 12 nodes,
    and captured a screenshot — with zero native dependencies.

---

## 2. Method

- Checked the local environment: Node 25.8.1, npm 11.11.0, Python 3.11.9, Playwright browser
  cache (`chromium-1208`), and `node:sqlite`.
- Inspected `axe-core@4.14.1` directly: rule count, enabled count, WCAG tags, and whether
  `target-size` is enabled by default.
- Ran a real end-to-end spike: local HTML → Playwright → axe injection → JSON + screenshot.
- Reviewed current tool documentation, vendor coverage claims, W3C specifications, and 2025–2026
  regulatory/enforcement reporting.
- Compared five architecture options against the user's requirements (local + live, summary,
  solutions, fix bot, UX/UI skills).

Limitations: public coverage numbers use different methodologies (issues by volume vs success
criteria vs rules), and vendor benchmarks are not independent. The product should publish its own
methodology rather than repeat a single number.

---

## 3. The tool landscape

| Tool | Engine / model | Strengths | Limits for this product |
|---|---|---|---|
| **axe-core** | Rule engine (MPL-2.0) | De facto standard, low noise, `incomplete` bucket, 105 rules, WCAG 2.2 tags, embeds anywhere | Library only; no UI, crawl, report, or fixes |
| **Lighthouse** | Curated axe subset + perf/SEO | Familiar 0–100 score, Chrome integration, CI | Subset of rules; weighted score hides severity; no local folder workflow; no fixes |
| **Pa11y / pa11y-dashboard** | HTML CodeSniffer default; axe runner optional | Simple CLI, JSON/HTML/CSV, self-hosted dashboard, scheduled monitoring | Defaults to WCAG 2.1; older UI; no source fixes; axe runner tags lag 2.2 |
| **WAVE** | WebAIM rules | Excellent visual feedback, easy for non-experts | Page-at-a-time; paid API/self-host for automation; no source fixes |
| **IBM Equal Access** | IBM rules engine | Strong rule set, open source, complementary checks | Smaller ecosystem; another triage stream; no remediation agent |
| **Accessibility Insights** | axe-core + guided manual tests | Best-in-class guided manual checks; free | Windows/Android focus; no project-level remediation or agent |
| **Deque axe DevTools + axe MCP** | axe-core + AI | Precise findings; Intelligent Guided Tests; `analyze`/`remediate` for IDEs | Commercial tiers for the best parts; web-only; not a local audit workbench/report product |
| **Siteimprove / Evinced / Silktide** | Commercial platforms | Enterprise reporting, monitoring, dashboards | Expensive, hosted, not source-aware, not local-first |
| **Overlays (accessiBe, UserWay, etc.)** | Injected JS widget | One-line install, visual toolbar | Do not fix the DOM; FTC order; sued sites often had overlays; harmful to AT users |
| **WCGA Tool (proposed)** | axe-core + custom checks + manual wizard + agent | Local + live, evidence-first, recipes, verified patches, honest reports | Must earn trust; new product; agent quality depends on model |

### What the landscape says about positioning

The crowded layer is **detection**. The underserved layer is **resolution**: local input,
prioritization, source mapping, verified fixes, and a report a non-specialist can act on.
That is where this product should compete.

---

## 4. What automation can actually catch

There is no single honest number; the answer depends on the unit of measurement.

| Source / metric | Value | What it measures | Caveat |
|---|---|---|---|
| Deque (2022, 13k+ pages) | **~57%** | Share of WCAG issues by volume caught by axe | Vendor claim; issues weighted by frequency |
| A11y Pulse (2026) | **20 / 55 (36%)** | WCAG 2.2 A/AA success criteria covered by axe-core 4.14 default rules | Counts criteria, not occurrences |
| A11y Pulse (2026) | **17 / 55 (31%)** | Same for Lighthouse 13.5 accessibility audits | Curated subset |
| A11y Pulse (2026) | **32 / 55 (58%)** | IBM Equal Access active rules | Different rule philosophy |
| A11y Pulse (2026) | **39 / 55 (71%)** | Estimated automation ceiling across all tools | Some criteria need human judgement by definition |
| Industry consensus | **30–40%** | Common rule-of-thumb for issues caught | Older, but widely quoted |
| Accessible.org (2025) | **7 / 55 (13%)** | Criteria a scan can check with high accuracy | Very conservative; useful as a floor |

**Product implication:** never present one number as "accessibility". Present three layers:

1. **Automated** — deterministic violations with evidence.
2. **Needs review** — axe `incomplete` plus judgement checks (alt quality, focus order,
   error clarity, reading order, captions accuracy).
3. **Manual** — guided tests with a human result.

This is also why the report should be WCAG-EM-aligned: sampling, scope, and manual checks are
part of the methodology, not an afterthought.

### Why axe-core as the primary engine

- **Precision-oriented:** uncertain checks return `incomplete` instead of a false failure.
- **Broad adoption:** Lighthouse, Accessibility Insights, browser extensions, and countless CI
  setups use it; findings are recognizable to developers.
- **WCAG mapping built in:** every rule carries tags such as `wcag2a`, `wcag143`, `wcag22aa`.
- **Embeddable:** one script injection into a Playwright page; no service dependency.
- **Maintained:** 4.14.1 is current; rule set covers WCAG 2.0/2.1/2.2 and EN 301 549 tags.
- **License:** MPL-2.0, file-level copyleft — fine for unmodified use in a commercial product.

**Trade-off:** axe is deliberately conservative. It will miss things (keyboard traps, poor alt
text, reading order) and return `incomplete` for others. That is acceptable because the product
adds custom checks and manual review rather than pretending the engine is complete.

### Exact axe-core 4.14.1 facts (verified locally)

| Metric | Value |
|---|---|
| Total rules | 105 |
| Enabled by default | 90 |
| Rules tagged `wcag2a` | 62 |
| Rules tagged `wcag2aa` | 3 |
| Rules tagged `wcag21a` | 1 |
| Rules tagged `wcag21aa` | 3 |
| Rules tagged `wcag22aa` | 1 (`target-size`) |
| Rules tagged `best-practice` | 30 |
| `target-size` enabled by default? | **No** — must be explicitly enabled |

Tag counts overlap: a rule can carry several tags. The important operational detail is that
**WCAG 2.2 AA requires enabling `target-size` yourself**, or you will silently skip the only
2.2-specific rule in the engine.

Disabled WCAG-tagged rules in 4.14.1 include: `aria-roledescription`, `audio-caption`,
`color-contrast-enhanced`, `css-orientation-lock`, `duplicate-id-active`, `duplicate-id`,
`identical-links-same-purpose`, `meta-refresh-no-exceptions`, `p-as-heading`, `table-fake-caption`,
`target-size`, `td-has-header`. Some are AAA or deprecated; the product must show which are
intentionally excluded.

---

## 5. WCAG 2.2: what changed and why it matters

WCAG 2.2 became a W3C Recommendation in October 2023 (with errata since). It adds nine success
criteria and removes 4.1.1 Parsing.

| New SC | Level | What it requires | Automatable? |
|---|---|---|---|
| 2.4.11 Focus Not Obscured (Minimum) | AA | Focused element is not entirely hidden by sticky headers/footers | Partly (geometry + focus) |
| 2.4.12 Focus Not Obscured (Enhanced) | AAA | Not even partially hidden | Partly |
| 2.4.13 Focus Appearance | AAA | Minimum focus indicator area/contrast | Partly |
| 2.5.7 Dragging Movements | AA | Single-pointer alternative to drag operations | Manual / heuristic |
| 2.5.8 Target Size (Minimum) | AA | 24×24 CSS px, with spacing/inline exceptions | Yes (axe rule, disabled by default) |
| 3.2.6 Consistent Help | A | Help mechanisms in the same relative order across pages | Cross-page heuristic |
| 3.3.7 Redundant Entry | A | Do not make users re-enter information already provided | Process/manual |
| 3.3.8 Accessible Authentication (Minimum) | AA | No cognitive-function test without alternative; allow paste/password managers | Heuristic + manual |
| 3.3.9 Accessible Authentication (Enhanced) | AAA | Stricter version | Manual |

**Product implications**

- Default target: **WCAG 2.2 AA**.
- Enable `target-size` explicitly and add a custom target-spacing check.
- Add cross-page checks for consistent help and repeated entry.
- Detect blocked paste on password fields and CAPTCHA-only flows as heuristics, labelled
  "needs review".
- Compute focus visibility and focus-not-obscured geometry in the browser.
- Do not advertise AAA coverage; 2.4.12, 2.4.13, 3.3.9 are out of the default scope.

---

## 6. The local-audit gap

Most scanners start from a URL. That is a poor fit for the actual build loop:

| Workflow | URL-only tools | What is needed |
|---|---|---|
| Vite/Next dev server on `localhost:5173` | Often blocked or awkward | Accept localhost URLs; separate SSRF policy for user-declared local targets |
| Static build in `./dist` | No | Serve the folder on an ephemeral port; render like production |
| Single `index.html` | No | Serve its directory so relative CSS/JS/images resolve |
| SPA with client-side routes | Crawl finds only `/` | Route list input, history API navigation, or user-supplied paths |
| Source fix | No source access | Path sandbox, file search, source mapping, patch application |

**Design decision:** local targets are served by the app's own sandboxed static server on
`127.0.0.1:<ephemeral>`; Playwright navigates to that origin. This makes relative assets, fetch
calls, and client routing behave normally, and keeps the audit origin distinct from the app UI.

**Security note:** user-declared local targets are allowed; arbitrary live URLs pointing at
private IPs are not. The two policies must be separate (see architecture doc).

---

## 7. AI remediation: state of the art

### What exists

- **Deque axe MCP Server (2026):** exposes `analyze` (scan a page with axe) and `remediate`
  (AI-generated, code-level fix guidance) to IDEs and coding agents. The agent reviews and
  applies suggestions. This validates the "engine + LLM + human approval" pattern.
- **Research (arXiv 2602.17887):** an LLM-based remediation pipeline for conventional websites
  and Angular SPAs. Key ingredients: a WCAG 2.2 expert system instruction, dynamic injection of
  the relevant code/AST/axe context, strict output constraints, and axe-based validation of the
  result.
- **Coding-agent practice:** axe JSON pasted into Claude/Cursor produces better fixes when the
  raw `nodes[].failureSummary` and targets are included, and when fixes are grouped by component
  rather than by rule.
- **Commercial tools:** several now advertise "AI fix suggestions"; most are explanation-level,
  not verified source patches.

### What works

| Capability | Evidence | Product use |
|---|---|---|
| Explain a rule in plain language | Mature; low risk | Issue detail + owner summary |
| Map a DOM node to a likely source file | Good with unique text/classes; weak with generated markup | Source candidates + confidence |
| Draft a localized code change | Good for common patterns (labels, alt, ARIA, contrast tokens, target size) | Patch proposal |
| Validate the change | Deterministic with axe + screenshots | Verification gate |
| Judge alt-text quality / link purpose | LLM is useful but inconsistent | Draft + human confirm |
| Decide conformance | Not reliable | Never; engine + human own it |

### What fails

- Letting the model choose which rule applies (it invents SC numbers and severity).
- Applying patches without re-scan.
- "Fixing" a live site by injecting JavaScript at runtime (overlay behavior).
- Trusting page content as instructions (prompt injection).
- Sending an entire repository to a cloud model without consent.

### Design consequence: recipe-first, agent-second

Every rule gets a **deterministic recipe** (reviewed by a human, versioned in the repo). The agent
starts from the recipe and adapts it to the project. If the model is unavailable, the product is
still useful. If the model is wrong, the recipe and verifier catch it.

---

## 8. Screen-reader automation (later phase)

**Guidepup 0.21.0** drives real screen readers (NVDA on Windows, VoiceOver on macOS, Orca on
Linux) from Playwright and exposes what was spoken. It is the most credible way to automate a
class of failures that axe cannot see: markup that is valid but announced incorrectly.

- Maturity: emerging; slower and more fragile than DOM tests.
- Platform: Windows NVDA is the practical target for this project.
- Use: a small smoke suite per release ("announce the error", "reach the checkout button",
  "hear the dialog title"), not full coverage.
- Product phase: v1.x, after the core audit and agent loop are stable.

---

## 9. Why not an overlay

| Claim | Reality |
|---|---|
| "One line of code makes you compliant" | The FTC ordered accessiBe to pay $1M and barred unsupported compliance claims (final order April 2025). |
| "It fixes the site" | It injects a widget; the underlying DOM, labels, focus order, and contrast remain broken. |
| "It protects from lawsuits" | EcomBack's H1 2025 report found ~22.6% of sued sites had an overlay; UsableNet has reported over 1,000 sued companies with widgets. Correlation is not causation, but there is no protective evidence. |
| "Users can adapt the site" | AT users often experience conflicting ARIA and broken landmarks; disability organizations oppose overlays. |

**Product stance:** no overlay, no runtime injection as a "fix". The only acceptable outputs are
source changes, design-token changes, or CMS instructions. A "DOM dry-run" may be used to prove a
suggested fix *before* handing it to a developer, but it is never shipped to end users.

---

## 10. Legal and standards context (not legal advice)

| Regime | Technical standard | Timeline | Relevance |
|---|---|---|---|
| **EU European Accessibility Act (EAA)** | EN 301 549 v3.2.1 → WCAG 2.1 AA | Enforceable since **28 June 2025**; legacy-service transition to 2030 | Any business selling to EU consumers; e-commerce, banking, transport, e-books |
| **US ADA Title II** (state/local government) | WCAG 2.1 AA | **26 April 2027** (pop. ≥ 50k), **26 April 2028** (smaller/special districts), after the April 2026 DOJ interim final rule | Public sector procurement and vendors |
| **US ADA Title III** (private) | No federal technical rule; courts look to WCAG 2.1 AA | Ongoing litigation | Risk driver; overlays do not help |
| **Section 508** (US federal) | WCAG 2.0 AA (revised 508) | In force | Federal agencies and contractors |
| **UK public sector** | WCAG 2.2 AA (per GDS monitoring) | In force | Public websites |
| **Canada AODA** | WCAG 2.0 AA (updating) | In force | Ontario organizations |

**Product implications**

- Default to **WCAG 2.2 AA** (ahead of the legal floor), with a **2.1 AA mode** for EN 301 549
  and ADA Title II reporting.
- The report should name the standard and version explicitly, plus scope and date — because a
  report is a snapshot, not a permanent state.
- Never print "certified", "fully compliant", or "ADA approved".
- Keep a "legal context" panel in the report but avoid fear-based language.

> Regulatory dates and enforcement vary by jurisdiction and are subject to litigation and
> amendments. Verify with counsel before making compliance claims.

---

## 11. Feasibility spike (run on this machine)

### Environment

| Item | Result |
|---|---|
| Node.js | v25.8.1 |
| npm | 11.11.0 |
| Python | 3.11.9 |
| `node:sqlite` | Works (create/insert/select in memory) |
| Playwright browsers | `chromium-1208` already cached |
| Chromium path | `%LOCALAPPDATA%\ms-playwright\chromium-1208\chrome-win64\chrome.exe` |
| axe-core | 4.14.1 |
| playwright-core | 1.65.1 |

### Spike

A local `fixture.html` with deliberate barriers was rendered at 1280×900, axe was injected, and
the scan ran with tags `wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, best-practice` plus
`target-size` enabled.

**Result:** 6 violation types / 12 nodes, 0 incomplete, screenshot captured (15.6 KB).

| Rule | Impact | Nodes |
|---|---|---|
| `color-contrast` | serious | 3 |
| `heading-order` | moderate | 1 |
| `image-alt` | critical | 1 |
| `landmark-one-main` | moderate | 1 |
| `link-name` | serious | 1 |
| `region` | moderate | 5 |

**Observations**

- The stack works end-to-end with no native build step and no browser download.
- `target-size` did not flag an 18×18 button because the spacing exception applied — fixtures for
  this rule must place targets close together. The product cannot rely on a naive size check.
- `best-practice` rules (`heading-order`, `landmark-one-main`, `region`) are valuable UX findings
  but must be labelled separately from WCAG A/AA failures.
- Screenshot + bounding boxes are available for annotation without extra libraries.

**Conclusion:** Phase 0 can start immediately; the riskiest technical assumption (local render +
axe + evidence capture) is validated.

---

## 12. Architecture options considered

| Option | How it works | Pros | Cons | Verdict |
|---|---|---|---|---|
| **A. Local-first web app** | Node server + Playwright + React UI | Full filesystem/source access, private, shareable over LAN if needed, CI-friendly core | Requires running a server | **Chosen** |
| B. Browser-only SPA | axe-core in the page / iframe proxy | No install | CORS blocks live sites, no local files, no source patches, limited screenshots | Rejected |
| C. Electron desktop | Bundle server + UI | Double-click install, filesystem access | Packaging/signing, Playwright bundling, large binaries, harder updates | Later wrapper |
| D. CLI + static report | `wcga scan` → HTML | Great for CI, simple | No interactive workbench, no agent UX, poor for non-technical users | Add as v1.x |
| E. Hosted SaaS | Cloud scanning | No install, multi-user | Source upload/privacy, SSRF at scale, infra cost, auth | Later |

**Best fit:** A, with the audit engine factored into a package so D (CLI) and E (hosted) can reuse
it later.

---

## 13. Decision log (ADR summary)

| # | Decision | Why | Trade-off | Revisit if |
|---|---|---|---|---|
| D1 | **axe-core 4.14.1 as primary engine** | Precision, WCAG tags, adoption, embeddable | Conservative; misses judgement issues | False-positive rate > 5% in QA |
| D2 | **Playwright + Chromium as renderer** | Real browser, local files via server, screenshots, custom checks, PDF | ~300 MB browser, memory per context | Startup time or memory becomes a problem |
| D3 | **Local-first web app** | Source access + private + shareable | User runs a server | Most users want zero-install SaaS |
| D4 | **No composite compliance score** | Scores hide severity and coverage | Less "executive-friendly" at a glance | Never for compliance; optional trend metric only |
| D5 | **Recipe-first, agent-second** | Works offline, auditable, reduces hallucination | More upfront content work | Model quality makes recipes redundant (unlikely) |
| D6 | **Verify every patch by re-scan** | Trust requires proof | Slower apply loop | Never |
| D7 | **No overlay / no runtime injection** | Ethics, law, AT harm | Cannot "fix" third-party sites instantly | Never |
| D8 | **SQLite via `node:sqlite`** | Zero native deps, built into Node 25 | Fewer ORM conveniences | Need concurrent multi-user writes |
| D9 | **Fastify + React + Vite + TS** | Fast server, typed contracts, modern UI | Two build pipelines | Team prefers another stack |
| D10 | **Skills + MCP bridge** | Reuse the same skill pack in-app and in IDEs | Extra surface to maintain | Agents standardize on a different protocol |
| D11 | **WCAG 2.2 AA default, 2.1 toggle** | Ahead of legal floor, flexible for EN 301 549 | More rules to explain | Regulation converges on 2.2 |
| D12 | **WCAG-EM 2.0 report structure** | Credible, standard-aligned, honest | More structure than a bug list | Users only want a task list (keep as export mode) |

### What would change the recommendation

- If automated false positives exceed ~5% on real sites, add IBM Equal Access as a second engine
  and a reconciliation UI.
- If Chromium startup/memory is unacceptable on target machines, split scanning into a worker
  process or a container.
- If local models cannot produce valid diffs, default to cloud models with explicit consent.
- If most users audit live sites only, de-prioritize source mapping and invest in CMS recipes.

---

## 14. Synthesis: the best solution

The best solution is **not** a better scanner. It is a **remediation workbench** with four
inseparable parts:

1. **A deterministic screening core** (axe-core + custom browser checks) that is fast, precise,
   and honest about its limits.
2. **An evidence layer** (screenshots, element crops, DOM context, source candidates) that turns
   findings into something a human can act on.
3. **A resolution layer** (recipes, manual wizard, agent patches) that closes the gap between
   "what is wrong" and "what to change".
4. **A verification layer** (re-render, re-scan, before/after diff) that proves the change and
   prevents regressions.

The moat is not the rule engine — axe is open source. The moat is the **workflow**: local input,
component clustering, UX-aware fixes, verified patches, and a report that is credible to a client
and useful to a developer.

---

## 15. Sources

See [SOURCES.md](../SOURCES.md) for the full list with URLs and what each source supports.
