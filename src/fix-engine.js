import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR } from './config.js';
import { getRecipe } from './recipes.js';
import { escapeAttr, humanize, isPathInside, resolveInside, uid } from './util.js';

const SOURCE_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.vue', '.svelte', '.php', '.cshtml', '.razor', '.twig', '.njk', '.nunjucks', '.liquid', '.ejs', '.hbs',
]);
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.next', '.nuxt', '.cache', '.wcga', 'coverage']);
const MAX_FILES = 400;
const MAX_FILE_SIZE = 1_200_000;
const MAX_HTML_FILE_SIZE = 32 * 1024 * 1024;
const MAX_TOTAL_SIZE = 40 * 1024 * 1024;
const MAX_FLEXIBLE_REGEX_FILE_SIZE = 2 * 1024 * 1024;
const HTML_EXTENSIONS = new Set(['.html', '.htm']);

function sourceFileLimit(ext) {
  return HTML_EXTENSIONS.has(ext) ? MAX_HTML_FILE_SIZE : MAX_FILE_SIZE;
}

export function collectSourceFiles(root, { maxFiles = MAX_FILES, readContent = true } = {}) {
  const files = [];
  let total = 0;
  if (!root || !fs.existsSync(root)) return files;
  const queue = [root];
  while (queue.length && files.length < maxFiles) {
    const dir = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.well-known') continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { queue.push(abs); continue; }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SOURCE_EXTENSIONS.has(ext)) continue;
      let stat;
      try { stat = fs.statSync(abs); } catch { continue; }
      if (stat.size > sourceFileLimit(ext) || total + stat.size > MAX_TOTAL_SIZE) continue;
      const rel = path.relative(root, abs).replaceAll('\\', '/');
      if (!readContent) {
        total += stat.size;
        files.push({ abs, rel, content: '', bytes: stat.size, ext });
        continue;
      }
      let content;
      try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      total += content.length;
      files.push({ abs, rel, content, bytes: content.length, ext });
    }
  }
  return files.sort((a, b) => {
    const order = (f) => (HTML_EXTENSIONS.has(f.ext) ? 0 : f.ext === '.css' ? 1 : 2);
    return order(a) - order(b) || a.rel.localeCompare(b.rel);
  });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function flexibleSnippetRegex(snippet) {
  const trimmed = snippet.trim();
  if (!trimmed || trimmed.length > 900) return null;
  const tokens = trimmed.split(/\s+/).map(escapeRegExp);
  try {
    return new RegExp(tokens.join('\\s+'), 'm');
  } catch { return null; }
}

function findMatch(files, snippet) {
  if (!snippet || !snippet.trim()) return null;
  const trimmed = snippet.trim();
  const candidates = [trimmed];
  // axe may serialize a huge subtree; the opening tag is enough for most patches.
  const opening = /^<[a-zA-Z][^>]*>/.exec(trimmed)?.[0];
  if (opening && opening !== trimmed) candidates.push(opening);

  for (const candidate of candidates) {
    for (const file of files) {
      const index = file.content.indexOf(candidate);
      if (index >= 0) return { file, index, match: candidate, exact: true };
    }
  }

  for (const candidate of candidates) {
    const regex = flexibleSnippetRegex(candidate);
    if (!regex) continue;
    for (const file of files) {
      // Exact searches are cheap on multi-megabyte uploads; a whitespace-flexible
      // regex over a huge single-file HTML document is not. Leave those matches
      // to the LLM/source-context path instead of blocking the event loop.
      if (file.content.length > MAX_FLEXIBLE_REGEX_FILE_SIZE) continue;
      const match = regex.exec(file.content);
      if (match) return { file, index: match.index, match: match[0], exact: false };
    }
  }
  return null;
}

