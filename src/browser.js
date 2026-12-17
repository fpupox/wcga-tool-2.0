import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium, firefox, webkit } from 'playwright-core';
import { AUDIT_DATA_DIR, findChromium } from './config.js';
import { parseWcagTags, getAxeTags, ENABLE_AXE_RULES } from './wcag.js';

const require = createRequire(import.meta.url);
const axe = require('axe-core');
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

export { axe };

export const BROWSER_ENGINES = {
  chromium: { label: 'Chromium', type: chromium },
  firefox: { label: 'Firefox', type: firefox },
  webkit: { label: 'WebKit', type: webkit },
};

/** Playwright-managed browser path for an engine; Chromium also falls back to a system install. */
export function findEngineExecutable(engine) {
  if (engine === 'chromium') {
    try { return findChromium(); } catch { return null; }
  }
  const entry = BROWSER_ENGINES[engine];
  if (!entry) return null;
  try {
    const executablePath = entry.type.executablePath();
    return executablePath && fs.existsSync(executablePath) ? executablePath : null;
  } catch {
    return null;
  }
}

export function getEngineAvailability() {
  return Object.entries(BROWSER_ENGINES).map(([id, entry]) => ({
    id,
    label: entry.label,
    available: Boolean(findEngineExecutable(id)),
  }));
}

export async function launchBrowser({ engine = 'chromium', headless = true } = {}) {
  const entry = BROWSER_ENGINES[engine];
  if (!entry) throw new Error(`Unknown browser engine: ${engine}`);
  const executablePath = findEngineExecutable(engine);
  if (!executablePath) {
    if (engine === 'chromium') {
      throw new Error('Chromium is not installed. Set WCGA_CHROMIUM or run: npx playwright install chromium');
    }
    throw new Error(`${entry.label} is not installed. Run: npx playwright install ${engine}`);
  }
  const options = { executablePath, headless };
  if (engine === 'chromium') options.args = ['--disable-dev-shm-usage', '--font-render-hinting=none'];
  return entry.type.launch(options);
}

export async function newPage(browser, { viewport = { width: 1440, height: 900 } } = {}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: true,
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(35000);
  return { context, page };
}

export async function loadPage(page, url, { waitMs = 700 } = {}) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
  try {
    await page.waitForLoadState('networkidle', { timeout: 6000 });
  } catch {
    // Long-polling pages never reach networkidle; a settled render is enough.
  }
  await page.waitForTimeout(waitMs);
  return response;
}

export async function injectAxe(page) {
  try {
    await page.addScriptTag({ content: axeSource });
  } catch {
    await page.evaluate(axeSource);
  }
  const loaded = await page.evaluate(() => typeof window.axe !== 'undefined');
  if (!loaded) throw new Error('axe-core could not be injected into the page');
}

export function getAxeCoverage(standard) {
  const tags = getAxeTags(standard);
  const all = axe.getRules(tags);
  const active = all.filter((r) => r.enabled !== false || ENABLE_AXE_RULES.includes(r.ruleId));
  const coverage = new Set();
  for (const rule of active) {
    for (const sc of parseWcagTags(rule.tags)) coverage.add(sc);
  }
  return {
    tags,
    rules: active.map((r) => r.ruleId),
    standardCriteria: [...coverage],
  };
}

export async function runAxe(page, { standard = 'wcag22aa', includeBestPractices = true } = {}) {
  await injectAxe(page);
  const tags = getAxeTags(standard);
  if (!includeBestPractices) {
    const i = tags.indexOf('best-practice');
    if (i >= 0) tags.splice(i, 1);
  }
  const enableRules = [...ENABLE_AXE_RULES];

  const results = await page.evaluate(async ({ tags, enableRules }) => {
    const rules = {};
    for (const ruleId of enableRules) rules[ruleId] = { enabled: true };
    return window.axe.run(document, {
      runOnly: { type: 'tag', values: tags },
      rules,
      resultTypes: ['violations', 'incomplete', 'passes'],
      reporter: 'v2',
    });
  }, { tags, enableRules });

  return results;
}

