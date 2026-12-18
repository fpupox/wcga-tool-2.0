import { loadPage, newPage } from './browser.js';

function finding(pageId, ruleId, data) {
  return {
    id: `f_${pageId}_${ruleId}`,
    auditId: null,
    pageId,
    layer: 'custom',
    ruleId,
    impact: data.impact || null,
    severity: data.severity || 'review',
    title: data.title,
    description: data.description || '',
    helpUrl: data.helpUrl || '',
    wcag: data.wcag || [],
    tags: ['custom', ...(data.tags || [])],
    recipeId: ruleId,
    nodes: (data.nodes || []).map((node, index) => ({
      id: `n_${pageId}_${ruleId}_${index}`,
      findingId: `f_${pageId}_${ruleId}`,
      pageId,
      selector: node.selector || '',
      target: node.target || [node.selector || 'body'],
      html: node.html || '',
      failureSummary: node.failureSummary || '',
      bbox: null,
      marker: null,
    })),
    meta: { custom: true, heuristic: data.heuristic !== false },
  };
}

const PAGE_HELPERS = () => {
  window.__wcgaCssPath = function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.documentElement) {
      let part = el.tagName.toLowerCase();
      if (el.classList.length) {
        const cls = [...el.classList].filter((c) => /^[a-zA-Z][\w-]*$/.test(c)).slice(0, 2);
        if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.');
      }
      const parent = el.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((c) => c.tagName === el.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(el) + 1})`;
      }
      parts.unshift(part);
      el = parent;
    }
    return parts.join(' > ');
  };
  window.__wcgaVisible = function visible(el) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
  };
  window.__wcgaStyle = function styleOf(el) {
    const s = getComputedStyle(el);
    return {
      outlineStyle: s.outlineStyle,
      outlineWidth: s.outlineWidth,
      outlineColor: s.outlineColor,
      boxShadow: s.boxShadow,
      backgroundColor: s.backgroundColor,
      borderColor: s.borderColor,
      color: s.color,
      textDecorationLine: s.textDecorationLine,
      filter: s.filter,
      transform: s.transform,
    };
  };
};

/** Runs keyboard, content and heuristic checks against the loaded page. */
export async function runDomChecks(page, pageId, { profile = null } = {}) {
  await page.evaluate(PAGE_HELPERS);
  const findings = [];

  // --- Focus visibility -------------------------------------------------
  try {
    const baseline = await page.evaluate(() => {
      const selector = 'a[href],button,input:not([type="hidden"]),select,textarea,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
      return [...document.querySelectorAll(selector)]
        .filter((el) => window.__wcgaVisible(el))
        .slice(0, 14)
        .map((el) => ({
          path: window.__wcgaCssPath(el),
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80),
          html: el.outerHTML.slice(0, 320),
          style: window.__wcgaStyle(el),
        }));
    });

    const failures = [];
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab');
      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return null;
        return {
          path: window.__wcgaCssPath(el),
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80),
          html: el.outerHTML.slice(0, 320),
          style: window.__wcgaStyle(el),
        };
      });
      if (!focused) continue;
      const before = baseline.find((b) => b.path === focused.path)
        || baseline.find((b) => b.tag === focused.tag && b.text === focused.text)
        || null;
      const style = focused.style;
      const defaultRing = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      const shadow = style.boxShadow && style.boxShadow !== 'none';
      let changed = false;
      if (before) {
        for (const key of Object.keys(style)) {
          if (style[key] !== before.style[key]) { changed = true; break; }
        }
      }
      if (!defaultRing && !shadow && !changed) {
        failures.push({
          selector: focused.path,
          html: focused.html,
          failureSummary: `Focused ${focused.tag}${focused.text ? ` (“${focused.text}”)` : ''} had no detectable outline, shadow or style change.`,
        });
      }
    }

    if (failures.length) {
      findings.push(finding(pageId, 'custom-focus-visible', {
        severity: 'review',
        title: 'Some controls may not show keyboard focus',
        description: `A keyboard walk found ${failures.length} control${failures.length === 1 ? '' : 's'} where focus produced no detectable outline, shadow or style change. Custom focus indicators or browser defaults may need a manual check.`,
        wcag: ['2.4.7', '1.4.11'],
        nodes: failures.slice(0, 6),
      }));
    }
    await page.evaluate(() => document.activeElement?.blur());
  } catch { /* keyboard walk is best-effort */ }

  // --- Skip link --------------------------------------------------------
  try {
    const skip = await page.evaluate(() => {
      const links = [...document.querySelectorAll('a[href^="#"]')].filter((a) => window.__wcgaVisible(a) || a.matches(':focus'));
      const candidates = links.filter((a) => /skip|jump|main content/i.test((a.innerText || a.getAttribute('aria-label') || '').trim()));
      const valid = candidates.find((a) => {
        const id = a.getAttribute('href').slice(1);
        return id && document.getElementById(id);
      });
      return {
        hasSkip: Boolean(valid),
        hasMain: Boolean(document.querySelector('main, [role="main"]')),
        href: valid?.getAttribute('href') || '',
      };
    });
    if (!skip.hasSkip) {
      findings.push(finding(pageId, 'custom-skip-link', {
        severity: 'review',
        title: 'No skip link was detected',
        description: skip.hasMain
          ? 'No skip link was detected. A main landmark exists, so some assistive technology can bypass navigation, but a visible-on-focus skip link is the most reliable option.'
          : 'No skip link and no main landmark were detected. Keyboard users may have to traverse repeated navigation to reach the page content.',
        wcag: ['2.4.1'],
        nodes: [{ selector: 'body', html: '<body>', failureSummary: 'No skip-to-content mechanism detected.' }],
      }));
    }
  } catch { /* best-effort */ }

  // --- Generic link text ------------------------------------------------
  try {
    const generic = await page.evaluate(() => {
      const pattern = /^(click here|here|read more|learn more|more|details|this link|link|continue|see more|view)$/i;
      return [...document.querySelectorAll('a[href]')]
        .filter((a) => window.__wcgaVisible(a))
        .filter((a) => {
          const text = (a.innerText || '').trim().replace(/\s+/g, ' ');
          if (!text || text.length > 40) return false;
          const name = a.getAttribute('aria-label') || a.getAttribute('title') || '';
          return pattern.test(text) && !name;
        })
        .slice(0, 6)
        .map((a) => ({
          selector: window.__wcgaCssPath(a),
          html: a.outerHTML.slice(0, 360),
          failureSummary: `Generic link text: “${(a.innerText || '').trim()}”`,
        }));
    });
    if (generic.length) {
      findings.push(finding(pageId, 'custom-link-text', {
        severity: 'review',
        title: 'Generic link text needs context',
        description: `${generic.length} link${generic.length === 1 ? '' : 's'} use generic text such as “read more” or “here”. Screen-reader users navigating by links cannot tell where they go.`,
        wcag: ['2.4.4'],
        nodes: generic,
      }));
    }
  } catch { /* best-effort */ }

  // --- Alt text quality -------------------------------------------------
  try {
    const suspicious = await page.evaluate(() => {
      const bad = /^(image|photo|picture|graphic|icon|logo|banner|chart|screenshot|img|untitled)$/i;
      const fileish = /\.(?:jpe?g|png|gif|webp|svg|avif)$/i;
      return [...document.querySelectorAll('img[alt]')]
        .filter((img) => window.__wcgaVisible(img))
        .filter((img) => {
          const alt = (img.getAttribute('alt') || '').trim();
          return alt && (bad.test(alt) || fileish.test(alt) || alt.length < 3);
        })
        .slice(0, 6)
        .map((img) => ({
          selector: window.__wcgaCssPath(img),
          html: img.outerHTML.slice(0, 360),
          failureSummary: `Alt text looks like a placeholder: “${(img.getAttribute('alt') || '').trim()}”`,
        }));
    });
    if (suspicious.length) {
      findings.push(finding(pageId, 'custom-alt-quality', {
        severity: 'review',
        title: 'Some alt text looks like a placeholder',
        description: `${suspicious.length} image${suspicious.length === 1 ? '' : 's'} have alt text that is a filename, a generic word or very short. Confirm that it communicates the image purpose.`,
        wcag: ['1.1.1'],
        nodes: suspicious,
      }));
    }
  } catch { /* best-effort */ }

  // --- Autoplaying media ------------------------------------------------
  try {
    const media = await page.evaluate(() => [...document.querySelectorAll('video[autoplay],audio[autoplay]')]
      .filter((m) => !m.muted && !m.paused)
      .slice(0, 4)
      .map((m) => ({
        selector: window.__wcgaCssPath(m),
        html: m.outerHTML.slice(0, 360),
        failureSummary: 'Media is autoplaying with sound.',
      })));
    if (media.length) {
      findings.push(finding(pageId, 'custom-autoplay', {
        severity: 'moderate',
        title: 'Media autoplays with sound',
        description: 'Autoplaying audio can interrupt screen-reader speech and startle users. It needs a pause/stop control or should start muted.',
        wcag: ['1.4.2', '2.2.2'],
        heuristic: false,
        nodes: media,
      }));
    }
  } catch { /* best-effort */ }

  // --- Paste blocking in credential fields ------------------------------
  try {
    const paste = await page.evaluate(() => [...document.querySelectorAll('input[type="password"], input[autocomplete="one-time-code"]')]
      .filter((el) => {
        const inline = (el.getAttribute('onpaste') || '').toLowerCase();
        return inline.includes('false') || inline.includes('preventdefault');
      })
      .slice(0, 4)
      .map((el) => ({
        selector: window.__wcgaCssPath(el),
        html: el.outerHTML.slice(0, 360),
        failureSummary: 'Inline paste handler appears to block password managers.',
      })));
    if (paste.length) {
      findings.push(finding(pageId, 'custom-paste-block', {
        severity: 'review',
        title: 'A credential field may block paste',
        description: 'An inline paste handler on a password or one-time-code field may prevent password managers from working. Verify paste support and autocomplete tokens.',
        wcag: ['3.3.8', '1.3.5'],
        nodes: paste,
      }));
    }
  } catch { /* best-effort */ }

  // --- Dragging interactions -------------------------------------------
  try {
    const draggable = await page.evaluate(() => [...document.querySelectorAll('[draggable="true"]')]
      .filter((el) => window.__wcgaVisible(el))
      .slice(0, 4)
      .map((el) => ({
        selector: window.__wcgaCssPath(el),
        html: el.outerHTML.slice(0, 360),
        failureSummary: 'Element is draggable. Verify a non-drag alternative exists.',
      })));
    if (draggable.length) {
      findings.push(finding(pageId, 'custom-dragging', {
        severity: 'review',
        title: 'Draggable elements need a single-pointer alternative',
        description: `${draggable.length} draggable element${draggable.length === 1 ? '' : 's'} found. WCAG 2.2 asks for a non-dragging way to complete the same task.`,
        wcag: ['2.5.7'],
        nodes: draggable,
      }));
    }
  } catch { /* best-effort */ }

  // --- Section 508 electronic documents -------------------------------
  if (profile === 'section508') {
    try {
      const documents = await page.evaluate(() => {
        const docs = [];
        for (const link of document.querySelectorAll('a[href], object[data], embed[src], iframe[src]')) {
          const href = link.getAttribute('href') || link.getAttribute('data') || link.getAttribute('src') || '';
          if (!/\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf)(?:[?#]|$)/i.test(href)) continue;
          docs.push({
            selector: window.__wcgaCssPath ? window.__wcgaCssPath(link) : link.tagName.toLowerCase(),
            html: link.outerHTML.slice(0, 360),
            failureSummary: `Electronic document requires accessibility review: ${href}`,
          });
        }
        return docs.slice(0, 8);
      });
      if (documents.length) {
        findings.push(finding(pageId, 'custom-508-documents', {
          severity: 'review',
          title: 'Electronic documents need an accessibility review',
          description: `${documents.length} electronic document${documents.length === 1 ? '' : 's'} linked from this page could not be checked by the page scanner. Section 508 requires applicable electronic documents to be accessible.`,
          wcag: [],
          tags: ['section508', 'electronic-documents'],
          nodes: documents,
        }));
      }
    } catch { /* document discovery is best-effort */ }
  }

  return findings;
}

/** Collect a compact typography snapshot for the design review tools. */
export async function collectTypography(page) {
  try {
    return await page.evaluate(() => {
      const visible = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden'
          && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      };
      const styleOf = (el) => {
        const style = getComputedStyle(el);
        return {
          fontFamily: style.fontFamily,
          fontSize: parseFloat(style.fontSize) || 0,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight === 'normal' ? null : parseFloat(style.lineHeight) || null,
          color: style.color,
          backgroundColor: style.backgroundColor,
        };
      };
      const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      const bodyStyle = styleOf(document.body);
      const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
        .filter((el) => visible(el) && textOf(el))
        .slice(0, 80)
        .map((el) => ({ level: Number(el.tagName.slice(1)), text: textOf(el), ...styleOf(el) }));
      const sizeCounts = new Map();
      const familyCounts = new Map();
      let smallTextCount = 0;
      let sampled = 0;
      for (const el of [...document.querySelectorAll('p,li,a,button,label,td,th,figcaption,small,span')].slice(0, 2200)) {
        const text = textOf(el);
        if (!text || !visible(el)) continue;
        const style = styleOf(el);
        sampled += 1;
        if (style.fontSize && style.fontSize < 14) smallTextCount += 1;
        const size = Math.round(style.fontSize * 10) / 10;
        sizeCounts.set(size, (sizeCounts.get(size) || 0) + 1);
        const family = style.fontFamily.split(',')[0].replace(/["']/g, '').trim() || 'Unknown';
        if (!familyCounts.has(family)) familyCounts.set(family, { family, count: 0, sizes: new Set() });
        const entry = familyCounts.get(family);
        entry.count += 1;
        if (size) entry.sizes.add(size);
      }
      const paragraphMetrics = [];
      for (const el of [...document.querySelectorAll('p')].filter((node) => visible(node)).slice(0, 140)) {
        const text = textOf(el);
        if (text.length < 30) continue;
        const style = styleOf(el);
        const rect = el.getBoundingClientRect();
        if (!style.fontSize || !rect.width) continue;
        paragraphMetrics.push({
          width: rect.width,
          fontSize: style.fontSize,
          lineHeight: style.lineHeight,
          approximateCharactersPerLine: rect.width / (style.fontSize * 0.5),
          textAlign: getComputedStyle(el).textAlign,
        });
      }
      const averageCharactersPerLine = paragraphMetrics.length
        ? paragraphMetrics.reduce((sum, item) => sum + item.approximateCharactersPerLine, 0) / paragraphMetrics.length
        : null;
      const paragraphStats = paragraphMetrics.length ? {
        sampleCount: paragraphMetrics.length,
        averageCharactersPerLine: Math.round(averageCharactersPerLine * 10) / 10,
        justifiedCount: paragraphMetrics.filter((item) => item.textAlign === 'justify').length,
        longLineCount: paragraphMetrics.filter((item) => item.approximateCharactersPerLine > 80).length,
        shortLineCount: paragraphMetrics.filter((item) => item.approximateCharactersPerLine < 30).length,
      } : null;
      return {
        collectedAt: Date.now(),
        body: bodyStyle,
        headings,
        sampled,
        smallTextCount,
        paragraphStats,
        fontFamilies: [...familyCounts.values()]
          .map((item) => ({ family: item.family, count: item.count, sizes: [...item.sizes].sort((a, b) => a - b) }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 12),
        sizes: [...sizeCounts.entries()]
          .map(([size, count]) => ({ size, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 18),
      };
    });
  } catch {
    return null;
  }
}

/** Collect DOM inventory for the inspect tools (alt text, language, landmarks, touch targets, focus order). */
export async function collectInspectionSnapshot(page) {
  try {
    return await page.evaluate(() => {
      const visible = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden'
          && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      };
      const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      const selectorOf = (el) => {
        if (el.id) return `#${el.id}`;
        const tag = el.tagName.toLowerCase();
        const classes = [...el.classList].slice(0, 2).map((name) => `.${name}`).join('');
        return `${tag}${classes}`;
      };
      const imageEls = [...document.querySelectorAll('img')].filter(visible);
      const images = {
        total: imageEls.length,
        withAlt: 0,
        emptyAlt: 0,
        missingAlt: 0,
        samples: [],
      };
      for (const img of imageEls) {
        const hasAlt = img.hasAttribute('alt');
        const alt = hasAlt ? img.getAttribute('alt') || '' : null;
        if (!hasAlt) images.missingAlt += 1;
        else if (!alt.trim()) images.emptyAlt += 1;
        else images.withAlt += 1;
        if (images.samples.length < 24) {
          images.samples.push({
            alt: alt?.trim() ? alt.trim().slice(0, 140) : '',
            missing: !hasAlt,
            decorative: hasAlt && !alt.trim(),
            selector: selectorOf(img),
            src: String(img.currentSrc || img.src || '').slice(0, 120),
          });
        }
      }
      const headingEls = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter((el) => visible(el) && textOf(el));
      const headings = headingEls.slice(0, 80).map((el) => ({
        level: Number(el.tagName.slice(1)),
        text: textOf(el).slice(0, 120),
        selector: selectorOf(el),
      }));
      const navs = [...document.querySelectorAll('nav,[role="navigation"]')];
      const landmarks = {
        main: document.querySelectorAll('main,[role="main"]').length,
        banner: document.querySelectorAll('header,[role="banner"]').length,
        contentinfo: document.querySelectorAll('footer,[role="contentinfo"]').length,
        navigation: navs.length,
        complementary: document.querySelectorAll('aside,[role="complementary"]').length,
        search: document.querySelectorAll('search,[role="search"]').length,
        region: document.querySelectorAll('[role="region"],section[aria-label],section[aria-labelledby]').length,
        unlabeledNav: navs.filter((el) => !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.getAttribute('title')).length,
      };
      const interactive = [...document.querySelectorAll('a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[tabindex]:not([tabindex="-1"])')]
        .filter((el) => visible(el) && !el.disabled && el.getAttribute('aria-hidden') !== 'true')
        .slice(0, 1800);
      const measuredTargets = interactive.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          selector: selectorOf(el),
          text: (textOf(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '').slice(0, 80),
          width: rect.width,
          height: rect.height,
        };
      });
      const smallTargets = measuredTargets.filter((item) => item.width < 24 || item.height < 24).length;
      const under44 = measuredTargets.filter((item) => item.width < 44 || item.height < 44).length;
      const touchTargets = {
        checked: measuredTargets.length,
        under24: smallTargets,
        under44,
        samples: measuredTargets.filter((item) => item.width < 44 || item.height < 44).sort((a, b) => a.width * a.height - b.width * b.height).slice(0, 14),
      };
      const focusables = interactive.map((el, domIndex) => {
        const tabIndex = Number(el.getAttribute('tabindex'));
        return { el, domIndex, tabIndex: Number.isFinite(tabIndex) ? tabIndex : 0 };
      }).sort((a, b) => {
        const aPositive = a.tabIndex > 0 ? a.tabIndex : 1000000 + a.domIndex;
        const bPositive = b.tabIndex > 0 ? b.tabIndex : 1000000 + b.domIndex;
        return aPositive - bPositive;
      });
      const focusOrder = focusables.slice(0, 22).map(({ el, tabIndex }) => ({
        tag: el.tagName.toLowerCase(),
        name: (textOf(el) || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || '').slice(0, 80),
        selector: selectorOf(el),
        tabIndex,
      }));
      return {
        collectedAt: Date.now(),
        lang: (document.documentElement.getAttribute('lang') || '').trim(),
        title: (document.title || '').trim(),
        images,
        headings,
        landmarks,
        touchTargets,
        focusOrder,
        positiveTabindex: focusables.filter((item) => item.tabIndex > 0).length,
      };
    });
  } catch {
    return null;
  }
}

