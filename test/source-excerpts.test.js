import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectSourceFiles } from '../src/fix-engine.js';
import { buildSourceContext, sourceTokensForNode } from '../src/source-excerpts.js';

test('sourceTokensForNode extracts attributes, text and selector classes', () => {
  const tokens = sourceTokensForNode({
    selector: '.product-card__sale-price.text-subdued > span',
    html: '<span class="product-card__sale-price text-subdued" aria-label="Sale price">Sale price $376.00 USD</span>',
  });
  const values = tokens.map((token) => token.value);
  assert.ok(values.includes('product-card__sale-price text-subdued'));
  assert.ok(values.includes('text-subdued'));
  assert.ok(values.includes('Sale price $376.00 USD'));
  assert.ok(values.includes('Sale price'));
});

test('buildSourceContext includes targeted excerpts for a huge single-file HTML', () => {
  const filler = '<!-- filler -->\n'.repeat(50_000);
  const css = '.text-subdued { color: #767676; }\n.footer-note { color: #999; }\n';
  const markup = '<article class="product-card"><span class="product-card__sale-price text-subdued">Sale price $376.00 USD</span></article>';
  const head = `<head><style>${filler}${css}</style></head>`;
  const body = `<body>${filler}${markup}${filler}</body>`;
  const content = `<!doctype html><html>${head}${body}</html>`;
  assert.ok(content.length > 24_000);
  const files = [{ rel: 'index.html', ext: '.html', content }];
  const findings = [{
    id: 'f1',
    nodes: [{
      selector: '.product-card__sale-price.text-subdued',
      html: '<span class="product-card__sale-price text-subdued">Sale price $376.00 USD</span>',
    }],
  }];
  const context = buildSourceContext(files, { findings, maxTotal: 90_000, maxFile: 24_000 });
  assert.match(context, /targeted excerpts from/);
  assert.match(context, /Sale price \$376\.00 USD/);
  assert.match(context, /\.text-subdued \{ color: #767676; \}/);
  assert.ok(context.length < content.length / 3);
  assert.ok(context.length <= 90_100);
  assert.match(context, /source characters omitted/);
});

test('sourceTokensForNode includes HTML-encoded variants for minified source matching', () => {
  const tokens = sourceTokensForNode({ html: '<img alt="Naked & Famous Denim" class="header__logo-image">' });
  const values = tokens.map((token) => token.value);
  assert.ok(values.includes('Naked & Famous Denim'));
  assert.ok(values.includes('Naked &amp; Famous Denim'));
  assert.ok(values.includes('header__logo-image'));
});

test('class tokens also surface the body markup after stylesheet occurrences', () => {
  const css = `${'.header__logo-image{width:1px}'.repeat(2)}${'/* pad */'.repeat(40_000)}`;
  const markup = '<a class=header__logo><img alt="Naked &amp; Famous Denim" class=header__logo-image></a>';
  const content = `<html><head><style>${css}</style></head><body>${markup}${'<!-- tail -->'.repeat(10_000)}</body></html>`;
  const context = buildSourceContext([{ rel: 'index.html', ext: '.html', content }], {
    findings: [{ nodes: [{ selector: 'img.header__logo-image', html: '<img alt="Naked & Famous Denim" class="header__logo-image">' }] }],
    maxTotal: 90_000,
    maxFile: 24_000,
  });
  assert.match(context, /\.header__logo-image\{width:1px\}/);
  assert.match(context, /<img alt="Naked &amp; Famous Denim" class=header__logo-image>/);
});

test('buildSourceContext keeps small files in full and respects budget', () => {
  const files = [
    { rel: 'index.html', ext: '.html', content: '<html><body><button id="go">Go</button></body></html>' },
    { rel: 'styles.css', ext: '.css', content: '#go { color: red; }' },
  ];
  const context = buildSourceContext(files, { maxTotal: 90_000 });
  assert.match(context, /--- FILE: index\.html ---\n<html>/);
  assert.match(context, /--- FILE: styles\.css ---\n#go/);
  assert.ok(context.length < 200);
});

test('collectSourceFiles reads large HTML uploads and lists metadata without loading content', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wcga-source-test-'));
  try {
    const bigHtml = `<!doctype html><html><head><style>${'/* pad */'.repeat(180_000)}</style></head><body><button id="x">X</button></body></html>`;
    assert.ok(bigHtml.length > 1_500_000);
    fs.writeFileSync(path.join(root, 'index.html'), bigHtml, 'utf8');
    fs.writeFileSync(path.join(root, 'styles.css'), '.x { color: red; }', 'utf8');
    const loaded = collectSourceFiles(root);
    assert.ok(loaded.some((file) => file.rel === 'index.html' && file.content.includes('id="x"')));
    const meta = collectSourceFiles(root, { readContent: false });
    const html = meta.find((file) => file.rel === 'index.html');
    assert.ok(html);
    assert.equal(html.content, '');
    assert.equal(html.bytes, bigHtml.length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
