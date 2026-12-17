# 01 — Project definition

## 1. One-liner

**WCGA Tool is a local-first accessibility and UX audit workbench.** It screens any website —
live or local — against WCAG 2.2 AA, turns raw scanner output into a prioritized, plain-language
list of problems and solutions, and provides an agent with UX/UI skills that can fix the source
and prove the fix worked.

Working name: **WCGA Tool** · descriptor: *Accessibility & UX audit workbench*

---

## 2. The problem

Accessibility scanners produce too much raw data and too little understanding.

A developer runs Lighthouse or axe, gets a JSON dump of 60 violations with selectors like
`#main > div:nth-child(3) > button`, and still has to answer:

- Which of these actually matter to a user?
- Which are the same bug repeated on 20 pages?
- What exactly do I change in my React component?
- Did my change fix it without breaking something else?
- What do I hand to a client, a boss, or a lawyer that is honest about coverage?

Existing tools each solve one slice:

- **Lighthouse** gives a score, not a work queue, and embeds only a curated subset of axe.
- **axe DevTools / axe-core** gives precise findings, but no source fix, no report, no workflow.
- **Pa11y** is CLI-first and its dashboard is dated; defaults stop at WCAG 2.1.
- **WAVE** is page-at-a-time and visual, but not a project-level remediation tool.
- **Accessibility overlays** inject a widget and do not fix the DOM; the FTC fined accessiBe
  $1M over "fully compliant" claims, and roughly one in four sued sites in 2025 had an overlay.
- **Agencies** deliver PDFs that are stale the day they are written and do not connect to code.

Meanwhile, regulation is tightening: the European Accessibility Act has been enforceable since
28 June 2025, ADA Title II deadlines now run to April 2027/2028 (WCAG 2.1 AA), and WCAG 2.2 is
the current W3C Recommendation. Teams need a repeatable screening and remediation loop, not a
one-off score.

### The gap this product fills

| Gap | WCGA Tool response |
|---|---|
| Live-only scanners | Local folder, single HTML file, dev server, or live URL |
| Findings without fixes | Recipe for every rule + agent-generated diff |
| Fixes without proof | Re-render, re-scan, before/after verification |
| False confidence from scores | Coverage disclosure, "needs review" bucket, manual wizard |
| Page-level noise | Component clustering, cross-page dedupe, "fix once" ranking |
| Developer-only output | Owner summary, developer detail, auditor report in one run |

---

## 3. Assumption and naming

"WCGA" is treated as **WCAG — Web Content Accessibility Guidelines**. This is the only reading
that makes the requested features (screening, audit summary, remediation bot) coherent.

If WCGA is a different acronym (company, client, methodology), the product definition is
unaffected: it is still a WCAG 2.2 AA audit and remediation workbench. Only branding and copy
change.

---

## 4. Who it is for

### Primary personas

| Persona | Context | What they need | What success looks like |
|---|---|---|---|
| **Maya — freelance developer** | Builds small business sites, works in VS Code, no a11y specialist | Audit her local build, understand the top issues, get code she can paste | Fixes the 5 worst issues in under an hour |
| **Tom — agency auditor** | Runs 10–40 page audits for clients, writes reports | Crawl a live site, capture evidence, produce a credible branded report | Client-ready report in 15 minutes; no manual screenshot work |
| **Rosa — site owner / PM** | Non-technical, responsible for compliance | Plain-language summary: what is broken, who is hurt, what it costs to fix | Understands the top 5 risks and can approve a fix plan |
| **Devon — QA / platform lead** | Wants regressions blocked in CI | Repeatable runs, stable fingerprints, JSON/JUnit output | New critical issue fails the build before release |

### Secondary personas

- **Designer** — needs token-level contrast and target-size fixes, not one-off page patches.
- **Content editor** — needs alt-text and link-text guidance inside a CMS.
- **Accessibility champion** — needs a manual checklist and evidence trail to support a statement.

---

## 5. Jobs to be done

1. *"When I finish a page, help me see what a keyboard or screen-reader user would hit before I ship."*
2. *"When I inherit a site, tell me the 10 fixes that remove the most risk, not 400 findings."*
3. *"When I get a finding, show me the exact element, the screenshot, the WCAG rule, and the code change."*
4. *"When I apply a fix, prove it worked and did not create a new problem."*
5. *"When I send a report, be honest about what automation can and cannot check."*
6. *"When the same bug appears in 14 components, fix the component, not 14 pages."*

---

## 6. Product principles

1. **Evidence over scores.** No composite "compliance score". Severity, reach, effort, and
   coverage are shown separately. A page can be 100/100 on automated checks and still be unusable.
2. **Fix the source, not the symptom.** No overlay, no injected toolbar, no "accessibility mode".
   The output is a code change, a design-token change, or a CMS instruction.
3. **Automation is the floor.** Every report states which success criteria were tested
   automatically, which need review, and which were not tested. Manual checks are first-class.
4. **Every finding is actionable.** A finding without an owner, an element, an explanation, and
   a next step is noise and does not ship.
5. **The human approves.** The agent proposes; the user reviews the diff; the server applies it
   with a backup; the verifier re-scans. No silent edits.