/**
 * Find controls that likely reveal a menu, dialog or disclosure.
 * The interaction pass is deliberately conservative: no form controls, no
 * destructive labels, and links must stay on the current document.
 */
export async function discoverInteractionTargets(page, { limit = 3 } = {}) {
  await page.evaluate(PAGE_HELPERS);
  return page.evaluate((max) => {
    const unsafe = /(delete|remove|submit|buy|pay|purchase|logout|log out|sign out|unsubscribe|cancel|confirm|save|send|order|checkout)/i;
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('button, [role="button"], summary, a[href^="#"]')) {
      if (out.length >= max) break;
      if (el.closest('form')) continue;
      if (!window.__wcgaVisible(el)) continue;
      const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (unsafe.test(label)) continue;
      const isSummary = el.tagName.toLowerCase() === 'summary' && el.parentElement?.tagName === 'DETAILS' && !el.parentElement.open;
      const expanded = el.getAttribute('aria-expanded');
      const hasPopup = el.getAttribute('aria-haspopup');
      if (expanded === 'true') continue;
      if (expanded !== 'false' && !isSummary && !hasPopup) continue;
      const path = window.__wcgaCssPath(el);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      const popup = (el.getAttribute('aria-haspopup') || '').toLowerCase();
      const kind = isSummary ? 'disclosure'
        : popup === 'dialog' || popup === 'alertdialog' ? 'dialog'
          : popup === 'menu' ? 'menu'
            : popup === 'listbox' ? 'listbox'
              : popup ? 'popup' : 'disclosure';
      out.push({ selector: path, label: label || kind, kind });
    }
    return out;
  }, limit);
}

