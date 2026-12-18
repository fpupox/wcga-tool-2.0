# The WCAG Tool Thesis

**Detection is no longer the bottleneck. Remediation is.**

Accessibility tools have become very good at telling teams what is broken. They are still bad at helping teams fix it. That gap — between a finding and a verified source change — is where the next useful product lives.

## The one-sentence version

> **WCAG Tool is a local-first accessibility remediation workbench: it audits live or local interfaces against ADA-relevant WCAG criteria, ties every finding to evidence and a plain-language solution, and hands the work to an approval-gated agent that patches the source and proves the fix with a re-scan.**

Not another scanner. Not a score. Not an overlay. A closed loop from problem to verified fix.

## The problem: audit theater

Most accessibility work ends in a list.

A team runs a scan, gets 40–400 issues, exports a PDF, and schedules a meeting. The report names rules. It rarely names the file, the component, the design token, or the person who should change it. Developers receive screenshots without context. Designers receive contrast failures without the token that caused them. Content teams receive alt-text errors without knowing what the image is supposed to communicate. The audit becomes a document that proves diligence without producing change.

The consequences are predictable:

- **Findings do not become fixes.** Issues are re-discovered in the next audit and copied into the next report.
- **Fixes are unverified.** A developer changes a color, closes the ticket, and nobody re-runs the rule against the rendered page.
- **Coverage is hidden.** A clean automated scan is treated as proof of accessibility when it only proves that a subset of machine-detectable rules passed.
- **Manual work is unstructured.** Keyboard, screen-reader, cognitive, and content checks live in someone's memory or a spreadsheet.
- **Legal risk remains.** Organizations accumulate reports that document problems without demonstrating remediation.

Overlays make this worse: they paper over symptoms in the browser, do not repair the DOM, do not survive assistive technology consistently, and create a false sense of completion. The source is still inaccessible.

## The insight

The scarce resource is not detection. Open-source axe-core is excellent, Playwright renders the real web, and browser DevTools are free. The scarce resource is **safe, accountable remediation throughput**.

That changes what the product should optimize:

- The unit of value is not an **issue**. It is a **verified fix**.
- The primary artifact is not a **score**. It is a **patch with evidence and a re-scan**.
- The primary user is not a compliance officer collecting a PDF. It is the person who can change the source.
- The primary moment is not the scan. It is the loop: **find → understand → fix → verify → report**.

Once you accept that, the product category changes. You are no longer competing with scanners on rule counts. You are competing with the manual remediation workflow: tickets, screenshots, Slack threads, developer guesswork, and re-audits.

## Why now

Three shifts make this possible and timely.

**1. The detection layer is mature and free.** axe-core 4.14.1 exposes 105 rules covering WCAG 2.0, 2.1 and 2.2 A/AA. Playwright renders authenticated pages, local builds, and SPAs with a real Chromium. The hard part of scanning is now integration, not invention.

**2. Code agents can propose real source changes.** LLMs are useful at reading a component, locating an element, and drafting a patch. They are not trustworthy as autonomous accessibility engineers. But with source context, a constrained patch format, human approval, backups, and a verification scan, they become useful in a way that a chat window is not.

**3. The legal and organizational tailwind is real.** ADA Title II rules point public entities toward WCAG 2.1 AA; the European Accessibility Act raises the same expectations for many products and services; ADA Title III litigation continues to use WCAG as a reference point. Organizations do not need another score. They need a defensible record of what was found, what was changed, and what still requires human judgement. *(Not legal advice.)*

The market does not need a better dashboard. It needs a shorter distance between an audit and a merged pull request.

## The product thesis

WCAG Tool is a single-user, local-first web application bound to `127.0.0.1`. The user points it at one of three things:

1. a live URL,
2. a local folder or build output,
3. a single HTML file or pasted markup.

The workbench then runs a four-layer review:

**Layer 1 — Automated evidence.** Playwright renders the page in Chromium. axe-core runs with WCAG 2.2 A/AA tags, plus explicit enablement of WCAG 2.2 checks that are off by default, such as `target-size`. Custom checks add what axe does not cover well: reflow at 320 CSS px, detectable focus indicators, skip links, generic link text, suspicious alt text, autoplaying media, and other high-risk heuristics.

**Layer 2 — Every problem, not just violations.** The tool separates confirmed violations, axe "needs review" items, and custom heuristics. It does not collapse them into one number. Each finding carries a selector, the offending HTML, a screenshot with numbered pins, a cropped evidence image, the relevant WCAG success criterion, severity, reach across pages, and estimated remediation effort.

**Layer 3 — Solutions tied to the finding.** A recipe library explains the issue in plain language: who it affects, how to verify it, how to fix it, and copy-ready code. The recipe is not a generic help link. It is attached to the exact finding and the exact element. Manual WCAG-EM-style checks cover the judgement calls automation cannot make.

**Layer 4 — A fix agent with approval and proof.** The agent reads the finding, the source tree, and the relevant component. It proposes a constrained patch: file, exact search string, replacement, explanation, confidence, and warnings. Nothing is written without approval. Every touched file is backed up. After applying, the tool re-renders and re-scans the target. A fix is only "verified" when the targeted issue disappears and no new critical or serious issue appears. Otherwise it stays "needs review."

The output is a standalone report that states its scope: what was scanned, what was automated, what passed automated checks, what needs human review, what was fixed, and what remains. It never claims compliance from a scan.