6. **Local-first and private.** Source code and screenshots stay on the machine by default.
   LLM use is opt-in, scoped, and can run against a local model.
7. **Accessible by construction.** The tool itself must pass WCAG 2.2 AA with keyboard only and
   at 200% zoom. It would be indefensible otherwise.
8. **Explain once, fix everywhere.** Findings are clustered by component and rule so a design
   system fix closes all instances.

---

## 7. Scope

### 7.1 Version 1 (MVP)

**Targets**
- Live `http(s)` URL, same-origin crawl up to 25 pages (default 10).
- Local folder (static build, `dist/`, `public/`, or a dev-server URL).
- Single HTML file.
- Paste HTML source (quick check without a server).

**Screening**
- Render in Chromium at desktop 1440×900 and mobile 390×844.
- axe-core 4.14.1 with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`,
  `best-practice`; explicitly enable `target-size` (disabled by default upstream).
- Include axe `incomplete` results as "needs review" with element evidence.
- Custom checks: keyboard walk, focus visibility, focus trap, skip link, reflow at 320px,
  text-spacing override, reduced-motion diff, autoplay media, paste-blocked password fields,
  autocomplete tokens, heading outline, landmark coverage, alt-text quality heuristics,
  link/button name quality, target size and spacing, duplicate IDs, language attributes.
- Screenshot per page, plus per-element crops and a numbered overlay.
- Cross-page fingerprinting and component clustering.

**Results**
- Severity counts, coverage panel, top fixes ranked by impact × reach ÷ effort.
- Issue detail: what, who is affected, WCAG SC, evidence, code, recipe, related instances.
- Manual review wizard: guided checks mapped to WCAG 2.2 AA, pass/fail/N/A, notes, evidence.
- Report: owner summary, developer detail, methodology and limitations; export HTML, PDF,
  JSON, CSV, Markdown.
- Fix recipes for every axe rule and every custom check.

**Agent**
- Chat with page/issue context, read-only code inspection, patch proposals, diff review,
  apply-with-approval (local projects only), re-scan verification, undo.
- UX/UI skill pack (13 skills) and project profile (framework, tokens, conventions).
- Provider-agnostic model config; deterministic recipe mode when no model is configured.

**Operations**
- Single-user local server on `127.0.0.1`.
- SQLite persistence; run history; delete run.
- Backups and audit log for every write.

### 7.2 Later (v1.x → v2)

- Auth flows and multi-step process recordings (storage state, scripted journeys).
- PDF and Office document checks; iframe and shadow-DOM deep scanning.
- CI mode: CLI, JSON/JUnit, GitHub Action, PR annotations, baseline/regression gate.
- Scheduled monitoring and trend history for live sites.
- Screen-reader smoke tests via Guidepup (NVDA on Windows, VoiceOver on macOS).
- Design-token linting and Figma token import.
- Source mapping via build source maps and a dev-only `data-wcga-source` plugin.
- Multi-user workspaces, client branding, shareable read-only reports.
- Email template and newsletter auditing.
- Spanish/English UI and report localization.

### 7.3 Explicitly out of scope

- Accessibility overlay widgets, auto-fixing JavaScript injected into the page.
- Legal advice, certification, or a claim of WCAG conformance from automated results.
- Full replacement of manual audits, assistive-technology testing, or user research.
- Native iOS/Android app auditing (web content only).
- Penetration testing, performance/SEO auditing beyond what informs UX.
- Fixing third-party embeds the user cannot change (the tool will flag and explain them).

---

## 8. Core journeys

### Journey A — Maya fixes her local build

1. Opens the app, drops `./dist` (or selects the folder).
2. App detects `index.html`, serves it on a sandboxed port, renders it.
3. Run completes in ~30 seconds: 4 critical, 11 serious, 9 moderate.
4. Overview shows "Top 5 fixes remove 68% of findings".
5. She opens "Icon buttons have no accessible name" → 7 instances, one component.
6. Opens the agent, which reads `src/components/IconButton.tsx`, proposes an `aria-label`
   prop and a lint rule, shows the diff.
7. She clicks **Apply & verify**. Server backs up the file, writes the patch, waits for HMR,
   re-scans, shows 7 fixed / 0 new.
8. She exports a one-page before/after summary for the client.

### Journey B — Tom produces a client report for a live site

1. Enters `https://client.example`, sets 15 pages, mobile + desktop.
2. Crawl runs; findings cluster into 12 components.
3. He completes the manual wizard for the 8 criteria automation cannot check (keyboard,
   focus order, reflow, error identification, etc.), adding notes.
4. Report generator produces a WCAG-EM-aligned report: scope, sample, method, results,
   manual checks, limitations, prioritized remediation plan.
5. Exports PDF with his agency logo; JSON for the client's dev team.

### Journey C — Devon blocks a regression

1. Runs the CLI against the preview URL in CI.
2. Compares fingerprints against the baseline.
3. A new `color-contrast` issue on the checkout button fails the job with a link to the
   issue and the exact selector.
4. The PR gets a comment with the screenshot crop and suggested token fix.

