import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLocalProposal } from '../src/fix-engine.js';
import { proposalReview } from '../src/agent.js';

function tempSite(html) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wcga-fix-engine-'));
  fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');
  return dir;
}

function applyPatchText(content, patches) {
  let output = content;
  for (const patch of patches) {
    const first = output.indexOf(patch.search);
    assert.ok(first >= 0, `patch search not found: ${patch.search.slice(0, 80)}`);
    assert.equal(output.indexOf(patch.search, first + patch.search.length), -1, 'patch search must be unique');
    output = output.slice(0, first) + patch.replace + output.slice(first + patch.search.length);
  }
  return output;
}

function pagesFor(viewports) {
  return viewports.map((viewport) => ({
    id: `page_${viewport}`,
    url: 'http://127.0.0.1:4321/index.html',
    route: '/index.html',
    viewport,
    title: 'Shop',
  }));
}

function selectedContrastNodes() {
  const nodes = [];
  for (let index = 1; index <= 10; index += 1) {
    nodes.push({
      selector: `.product-card:nth-child(${index}) > sale-price.text-subdued`,
      html: `<sale-price class="text-sm text-subdued"><span class="sr-only">Sale price</span>$${index}88.00 USD</sale-price>`,
    });
  }
  nodes.push({
    selector: '.prose.text-subdued > p',
    html: '<p>Final sale items cannot be returned.</p>',
  });
  nodes.push({
    selector: 'button.button > button-content[up-text="Subscribe"]',
    html: '<button-content class="button__content" up-text="Subscribe">Subscribe</button-content>',
  });
  nodes.push({
    selector: '#omnisend-form-abc-action-def',
    html: '<button id="omnisend-form-abc-action-def" class="omnisend-form-abc-action-def" type="submit">Subscribe</button>',
  });
  return nodes;
}