/** Resolve axe target arrays to elements and absolute page rectangles. */
export async function resolveNodeEvidence(page, findings) {
  const payload = [];
  let marker = 0;
  for (const finding of findings) {
    for (const node of finding.nodes || []) {
      marker += 1;
      node.marker = marker;
      payload.push({ id: node.id, target: node.target || [], marker });
    }
  }

  const resolved = await page.evaluate((items) => {
    function resolveTarget(target) {
      let root = document;
      let el = null;
      for (const part of target) {
        if (Array.isArray(part)) {
          const host = root.querySelector(part[0]);
          if (!host?.shadowRoot) return null;
          root = host.shadowRoot;
          el = root.querySelector(part[1]);
        } else {
          el = root.querySelector(part);
        }
        if (!el) return null;
        root = el.shadowRoot || root;
      }
      return el;
    }

    return items.map(({ id, target, marker }) => {
      const el = resolveTarget(target);
      if (!el) return { id, ok: false, marker };
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) {
        return { id, ok: false, marker };
      }
      el.setAttribute('data-wcga-node', id);
      return {
        id,
        ok: true,
        marker,
        x: rect.left + window.scrollX,
        y: rect.top + window.scrollY,
        width: rect.width,
        height: rect.height,
        selector: target.map((p) => Array.isArray(p) ? p.join(' >>> ') : p).join(' '),
        tagName: el.tagName.toLowerCase(),
      };
    });
  }, payload);

  const byId = new Map(resolved.map((r) => [r.id, r]));
  for (const finding of findings) {
    for (const node of finding.nodes || []) {
      const r = byId.get(node.id);
      if (r?.ok) {
        node.bbox = { x: r.x, y: r.y, width: r.width, height: r.height };
        node.selector = r.selector || node.selector;
        node.tagName = r.tagName;
      } else {
        node.bbox = null;
        node.marker = null;
      }
    }
  }
  return findings;
}

export async function captureEvidence(page, { auditId, pageId, findings, viewportName = 'desktop' }) {
  const dir = path.join(AUDIT_DATA_DIR, auditId, pageId);
  fs.mkdirSync(dir, { recursive: true });
  const rel = (file) => path.relative(AUDIT_DATA_DIR, file).replaceAll('\\', '/');

  const dims = await page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    return {
      width: Math.max(doc.scrollWidth, body?.scrollWidth || 0, window.innerWidth),
      height: Math.max(doc.scrollHeight, body?.scrollHeight || 0, window.innerHeight),
    };
  });

  for (const finding of findings) {
    for (const node of finding.nodes || []) {
      if (!node.bbox || !node.marker) continue;
      if (node.marker > 70) { node.crop = null; continue; }
      const selector = `[data-wcga-node="${node.id}"]`;
      try {
        const locator = page.locator(selector).first();
        const cropPath = path.join(dir, `node-${node.marker}.png`);
        await locator.screenshot({ path: cropPath, timeout: 6000, animations: 'disabled', caret: 'hide' });
        node.crop = rel(cropPath);
      } catch {
        node.crop = null;
      }
    }
  }

  await page.evaluate((items) => {
    const colors = {
      critical: '#b42318', serious: '#d92d20', moderate: '#b54708',
      minor: '#475467', review: '#6941b6', 'best-practice': '#175cd3',
    };
    const layer = document.createElement('div');
    layer.id = '__wcga_markers';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:absolute;inset:0;z-index:2147483647;pointer-events:none;';
    for (const item of items) {
      if (!item.bbox) continue;
      const pin = document.createElement('div');
      const color = colors[item.severity] || '#b42318';
      pin.textContent = String(item.marker);
      pin.style.cssText = [
        'position:absolute',
        `left:${Math.max(0, item.bbox.x)}px`,
        `top:${Math.max(0, item.bbox.y)}px`,
        'min-width:22px', 'height:22px', 'padding:0 4px',
        'display:inline-flex', 'align-items:center', 'justify-content:center',
        'border-radius:5px', 'border:2px solid #ffffff',
        `background:${color}`, 'color:#ffffff',
        'font:700 11px/1 ui-sans-serif,system-ui,sans-serif',
        'box-shadow:0 1px 3px rgba(0,0,0,.45)',
        'box-sizing:border-box', 'white-space:nowrap',
      ].join(';');
      layer.appendChild(pin);
    }
    document.documentElement.appendChild(layer);
  }, findings.flatMap((f) => (f.nodes || []).map((n) => ({
    bbox: n.bbox, marker: n.marker, severity: f.severity,
  }))));

  let screenshotPath = path.join(dir, 'annotated.png');
  try {
    const maxHeight = 30000;
    if (dims.height > maxHeight) {
      await page.screenshot({
        path: screenshotPath,
        clip: { x: 0, y: 0, width: dims.width, height: maxHeight },
        animations: 'disabled', caret: 'hide',
      });
    } else {
      await page.screenshot({ path: screenshotPath, fullPage: true, animations: 'disabled', caret: 'hide' });
    }
  } catch {
    screenshotPath = path.join(dir, 'annotated.png');
    try {
      await page.screenshot({ path: screenshotPath, animations: 'disabled', caret: 'hide' });
    } catch {
      screenshotPath = null;
    }
  }

  await page.evaluate(() => {
    document.getElementById('__wcga_markers')?.remove();
    document.querySelectorAll('[data-wcga-node]').forEach((el) => el.removeAttribute('data-wcga-node'));
  }).catch(() => {});

  return {
    width: dims.width,
    height: dims.height,
    screenshot: screenshotPath ? rel(screenshotPath) : null,
    annotatedScreenshot: screenshotPath ? rel(screenshotPath) : null,
    viewportName,
  };
}