export async function countVisibleDialogs(page) {
  return page.evaluate(() => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')]
    .filter((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    }).length);
}

/** Read whether a disclosure target actually opened, including native <details>. */
export async function readInteractionState(page, target) {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el) return { expanded: false, detailsOpen: false };
    const details = el.closest('details');
    return {
      expanded: el.getAttribute('aria-expanded') === 'true',
      detailsOpen: Boolean(details?.open),
    };
  }, target.selector);
}

const GENERIC_AX_NAME = /^(button|link|image|img|icon|graphic|click here|here|read more|details|more|chevron|arrow|hamburger|toggle|expand|collapse|untitled)$/i;
const INTERACTIVE_AX_ROLES = new Set([
  'button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'slider', 'spinbutton',
  'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'searchbox', 'listbox',
  'option', 'treeitem',
]);

/**
 * Inspect the Chromium accessibility tree for interactive controls whose
 * accessible name is generic or symbolic. axe-core covers missing names;
 * this layer catches names that exist but carry no useful context.
 */
export async function runAccessibilityTreeChecks(page, pageId) {
  let client;
  try {
    client = await page.context().newCDPSession(page);
  } catch {
    return null;
  }
  try {
    await page.evaluate(PAGE_HELPERS);
    await client.send('DOM.enable');
    await client.send('DOM.getDocument', { depth: 0 });
    await client.send('Accessibility.enable');
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    const flagged = [];
    for (const node of nodes || []) {
      if (node.ignored) continue;
      const role = node.role?.value;
      if (!INTERACTIVE_AX_ROLES.has(role)) continue;
      const name = String(node.name?.value || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const generic = name.length <= 1
        || GENERIC_AX_NAME.test(name)
        || name.toLowerCase() === role
        || /^[^\p{L}\p{N}]+$/u.test(name);
      if (!generic || !node.backendDOMNodeId) continue;
      flagged.push({ role, name, backendDOMNodeId: node.backendDOMNodeId });
      if (flagged.length >= 8) break;
    }
    if (!flagged.length) return { checked: (nodes || []).length, flagged: 0, finding: null };

    const { nodeIds } = await client.send('DOM.pushNodesByBackendIdsToFrontend', {
      backendNodeIds: flagged.map((item) => item.backendDOMNodeId),
    });
    const evidence = [];
    for (let i = 0; i < flagged.length; i += 1) {
      if (!nodeIds[i]) continue;
      try {
        const { object } = await client.send('DOM.resolveNode', { nodeId: nodeIds[i] });
        const { result } = await client.send('Runtime.callFunctionOn', {
          objectId: object.objectId,
          returnByValue: true,
          functionDeclaration: `function () {
            if (!this || this.nodeType !== 1) return null;
            const cssPath = function (el) {
              if (!el || el.nodeType !== 1) return '';
              if (el.id) return '#' + CSS.escape(el.id);
              const parts = [];
              while (el && el.nodeType === 1 && el !== document.documentElement) {
                let part = el.tagName.toLowerCase();
                if (el.classList.length) {
                  const cls = [...el.classList].filter(function (c) { return /^[a-zA-Z][\\w-]*$/.test(c); }).slice(0, 2);
                  if (cls.length) part += '.' + cls.map(function (c) { return CSS.escape(c); }).join('.');
                }
                const parent = el.parentElement;
                if (parent) {
                  const siblings = [...parent.children].filter(function (c) { return c.tagName === el.tagName; });
                  if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')';
                }
                parts.unshift(part);
                el = parent;
              }
              return parts.join(' > ');
            };
            return { selector: cssPath(this), html: this.outerHTML.slice(0, 320) };
          }`,
        });
        if (!result?.value?.selector) continue;
        evidence.push({
          selector: result.value.selector,
          html: result.value.html || '',
          failureSummary: `${flagged[i].role} has a generic accessible name: “${flagged[i].name}”.`,
        });
      } catch { /* one node failing should not lose the rest */ }
    }
    if (!evidence.length) return { checked: (nodes || []).length, flagged: flagged.length, finding: null };
    return {
      checked: (nodes || []).length,
      flagged: flagged.length,
      finding: finding(pageId, 'custom-accessible-name-quality', {
        severity: 'review',
        title: 'Some control names may not be descriptive',
        description: `${evidence.length} interactive control${evidence.length === 1 ? '' : 's'} expose a generic accessible name such as “more”, “icon” or a symbol. Screen-reader users hear the name without enough context to predict what it does. Confirm each control's name explains its purpose.`,
        wcag: ['2.4.4', '4.1.2'],
        tags: ['accessibility-tree'],
        nodes: evidence,
      }),
    };
  } catch (error) {
    return { error: error?.message || String(error) };
  } finally {
    await client.detach().catch(() => {});
  }
}

/** Turn failed network requests and 4xx/5xx subresources into technical evidence. */
export function buildNetworkFinding(pageId, network = {}) {
  const issues = [
    ...(network.failed || []).map((item) => ({ ...item, summary: `Request failed (${item.error || 'network error'})` })),
    ...(network.errors || []).map((item) => ({ ...item, summary: `HTTP ${item.status}` })),
  ].slice(0, 8);
  if (!issues.length) return null;
  return finding(pageId, 'custom-resource-errors', {
    severity: 'review',
    title: 'Some page resources failed to load',
    description: `${issues.length} resource request${issues.length === 1 ? '' : 's'} failed or returned an error while the page loaded. Missing CSS, JavaScript, fonts or images can hide content, break controls or remove focus styles. This is technical evidence, not automatically a WCAG failure.`,
    tags: ['technical', 'network'],
    heuristic: false,
    nodes: issues.map((item) => ({
      selector: 'document',
      html: '',
      failureSummary: `${item.summary} · ${item.type || 'resource'} · ${item.url}`,
    })),
  });
}

/** Fresh 320px render to test 1.4.10 Reflow. */
export async function runReflowCheck(browser, url, pageId) {
  let context;
  try {
    const created = await newPage(browser, { viewport: { width: 320, height: 640 } });
    context = created.context;
    const { page } = created;
    await loadPage(page, url, { waitMs: 500 });
    await page.evaluate(PAGE_HELPERS);
    const result = await page.evaluate(() => {
      const width = window.innerWidth;
      const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0);
      const offenders = [...document.querySelectorAll('body *')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          if (s.position === 'fixed' || s.display === 'none' || s.visibility === 'hidden') return false;
          return r.width > width + 2 || r.right > width + 2;
        })
        .slice(0, 6)
        .map((el) => ({
          selector: window.__wcgaCssPath ? window.__wcgaCssPath(el) : el.tagName.toLowerCase(),
          html: el.outerHTML.slice(0, 320),
          failureSummary: `Element extends beyond the 320px viewport (${Math.round(el.getBoundingClientRect().width)}px wide).`,
        }));
      return { width, scrollWidth, overflows: scrollWidth > width + 2, offenders };
    });
    if (result.overflows) {
      return finding(pageId, 'custom-reflow', {
        severity: 'serious',
        title: 'The page does not reflow at 320 px',
        description: `At a 320 CSS px viewport the document is ${result.scrollWidth}px wide, creating horizontal scrolling. Content should reflow into one column except for data tables, maps, code and similar exceptions.`,
        wcag: ['1.4.10'],
        heuristic: false,
        nodes: result.offenders.length
          ? result.offenders
          : [{ selector: 'html', html: '<html>', failureSummary: `Document scroll width: ${result.scrollWidth}px at 320px viewport.` }],
      });
    }
  } catch {
    return null;
  } finally {
    await context?.close().catch(() => {});
  }
  return null;
}