test('color-contrast dedupes viewports, repairs the shared token, and derives passing button colors', () => {
  const html = `<!doctype html><html><head>
<style>
.text-sm{font-size:.875rem}
.text-subdued{color:rgb(var(--text-color)/.6)}
.button{--button-background:var(--button-background-primary);--button-text-color:var(--button-text-primary);background:rgb(var(--button-background));color:rgb(var(--button-text-color));padding:1rem}
.button__content{display:inline-block}
.color-scheme-1{--button-background-primary:239 64 35;--button-text-primary:255 255 255}
.color-scheme-2{--button-background-primary:35 31 32;--button-text-primary:255 255 255}
#omnisend-form-abc-action-def.omnisend-form-abc-action-def{color:#ffffff;background-color:#EF4023;border:0}
</style></head><body><div class="color-scheme-1" style="--text-color:35 31 32">
<button type=submit class=button><button-content class=button__content up-text=Subscribe>Subscribe</button-content></button>
<button id=omnisend-form-abc-action-def class="omnisend-form-abc-action-def" type=submit>Subscribe</button>
</div></body></html>`;
  const sourceRoot = tempSite(html);
  const viewports = ['desktop', 'tablet', 'mobile'];
  const findings = viewports.map((viewport) => ({
    id: `finding_contrast_${viewport}`,
    page_id: `page_${viewport}`,
    rule_id: 'color-contrast',
    severity: 'serious',
    title: 'Elements must meet minimum color contrast ratio thresholds',
    nodes: selectedContrastNodes(),
  }));
  const proposal = buildLocalProposal({
    audit: { id: 'audit_test' },
    findings,
    pages: pagesFor(viewports),
    selectedFindingIds: findings.map((finding) => finding.id),
    sourceRoot,
  });

  assert.equal(proposal.patches.length, 2, 'one shared token patch plus one residual override block');
  const tokenPatch = proposal.patches.find((patch) => patch.search.includes('.text-subdued{'));
  assert.ok(tokenPatch);
  assert.equal(tokenPatch.search, '.text-subdued{color:rgb(var(--text-color)/.6)}');
  assert.equal(tokenPatch.replace, '.text-subdued{color:rgb(var(--text-color))}');
  assert.equal(tokenPatch.coversNodes, 11);

  const stylePatch = proposal.patches.find((patch) => patch.search === '</head>');
  assert.ok(stylePatch);
  assert.match(stylePatch.replace, /button\.button > button-content\[up-text="Subscribe"\] \{\s*color: #000000 !important;/);
  assert.match(stylePatch.replace, /#omnisend-form-abc-action-def \{\s*color: #000000 !important;/);
  assert.equal(stylePatch.coversNodes, 2);
  for (const patch of proposal.patches) {
    assert.deepEqual(
      [...patch.coversFindingIds].sort(),
      findings.map((finding) => finding.id).sort(),
      'one deduped edit must cover the same finding in every selected viewport',
    );
  }

  const patched = applyPatchText(html, proposal.patches);
  assert.match(patched, /\.text-subdued\{color:rgb\(var\(--text-color\)\)\}/);
  assert.equal((patched.match(/data-wcga-fix="contrast-overrides"/g) || []).length, 1);

  const review = proposalReview({
    targets: findings.map((finding) => ({ findingId: finding.id, nodeCount: finding.nodes.length })),
    patches: proposal.patches,
  });
  assert.equal(review.uncovered, 0);
  assert.equal(review.partial, 0);
  assert.ok(!review.reasons.join(' ').includes('fewer patches'));
  assert.ok(review.required, 'medium-confidence token change still requires explicit review');
});

test('global local proposal covers review-layer contrast and focus findings too', () => {
  const html = '<!doctype html><html><head></head><body><a class="link-reversed">MEN</a><shopify-account>Login</shopify-account></body></html>';
  const sourceRoot = tempSite(html);
  const findings = [
    {
      id: 'finding_review_contrast_desktop', page_id: 'page_desktop', rule_id: 'color-contrast', severity: 'review', layer: 'review',
      title: 'Elements must meet minimum color contrast ratio thresholds',
      nodes: [
        { selector: '.link-reversed', html: '<a class="link-reversed">MEN</a>' },
        { selector: 'strong', html: '<strong>EARLY ACCESS</strong>' },
      ],
    },
    {
      id: 'finding_review_contrast_tablet', page_id: 'page_tablet', rule_id: 'color-contrast', severity: 'review', layer: 'review',
      title: 'Elements must meet minimum color contrast ratio thresholds',
      nodes: [{ selector: '.link-reversed', html: '<a class="link-reversed">MEN</a>' }],
    },
    {
      id: 'finding_focus', page_id: 'page_desktop', rule_id: 'custom-focus-visible', severity: 'review', layer: 'custom',
      title: 'Some controls may not show keyboard focus',
      nodes: [{ selector: 'shopify-account', html: '<shopify-account>Login</shopify-account>' }],
    },
  ];
  const proposal = buildLocalProposal({
    audit: { id: 'audit_test' },
    findings,
    pages: pagesFor(['desktop', 'tablet']),
    selectedFindingIds: findings.map((finding) => finding.id),
    sourceRoot,
  });
  assert.equal(proposal.patches.length, 2);
  const contrastPatch = proposal.patches.find((patch) => patch.ruleId === 'color-contrast');
  assert.ok(contrastPatch);
  assert.equal(contrastPatch.confidence, 'low');
  assert.deepEqual([...contrastPatch.coversFindingIds].sort(), ['finding_review_contrast_desktop', 'finding_review_contrast_tablet']);
  assert.match(contrastPatch.replace, /\.link-reversed \{\s*color: #000000 !important;\s*background-color: #ffffff !important;/);
  assert.match(contrastPatch.replace, /strong \{\s*color: #000000 !important;/);
  const focusPatch = proposal.patches.find((patch) => patch.ruleId === 'custom-focus-visible');
  assert.ok(focusPatch);
  assert.match(focusPatch.replace, /:focus,\s*:focus-visible \{\s*outline: 3px solid #1a5cff !important;/);
  const review = proposalReview({
    targets: proposal.targets,
    patches: proposal.patches,
  });
  assert.equal(review.uncovered, 0);
  assert.equal(review.partial, 0);
  const patched = applyPatchText(html, proposal.patches);
  assert.match(patched, /data-wcga-fix="contrast-review"/);
  assert.match(patched, /data-wcga-fix="focus-visible"/);
});

test('label-content-name-mismatch removes the contradicting aria-label from the real source markup', () => {
  const html = `<!doctype html><html><head><style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}</style></head><body>
<aside class=nfd-us-duties-banner><button type=button class=nfd-us-duties-banner__button aria-controls=nfd-us-duties-modal aria-expanded=false aria-label="Learn more about U.S. duties and tariffs coverage">
<span class=nfd-us-duties-banner__desktop>U.S. CUSTOMERS: DUTIES &amp; TARIFFS ARE COVERED ON YOUR ORDER — LEARN MORE*</span>
<span class=sr-only>Learn more about U.S. duties and tariffs coverage</span>
</button></aside></body></html>`;
  const sourceRoot = tempSite(html);
  const findings = ['desktop', 'tablet'].map((viewport) => ({
    id: `finding_label_${viewport}`,
    page_id: `page_${viewport}`,
    rule_id: 'label-content-name-mismatch',
    severity: 'serious',
    title: 'Elements must have their visible text as part of their accessible name',
    nodes: [{
      selector: '.nfd-us-duties-banner__button',
      html: '<button type="button" class="nfd-us-duties-banner__button" aria-controls="nfd-us-duties-modal" aria-expanded="false" aria-label="Learn more about U.S. duties and tariffs coverage">',
    }],
  }));
  const proposal = buildLocalProposal({
    audit: { id: 'audit_test' },
    findings,
    pages: pagesFor(['desktop', 'tablet']),
    selectedFindingIds: findings.map((finding) => finding.id),
    sourceRoot,
  });
  assert.equal(proposal.patches.length, 1);
  const patch = proposal.patches[0];
  assert.match(patch.search, /^<button type=button class=nfd-us-duties-banner__button/);
  assert.match(patch.replace, /^<button type=button class=nfd-us-duties-banner__button/);
  assert.ok(!patch.replace.includes('aria-label'));
  assert.deepEqual([...patch.coversFindingIds].sort(), findings.map((finding) => finding.id).sort());
  const patched = applyPatchText(html, proposal.patches);
  assert.match(patched, /<span class=sr-only>Learn more about U\.S\. duties and tariffs coverage<\/span>/);
  assert.match(patched, /LEARN MORE\*<\/span>/);
});

test('image-redundant-alt empties the duplicate logo alt once across viewports', () => {
  const html = `<!doctype html><html><head><style>
.header__logo-image{width:120px;height:auto}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
</style></head><body>
<a href=https://nakedandfamousdenim.com/ class=header__logo><span class=sr-only>Naked &amp; Famous Denim</span><img alt="Naked &amp; Famous Denim" srcset="data:image/webp;base64,AAAA" class="header__logo-image"></a>
</body></html>`;
  const sourceRoot = tempSite(html);
  const viewports = ['desktop', 'tablet', 'mobile'];
  const findings = viewports.map((viewport) => ({
    id: `finding_alt_${viewport}`,
    page_id: `page_${viewport}`,
    rule_id: 'image-redundant-alt',
    severity: 'minor',
    title: 'Ensure images are not redundant',
    nodes: [{
      selector: 'a.header__logo > img.header__logo-image',
      html: '<img alt="Naked & Famous Denim" srcset="data:image/webp;base64,AAAA" class="header__logo-image">',
    }],
  }));
  const proposal = buildLocalProposal({
    audit: { id: 'audit_test' },
    findings,
    pages: pagesFor(viewports),
    selectedFindingIds: findings.map((finding) => finding.id),
    sourceRoot,
  });

  assert.equal(proposal.patches.length, 1);
  const patch = proposal.patches[0];
  assert.equal(patch.file, 'index.html');
  assert.equal(patch.search, 'alt="Naked &amp; Famous Denim"');
  assert.equal(patch.replace, 'alt=""');
  assert.deepEqual(
    [...patch.coversFindingIds].sort(),
    findings.map((finding) => finding.id).sort(),
  );
  assert.equal(patch.confidence, 'medium');
  assert.match(patch.warning, /adjacent text/i);

  const patched = applyPatchText(html, proposal.patches);
  assert.match(patched, /<img alt="" srcset="data:image\/webp;base64,AAAA" class="header__logo-image">/);
  assert.match(patched, /<span class=sr-only>Naked &amp; Famous Denim<\/span>/);

  const review = proposalReview({
    targets: findings.map((finding) => ({ findingId: finding.id, nodeCount: 1 })),
    patches: proposal.patches,
  });
  assert.equal(review.uncovered, 0);
  assert.equal(review.partial, 0);
  assert.ok(review.required);
});