## The agent thesis

Most "AI accessibility" fails because it treats the model as an oracle. WCAG Tool treats it as a junior engineer with a checklist, a supervisor, and a test suite.

That means:

- **Skills over vibes.** The agent works from accessibility-specific playbooks: semantics, forms, focus, contrast tokens, targets, motion, media and alt text, ARIA patterns, microcopy, reflow, and design-system remediation.
- **Source over pixels.** It edits HTML, CSS, and component source — not the live DOM, not an overlay, not a browser extension.
- **Diffs over prose.** Every proposal is a reviewable patch with a before and after.
- **Approval over autonomy.** No silent edits. No batch writes without a human decision.
- **Verification over confidence.** The model's explanation is not proof. The re-scan is the proof.
- **Honesty over coverage theater.** Unsupported or ambiguous fixes remain recommendations. The agent says "I can't safely patch this" when that is the correct answer.
- **Local by default.** Source and audit data stay on the machine. An LLM is optional and explicitly configured; the deterministic recipe engine works without one.

This is also the moat. A scanner can copy axe. A generic coding agent can edit a file. Neither builds the audit context, the accessibility skill pack, the approval boundary, the backup trail, and the verification loop as one product.

## What WCAG Tool is not

- **Not a compliance certificate.** Automation cannot establish ADA or WCAG conformance. The product says so everywhere.
- **Not a score.** A single number hides a keyboard trap behind a green ring. The tool reports severity, reach, effort, and coverage separately.
- **Not an overlay.** It does not inject a widget that "fixes" accessibility at runtime.
- **Not a general-purpose chatbot.** The agent is scoped to accessibility remediation and constrained by evidence.
- **Not an enterprise crawler.** Version 1 is a focused, local workbench for one user, one target, and a small set of pages. Scale can come later.
- **Not a replacement for disabled users.** Manual testing with keyboard and assistive technology remains the ground truth.

## Who it is for

**Primary: the accessibility-minded builder.** A front-end developer, designer, or small agency who owns a site and needs to move from "we have issues" to "we shipped fixes" without buying an enterprise platform.

**Secondary: the fractional auditor.** A consultant who needs evidence-rich reports, a repeatable manual-review method, and a credible scope statement for clients.

**Tertiary: the accountable organization.** A public-sector or regulated team that needs a local record of findings, remediation, and residual risk — without sending source code to a SaaS scanner by default.

## Why it wins

| The alternative | What it gives you | What it leaves out |
|---|---|---|
| Lighthouse / axe DevTools / WAVE | Fast detection | No source patches, no approval trail, no verification loop |
| Manual audit + spreadsheet | Judgement and context | Slow, inconsistent, hard to re-run, evidence scattered |
| Overlay vendors | A checkbox and a widget | Real DOM fixes, AT compatibility, durable remediation |
| Generic AI coding agent | Code changes | Accessibility context, evidence, scope, verification, guardrails |
| Enterprise accessibility platforms | Workflow and reporting | Local-first source remediation, agentic fixes, independent developer workflow |

The defensible position is the **closed remediation loop**: audit evidence in, verified source change out.

## Risks, stated plainly

**False confidence.** Automated checks cover only part of WCAG. Mitigation: separate automated, needs-review, and manual layers; publish coverage; never claim compliance.

**Bad AI patches.** Models can invent markup, break layout, or "fix" the wrong element. Mitigation: constrained patches, exact-match application, diffs, backups, human approval, and a re-scan that checks for regressions.

**Legal overreach.** A clean report is not a legal shield. Mitigation: precise language, methodology disclosure, dates, scope, and a standing disclaimer.

**Scope creep.** Auditing authenticated apps, SPAs, multi-page crawls, and design systems can expand forever. Mitigation: win the single-target loop first; add breadth only after the fix loop is trusted.

**Trust.** Users will not let an agent edit source if it feels magical or reckless. Mitigation: local-first defaults, visible diffs, explicit approvals, and "verified" as a test result rather than a marketing badge.

## Proof that the core is feasible

A local spike already rendered a fixture in Chromium 1208 with Playwright 1.65.1, injected axe-core 4.14.1, produced 6 violation types across 12 nodes, and captured an annotated screenshot. The technical risks are integration risks, not research risks.

The unresolved risk is product risk: whether the remediation loop is fast and trustworthy enough that people prefer it to a ticket and a screenshot. That is the thing to test.

## What success looks like

The thesis is validated when users stop asking "how many issues did we have?" and start asking "how many fixes were verified?"

Useful measures:

- Time from first scan to first approved, verified fix.
- Percentage of automated findings with an accepted patch.
- Percentage of applied patches that pass re-scan without new critical/serious regressions.
- Percentage of audits with completed manual review.
- Repeat audits where previously fixed rules stay fixed.
- Reports downloaded and actually used with clients or engineering teams.

## The decision

Build the remediation loop, not another scanner.

The first version should be narrow enough to trust: live URL, local folder, single HTML; WCAG 2.2 AA with a 2.1 AA ADA baseline; evidence-rich findings; recipe-backed solutions; a manual review layer; and an approval-gated agent that patches local source and proves the result with a re-scan.

If that loop works, WCAG Tool is not a better audit tool. It is the missing step between an accessibility report and an accessible product.