export function buildAxeFindings(results, pageId) {
  const out = [];
  const make = (rule, layer, severityOverride, suffix) => {
    const wcag = parseWcagTags(rule.tags);
    const isBestPractice = !wcag.length && rule.tags.includes('best-practice');
    const severity = severityOverride || (isBestPractice ? 'minor' : (rule.impact || 'moderate'));
    const findingId = `f_${pageId}_${rule.id}_${suffix}`;
    return {
      id: findingId,
      auditId: null,
      pageId,
      layer: layer || (isBestPractice ? 'best-practice' : 'axe'),
      ruleId: rule.id,
      impact: rule.impact || null,
      severity,
      title: rule.help || rule.id,
      description: rule.description || '',
      helpUrl: rule.helpUrl || '',
      wcag,
      tags: rule.tags || [],
      recipeId: rule.id,
      nodes: (rule.nodes || []).map((node, index) => ({
        id: `n_${pageId}_${rule.id}_${suffix}_${index}`,
        findingId,
        pageId,
        selector: Array.isArray(node.target) ? node.target.map((t) => Array.isArray(t) ? t.join(' ') : t).join(' ') : String(node.target || ''),
        target: node.target || [],
        html: node.html || '',
        failureSummary: node.failureSummary || '',
        bbox: null,
        marker: null,
      })),
      meta: { impact: rule.impact, tags: rule.tags },
    };
  };

  for (const rule of results.violations || []) out.push(make(rule, null, null, 'axe'));
  for (const rule of results.incomplete || []) out.push(make(rule, 'review', 'review', 'review'));
  return out;
}

export function summarizeAxe(results) {
  return {
    violations: (results.violations || []).length,
    incomplete: (results.incomplete || []).length,
    passes: (results.passes || []).length,
    inapplicable: (results.inapplicable || []).length,
    testEngine: results.testEngine || null,
  };
}

export async function collectLinks(page, baseUrl) {
  const hrefs = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => a.href));
  const out = [];
  const origin = new URL(baseUrl).origin;
  for (const href of hrefs) {
    try {
      const u = new URL(href, baseUrl);
      if (u.origin !== origin) continue;
      if (!/^https?:$/.test(u.protocol)) continue;
      if (/\.(?:pdf|zip|docx?|xlsx?|pptx?|jpe?g|png|gif|svg|webp|mp4|mp3|webm|woff2?|css|js)$/i.test(u.pathname)) continue;
      if (/(?:logout|signout|log-out|sign-out|delete|remove|unsubscribe)/i.test(u.pathname)) continue;
      u.hash = '';
      out.push(u.toString());
    } catch { /* ignore */ }
  }
  return [...new Set(out)];
}