---

## 9. What the user gets (outputs)

| Output | Audience | Contents |
|---|---|---|
| **Run overview** | Everyone | Severity, coverage, top fixes, page thumbnails, trend |
| **Issue workbench** | Developer / designer | Filterable list, evidence, code, recipe, agent |
| **Fix studio** | Developer | Diff, rationale, verification, apply/undo |
| **Manual review** | Auditor | Guided tests, pass/fail/N/A, notes, evidence, progress |
| **Owner summary** | PM / owner | 5 risks in plain language, who is affected, cost/effort |
| **Audit report** | Client / compliance | WCAG-EM-aligned HTML/PDF with methodology and limitations |
| **Machine export** | CI / dev tools | JSON, CSV, Markdown, JUnit (later), EARL (later) |

---

## 10. MVP definition of done

A build is MVP-complete when all of these pass:

1. Audit a live URL and a local folder; both produce issues with screenshots.
2. A 10-page crawl completes in under 5 minutes on a modern laptop.
3. Every axe rule (105) and every custom check has a recipe with a code example.
4. Issue detail shows selector, HTML snippet, WCAG SC, impact, affected users, and fix.
5. Cross-page duplicates collapse into one issue with an instance count.
6. Report exports as standalone HTML (opens offline, no external assets) and PDF.
7. Manual wizard covers all WCAG 2.2 AA criteria, with automation status per criterion.
8. Agent proposes a valid diff for at least the top 10 issue types in the fixture corpus.
9. Apply → re-scan → verified works end-to-end for a local static project, with undo.
10. No write outside the sandbox; every write is backed up and logged.
11. The tool itself has zero critical/serious axe issues, is keyboard-complete, and works at
    200% zoom and 320px width.
12. A fresh user can go from URL to exported report without documentation.

---

## 11. Success metrics

| Metric | Target | How measured |
|---|---|---|
| Time to first finding | < 60 s for one page | Run events |
| Time to client report | < 15 min for 10 pages incl. manual notes | Session timing |
| Recipe coverage | 100% of enabled rules | Rule → recipe table |
| Agent patch acceptance | ≥ 60% of proposed patches applied or copied | Fix events |
| Verified fix rate | ≥ 90% of applied patches pass re-scan | Verification results |
| False-positive rate (sampled) | < 5% of automated findings | Manual QA sample |
| Regression detection | 100% of seeded regressions caught | Fixture suite |
| Tool's own accessibility | 0 critical/serious, keyboard complete | Self-audit in CI |
| Report honesty | 100% of reports include coverage/limitations | Template test |

Counter-metrics (to avoid gaming): number of issues marked "needs review" should not collapse
to zero; report export rate should not be achieved by hiding manual gaps; agent acceptance
should not be driven by applying unverified diffs.

---

## 12. Ethics and non-goals

- **No compliance theater.** The product will not print "WCAG 2.2 AA compliant" based on a scan.
  It prints "screened", "needs manual review", or "evaluation completed" with scope and evidence.
- **No overlay.** Fixing the DOM is the product.
- **No dark patterns in the audit UX.** Severity is not inflated to sell fixes; effort is not
  hidden; coverage is always visible.
- **Privacy by default.** No telemetry, no uploading source without explicit consent, local model
  option, one-click delete.
- **Human dignity in copy.** Issues describe barriers and affected users respectfully; no
  fear-based "lawsuit risk" marketing inside the report.

---

## 13. Terminology used in the product

| Term | Meaning in this product |
|---|---|
| **Screening** | Automated + heuristic pass. Fast, repeatable, incomplete. No conformance claim. |
| **Audit / evaluation** | Screening + representative sampling + manual WCAG-EM checks. Can support a statement. |
| **Finding / issue** | A rule violation or a failed manual check, with evidence. |
| **Instance / node** | One element or occurrence of an issue. |
| **Cluster** | Instances of the same issue in the same component/template. |
| **Recipe** | Deterministic, reviewed fix guidance for a rule. |
| **Patch** | A concrete code change proposed by the agent, expressed as a diff. |
| **Verified** | Target rule passes and no new critical/serious issue after re-scan. |
| **Needs review** | Automation cannot decide; a human must confirm. |
| **Coverage** | Which success criteria were tested, how, and with what confidence. |

---

## 14. Decisions needed from the owner

Recommended defaults are in bold; none block Phase 0.

1. **Acronym:** is WCGA = WCAG? (**yes**)
2. **Local input:** folder path on this machine (**yes**), ZIP upload (later), or both?
3. **Model provider:** OpenAI-compatible endpoint, Anthropic, DeepSeek, Ollama/local?
   (**OpenAI-compatible + Ollama fallback**)
4. **Write access:** may the agent write source files after approval (**yes**), or only
   produce diffs/snippets?
5. **Deployment:** single-user local (**yes**) or multi-user hosted?
6. **Report branding:** white-label/agency logo in v1 or later?
7. **Standard:** WCAG 2.2 AA default (**yes**), 2.1 AA toggle for EN 301 549 / ADA work?
8. **Language:** English UI first (**yes**), Spanish later?