function routeFileCandidates(route = '') {
  let pathname = String(route).split(/[?#]/, 1)[0];
  try { pathname = decodeURIComponent(pathname); } catch { /* keep */ }
  const rel = pathname.replace(/^\/+/, '').replaceAll('\\', '/');
  const candidates = new Set();
  if (!rel) {
    candidates.add('index.html');
    candidates.add('index.htm');
  } else {
    candidates.add(rel);
    if (rel.endsWith('/')) {
      candidates.add(`${rel}index.html`);
      candidates.add(`${rel}index.htm`);
    } else if (!/\.[a-z0-9]+$/i.test(rel)) {
      candidates.add(`${rel}.html`);
      candidates.add(`${rel}.htm`);
      candidates.add(`${rel}/index.html`);
      candidates.add(`${rel}/index.htm`);
      candidates.add('index.html');
      candidates.add('index.htm');
    } else {
      candidates.add('index.html');
      candidates.add('index.htm');
    }
  }
  return candidates;
}

function orderFilesForRoute(files, route) {
  if (!files.length || !route) return files;
  const candidates = routeFileCandidates(route);
  if (!candidates.size) return files;
  const byRel = new Map();
  for (const file of files) {
    byRel.set(file.rel, file);
    const lower = file.rel.toLowerCase();
    if (!byRel.has(lower)) byRel.set(lower, file);
  }
  const ordered = [];
  const selected = new Set();
  for (const candidate of candidates) {
    const file = byRel.get(candidate) || byRel.get(candidate.toLowerCase());
    if (!file || selected.has(file)) continue;
    selected.add(file);
    ordered.push(file);
  }
  if (!ordered.length) return files;
  return [...ordered, ...files.filter((file) => !selected.has(file))];
}

function getOpeningTag(fragment) {
  const tagMatch = /<([a-zA-Z][\w:-]*)(\s[^>]*)?\/?>/.exec(fragment);
  if (!tagMatch) return null;
  return {
    tagName: tagMatch[1].toLowerCase(),
    tag: tagMatch[0],
    start: tagMatch.index,
    end: tagMatch.index + tagMatch[0].length,
    attributes: tagMatch[2] || '',
  };
}

function attrValue(tag, name) {
  const re = new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null;
}

function setAttribute(tag, name, value) {
  const attr = `${name}="${escapeAttr(value)}"`;
  const re = new RegExp(`\\s${escapeRegExp(name)}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'i');
  if (re.test(tag)) return tag.replace(re, ` ${attr}`);
  const close = tag.match(/\s*\/?>$/)?.[0] || '>';
  return tag.replace(/\s*\/?>$/, ` ${attr}${close}`);
}

function removeAttribute(tag, name) {
  const re = new RegExp(`\\s${escapeRegExp(name)}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'gi');
  return tag.replace(re, '');
}

function humanizeFilename(urlOrPath) {
  let value = String(urlOrPath || '');
  try { value = new URL(value, 'http://x').pathname; } catch { /* keep */ }
  const base = decodeURIComponent(value.split('/').pop() || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/@[0-9.]+x/gi, '')
    .replace(/[-_]?(?:\d{2,4}x\d{2,4})$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return humanize(base || 'image');
}

function deriveName(tag, fallback = 'Control') {
  const candidates = [
    attrValue(tag, 'placeholder'), attrValue(tag, 'aria-label'), attrValue(tag, 'title'),
    attrValue(tag, 'name'), attrValue(tag, 'id'), attrValue(tag, 'data-testid'),
  ].filter(Boolean);
  const autocomplete = attrValue(tag, 'autocomplete');
  const autoMap = {
    email: 'Email address', tel: 'Phone number', 'given-name': 'First name', 'family-name': 'Last name',
    name: 'Full name', organization: 'Organization', 'street-address': 'Street address',
    'address-line1': 'Address', 'postal-code': 'Postal code', country: 'Country', username: 'Username',
    'current-password': 'Password', 'new-password': 'New password', 'one-time-code': 'One-time code',
  };
  if (autocomplete && autoMap[autocomplete]) return autoMap[autocomplete];
  return humanize(candidates[0] || fallback);
}

function deriveLinkName(tag) {
  const title = attrValue(tag, 'title');
  if (title) return title;
  const href = attrValue(tag, 'href') || '';
  if (/^(?:#|javascript:)/i.test(href)) return 'Link';
  return humanizeFilename(href) || 'Link';
}

function deriveAlt(tag) {
  const aria = attrValue(tag, 'aria-label');
  if (aria) return { alt: '', note: 'The image already has aria-label; empty alt avoids duplicate announcement.' };
  const title = attrValue(tag, 'title');
  if (title) return { alt: title, note: 'Used the image title as a starting point.' };
  const src = attrValue(tag, 'src') || attrValue(tag, 'srcset') || '';
  if (!src || /^(?:data|blob):/i.test(src)) return null;
  const name = humanizeFilename(src);
  if (!name) return null;
  return { alt: name, note: 'Derived from the file name; confirm that it describes the image purpose in context.' };
}

function addStyleBlock(file, css, kind = 'agent') {
  if (!file || !['.html', '.htm'].includes(file.ext)) return null;
  const marker = `data-wcga-fix="${kind}"`;
  if (file.content.includes(marker)) return null;
  const block = `<style ${marker}>\n${css}\n</style>\n`;
  if (file.content.includes('</head>')) {
    return { file: file.rel, search: '</head>', replace: `${block}</head>` };
  }
  if (file.content.includes('</body>')) {
    return { file: file.rel, search: '</body>', replace: `${block}</body>` };
  }
  return null;
}

function patchForRule(finding, files, context) {
  const patches = [];
  const warnings = [];
  const nodes = (finding.nodes || []).slice(0, 6);
  const orderedFiles = orderFilesForRoute(files, context.pageRoute || '');

  const makePatch = (match, replace, explanation, confidence = 'medium', warning = '') => {
    if (!match || match.match === replace) return;
    patches.push({
      id: uid('patch'),
      findingId: finding.id,
      ruleId: finding.rule_id,
      file: match.file.rel,
      search: match.match,
      replace,
      explanation,
      confidence,
      warning,
      before: match.match,
      after: replace,
    });
  };

  for (const node of nodes) {
    const match = findMatch(orderedFiles, node.html);
    if (!match) continue;
    const opening = getOpeningTag(match.match);
    if (!opening) continue;
    const tag = opening.tag;
    const tagName = opening.tagName;

    switch (finding.rule_id) {
      case 'html-has-lang': {
        if (!['html'].includes(tagName)) break;
        const lang = context.lang || 'en';
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'lang', lang)), `Added lang="${lang}" to the html element.`, 'high', 'Confirm that this is the primary language of the page.');
        break;
      }
      case 'html-lang-valid': {
        if (tagName !== 'html') break;
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'lang', 'en')), 'Replaced the invalid language tag with lang="en".', 'medium', 'Confirm the correct BCP 47 language tag.');
        break;
      }
      case 'document-title': {
        // Handled at file level below.
        break;
      }
      case 'image-alt':
      case 'custom-alt-quality': {
        if (tagName !== 'img') break;
        const derived = deriveAlt(tag);
        if (!derived) {
          warnings.push(`Could not infer useful alt text for an image in ${match.file.rel}; add a human-written description or mark it decorative.`);
          break;
        }
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'alt', derived.alt)), `Added alt text: “${derived.alt || '(empty, decorative)'}”. ${derived.note}`, 'low', 'Alt text derived from source metadata. A human must confirm that it serves the image purpose in context.');
        break;
      }
      case 'label':
      case 'select-name':
      case 'input-button-name': {
        if (!['input', 'select', 'textarea'].includes(tagName)) break;
        const name = deriveName(tag, tagName === 'select' ? 'Select' : 'Field');
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'aria-label', name)), `Added aria-label="${name}".`, 'medium', 'Prefer a visible <label> when the design allows it.');
        break;
      }
      case 'button-name': {
        if (tagName !== 'button') break;
        const name = deriveName(tag, 'Button');
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'aria-label', name)), `Added aria-label="${name}".`, 'medium', 'Confirm that the label names the action, not the icon.');
        break;
      }
      case 'link-name': {
        if (tagName !== 'a') break;
        const name = deriveLinkName(tag);
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'aria-label', name)), `Added aria-label="${name}".`, 'low', 'Confirm that the label describes the destination.');
        break;
      }
      case 'frame-title': {
        if (tagName !== 'iframe' && tagName !== 'frame') break;
        const name = deriveName(tag, 'Embedded content');
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'title', name)), `Added title="${name}" to the frame.`, 'medium');
        break;
      }
      case 'aria-hidden-focus': {
        const cleaned = removeAttribute(tag, 'aria-hidden');
        if (cleaned !== tag) {
          makePatch(match, match.match.replace(tag, cleaned), 'Removed aria-hidden from a container that still contains focusable controls.', 'medium', 'Confirm the content is not meant to be hidden from assistive technology, or move the focusable controls outside the hidden region.');
        }
        break;
      }
      case 'heading-order': {
        if (!/^h[1-6]$/i.test(tagName)) break;
        const level = Number(tagName.slice(1));
        const targetLevel = Math.max(1, level - 1);
        if (targetLevel === level) break;
        const replacement = match.match
          .replace(new RegExp(`^<${tagName}\\b`, 'i'), `<h${targetLevel}`)
          .replace(new RegExp(`</${tagName}>\\s*$`, 'i'), `</h${targetLevel}>`);
        makePatch(match, replacement, `Changed <${tagName}> to <h${targetLevel}> so the heading outline does not skip a level.`, 'low', 'Check the document outline and the visual style; the CSS may target the original heading level.');
        break;
      }
      case 'custom-paste-block': {
        const cleaned = removeAttribute(tag, 'onpaste');
        if (cleaned !== tag) makePatch(match, match.match.replace(tag, cleaned), 'Removed the inline paste blocker so password managers and paste can work.', 'high');
        break;
      }
      case 'custom-autoplay': {
        if (!['video', 'audio'].includes(tagName)) break;
        makePatch(match, match.match.replace(tag, setAttribute(tag, 'muted', '')), 'Added muted to the autoplaying media element.', 'medium', 'If the audio is essential, add a visible pause and volume control instead.');
        break;
      }
      case 'meta-viewport': {
        if (tagName !== 'meta') break;
        const fixed = tag.replace(/\s*maximum-scale\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '').replace(/\s*user-scalable\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '');
        makePatch(match, match.match.replace(tag, fixed), 'Removed zoom restrictions from the viewport meta tag.', 'high');
        break;
      }
      default:
        break;
    }
  }

  // File-level patches
  if (finding.rule_id === 'document-title') {
    const html = orderedFiles.find((f) => ['.html', '.htm'].includes(f.ext));
    if (html) {
      const title = context.title || 'Page title';
      if (/<title[^>]*>\s*<\/title>/i.test(html.content)) {
        const match = /<title[^>]*>\s*<\/title>/i.exec(html.content)[0];
        makePatch({ file: html, match, index: html.content.indexOf(match) }, match.replace(/>\s*<\//, `>${title}</`), `Filled the empty page title with “${title}”.`, 'medium', 'Replace with a unique, descriptive title.');
      } else if (/<head[^>]*>/i.test(html.content)) {
        const match = /<head[^>]*>/i.exec(html.content)[0];
        makePatch({ file: html, match, index: html.content.indexOf(match) }, `${match}\n  <title>${title}</title>`, `Added a page title: “${title}”.`, 'medium', 'Replace the placeholder with a unique, descriptive title.');
      }
    }
  }

  if (finding.rule_id === 'target-size') {
    const selectors = nodes.map((n) => n.selector).filter(Boolean).filter((s) => !s.includes('>>>')).slice(0, 12);
    if (selectors.length) {
      const css = `/* WCAG 2.2 target size — review the visual result */\n${selectors.join(',\n')} {\n  min-inline-size: 24px;\n  min-block-size: 24px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}`;
      for (const file of orderedFiles.filter((f) => ['.html', '.htm'].includes(f.ext)).slice(0, 1)) {
        const block = addStyleBlock(file, css, 'target-size');
        if (block) makePatch({ file, match: block.search, index: file.content.indexOf(block.search) }, block.replace, 'Added a scoped minimum target size for the flagged controls.', 'medium', 'Run a visual regression check; increasing hit areas can shift tight layouts.');
      }
    }
  }

  if (finding.rule_id === 'color-contrast') {
    const selectors = nodes
      .map((node) => node.selector)
      .filter((selector) => selector && !selector.includes('>>>'))
      .slice(0, 10);
    if (selectors.length) {
      const html = orderedFiles.find((file) => ['.html', '.htm'].includes(file.ext));
      if (html) {
        const css = `/* WCAG contrast review — verify against the rendered background */\n${selectors.map((selector) => `${selector} {\n  color: #1f2937;\n}`).join('\n')}`;
        const block = addStyleBlock(html, css, `contrast-${finding.id}`);
        if (block) {
          makePatch(
            { file: html, match: block.search },
            block.replace,
            'Added a dark text override for the flagged low-contrast selectors.',
            'low',
            'Confirm that the new text color passes against the actual background, hover, focus and dark-mode surfaces. Fix the design token rather than only the rendered page.',
          );
        }
      }
    }
  }

  if (finding.rule_id === 'custom-reflow') {
    const html = orderedFiles.find((file) => ['.html', '.htm'].includes(file.ext));
    if (html) {
      const css = `@media (max-width: 480px) {\n  .card, .wide, .row {\n    width: 100%;\n    min-width: 0;\n    max-width: 100%;\n  }\n  .row { flex-wrap: wrap; }\n  table { display: block; overflow-x: auto; }\n  img, video, iframe { max-width: 100%; height: auto; }\n}`;
      const block = addStyleBlock(html, css, 'reflow');
      if (block) {
        makePatch(
          { file: html, match: block.search },
          block.replace,
          'Added a small-screen reflow guard for fixed-width cards, rows and media.',
          'medium',
          'Retest at 320 CSS px and at 200% zoom. The selectors are a general guard and may need project-specific widths.',
        );
      }
    }
  }

  if (finding.rule_id === 'custom-focus-visible') {
    const css = `:where(a, button, input, select, textarea, summary, [tabindex]):focus-visible {\n  outline: 3px solid #1a5cff;\n  outline-offset: 3px;\n}`;
    for (const file of files.filter((f) => ['.html', '.htm'].includes(f.ext)).slice(0, 1)) {
      const block = addStyleBlock(file, css, 'focus-visible');
      if (block) makePatch({ file, match: block.search, index: file.content.indexOf(block.search) }, block.replace, 'Added a high-contrast :focus-visible treatment.', 'medium', 'Check the outline against light, dark and brand-colored surfaces.');
    }
  }

  if (finding.rule_id === 'custom-skip-link') {
    const html = orderedFiles.find((f) => ['.html', '.htm'].includes(f.ext) && /<body[^>]*>/i.test(f.content));
    if (html) {
      const bodyMatch = /<body[^>]*>/i.exec(html.content)[0];
      const hasMain = /<main\b/i.test(html.content);
      if (hasMain) {
        let content = `${bodyMatch}\n  <a class="skip-link" href="#main">Skip to main content</a>`;
        const mainTag = /<main\b[^>]*>/i.exec(html.content)?.[0];
        let mainPatch = null;
        if (mainTag && !/\bid\s*=/i.test(mainTag)) {
          mainPatch = { search: mainTag, replace: mainTag.replace(/>$/, ' id="main">') };
        }
        makePatch({ file: html, match: bodyMatch, index: html.content.indexOf(bodyMatch) }, content, 'Added a skip link as the first element in the body.', 'medium', 'Add CSS to hide the link until it receives focus. Add tabindex="-1" to main if focus does not move.');
        if (mainPatch) {
          makePatch({ file: html, match: mainPatch.search, index: html.content.indexOf(mainPatch.search) }, mainPatch.replace, 'Added id="main" so the skip link has a target.', 'medium');
        }
      }
    }
  }

  return { patches, warnings };
}

export function buildLocalProposal({ audit, findings, pages, selectedFindingIds, sourceRoot }) {
  const selected = findings.filter((f) => selectedFindingIds.includes(f.id));
  const files = collectSourceFiles(sourceRoot);
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const patches = [];
  const snippets = [];
  const warnings = [];
  const targets = [];
  const seenPatch = new Set();

  for (const finding of selected) {
    const page = pageById.get(finding.page_id);
    const pageUrl = page?.url || '';
    targets.push({
      findingId: finding.id,
      ruleId: finding.rule_id,
      title: finding.title,
      severity: finding.severity,
      pageUrl,
      nodeCount: finding.nodes?.length || 0,
    });

    if (files.length) {
      const result = patchForRule(finding, files, {
        title: page?.title || 'Page title',
        lang: 'en',
        pageRoute: page?.route || (() => {
          try { return new URL(pageUrl).pathname; } catch { return ''; }
        })(),
      });
      for (const patch of result.patches) {
        const key = `${patch.file}|${patch.search}|${patch.replace}`;
        if (seenPatch.has(key)) continue;
        seenPatch.add(key);
        patches.push({ ...patch, pageUrl });
      }
      warnings.push(...result.warnings);
    }

    if (!patches.some((p) => p.findingId === finding.id || (p.ruleId === finding.rule_id && p.pageUrl === pageUrl))) {
      const recipe = getRecipe(finding.rule_id, finding);
      snippets.push({
        findingId: finding.id,
        ruleId: finding.rule_id,
        title: finding.title,
        summary: recipe.summary,
        code: recipe.code,
        steps: recipe.steps,
        warning: recipe.warning || '',
        pageUrl,
      });
    }
  }

  const uniqueWarnings = [...new Set(warnings)];
  const summary = patches.length
    ? `Drafted ${patches.length} source edit${patches.length === 1 ? '' : 's'} across ${new Set(patches.map((p) => p.file)).size} file${new Set(patches.map((p) => p.file)).size === 1 ? '' : 's'} for ${selected.length} finding${selected.length === 1 ? '' : 's'}. ${snippets.length ? `${snippets.length} finding${snippets.length === 1 ? ' needs' : 's need'} a human decision or a structural change.` : 'Every selected finding is covered by a source patch.'}`
    : sourceRoot
      ? `I could not safely locate a source edit for these findings. I prepared ${snippets.length} recipe${snippets.length === 1 ? '' : 's'} with exact guidance instead.`
      : 'No linked source folder is available. I prepared remediation recipes and code you can apply in your codebase or CMS.';

  return {
    mode: 'local',
    summary,
    patches,
    snippets,
    warnings: uniqueWarnings,
    targets,
    model: 'local fix engine',
  };
}

/** Validate and apply patches transactionally, with backups. */
export function applyPatches(sourceRoot, patches, proposalId) {
  if (!sourceRoot) throw new Error('This audit is not linked to a local source folder.');
  const root = path.resolve(sourceRoot);
  if (!fs.existsSync(root)) throw new Error('The linked source folder no longer exists.');
  if (!patches?.length) throw new Error('This proposal has no source patches to apply.');

  const contents = new Map();
  const backups = [];
  for (const patch of patches) {
    const abs = resolveInside(root, patch.file);
    if (!isPathInside(root, abs)) throw new Error('A patch tried to write outside the linked source folder.');
    if (!fs.existsSync(abs)) throw new Error(`Source file not found: ${patch.file}`);
    if (!SOURCE_EXTENSIONS.has(path.extname(abs).toLowerCase())) throw new Error(`Refusing to patch unsupported file type: ${patch.file}`);
    if (!contents.has(abs)) contents.set(abs, fs.readFileSync(abs, 'utf8'));
    const content = contents.get(abs);
    const first = content.indexOf(patch.search);
    if (first < 0) throw new Error(`The source changed since this proposal was drafted. Could not find the target text in ${patch.file}. Re-draft the fix.`);
    const second = content.indexOf(patch.search, first + 1);
    if (second >= 0) throw new Error(`The target text appears more than once in ${patch.file}. Refusing an ambiguous edit; re-draft with a more specific finding.`);
    contents.set(abs, content.slice(0, first) + patch.replace + content.slice(first + patch.search.length));
  }

  const backupRoot = path.join(BACKUP_DIR, proposalId);
  for (const abs of contents.keys()) {
    const rel = path.relative(root, abs);
    const backup = path.join(backupRoot, rel);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(abs, backup);
    backups.push({ file: rel.replaceAll('\\', '/'), backup: path.relative(BACKUP_DIR, backup).replaceAll('\\', '/') });
  }

  for (const [abs, content] of contents) {
    const tmp = `${abs}.wcga-tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, abs);
  }

  return {
    applied: patches.length,
    files: [...contents.keys()].map((abs) => path.relative(root, abs).replaceAll('\\', '/')),
    backups,
    backedUpAt: Date.now(),
  };
}
