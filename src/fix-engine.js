import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR } from './config.js';
import { getRecipe } from './recipes.js';
import { escapeAttr, humanize, isPathInside, resolveInside, truncate, uid } from './util.js';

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

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      try { return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''; } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      try { return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''; } catch { return ''; }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function countTextOccurrences(text, needle, stopAfter = 2) {
  if (!needle) return 0;
  let count = 0;
  let index = text.indexOf(needle);
  while (index !== -1 && count <= stopAfter) {
    count += 1;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

function htmlNodeClasses(node = {}) {
  const classes = new Set();
  const html = String(node.html || '');
  const opening = getOpeningTag(html)?.tag || html;
  const classValue = attrValue(opening, 'class');
  if (classValue) {
    for (const className of classValue.split(/\s+/)) {
      if (className && /^[A-Za-z0-9_-]+$/.test(className)) classes.add(className);
    }
  }
  const selector = String(node.selector || '');
  for (const match of selector.matchAll(/\.((?:\\.|[A-Za-z0-9_-])+)/g)) {
    const className = match[1].replace(/\\(.)/g, '$1');
    if (className && /^[A-Za-z0-9_-]+$/.test(className)) classes.add(className);
  }
  return classes;
}

function isAlphaColorValue(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  if (/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^;{}]*\/\s*(?:0?\.\d+|0(?:\.0+)?)\s*\)/i.test(text)) return true;
  const rgba = /^rgba\(\s*([^)]+)\)$/i.exec(text);
  if (rgba) {
    const parts = rgba[1].split(',');
    if (parts.length === 4 && Number.parseFloat(parts[3]) < 1) return true;
  }
  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(text);
  if (hex8 && hex8[2].toLowerCase() !== 'ff') return true;
  const hex4 = /^#([0-9a-f]{3})([0-9a-f])$/i.exec(text);
  if (hex4 && hex4[2].toLowerCase() !== 'f') return true;
  return false;
}

function makeAlphaColorOpaque(value) {
  let text = String(value || '').trim();
  // Modern slash syntax: rgb(var(--text-color)/.6) -> rgb(var(--text-color)).
  text = text.replace(/\s*\/\s*(?:0?\.\d+|0(?:\.0+)?)\s*(\))/i, '$1');
  text = text.replace(/^(rgba)\(([^)]*),\s*(?:0?\.\d+|0(?:\.0+)?)\s*\)$/i, (_, fn, args) => `rgb(${args})`);
  text = text.replace(/^(hsla)\(([^)]*),\s*(?:0?\.\d+|0(?:\.0+)?)\s*\)$/i, (_, fn, args) => `hsl(${args})`);
  text = text.replace(/^#([0-9a-f]{6})[0-9a-f]{2}$/i, (match) => {
    const alpha = match.slice(7).toLowerCase();
    return alpha === 'ff' ? match : `#${match.slice(1, 7)}`;
  });
  text = text.replace(/^#([0-9a-f]{3})[0-9a-f]$/i, (match) => {
    const alpha = match[4].toLowerCase();
    return alpha === 'f' ? match : `#${match.slice(1, 4)}`;
  });
  return text;
}

/**
 * Find a simple `.utility{ color: rgb(... / alpha) }` declaration in the
 * linked source. Raising the opacity of the shared design token fixes every
 * element that uses the utility across viewports instead of injecting one
 * selector override per affected node.
 */
function findClassAlphaColorRule(files, className) {
  if (!className) return null;
  const token = `.${className}`;
  for (const file of files) {
    if (!['.html', '.htm', '.css'].includes(file.ext)) continue;
    const content = file.content;
    let pos = 0;
    while ((pos = content.indexOf(token, pos)) !== -1) {
      const after = content[pos + token.length] || '';
      const before = pos > 0 ? content[pos - 1] : '';
      if (/[A-Za-z0-9_-]/.test(after) || after === '\\') { pos += token.length; continue; }
      if (before && /[A-Za-z0-9_-]/.test(before) && before !== '}' && before !== ',') { pos += token.length; continue; }
      let cursor = pos + token.length;
      while (/\s/.test(content[cursor] || '')) cursor += 1;
      if (content[cursor] !== '{') { pos += token.length; continue; }
      const close = content.indexOf('}', cursor + 1);
      if (close < 0 || close - cursor > 4000) { pos += token.length; continue; }
      const body = content.slice(cursor + 1, close);
      if (body.includes('{')) { pos += token.length; continue; }
      const decl = /(?:^|;)\s*color\s*:\s*([^;{}]+)(?=;|$)/i.exec(body);
      const rawValue = decl?.[1]?.trim();
      if (decl && rawValue && isAlphaColorValue(rawValue)) {
        const opaque = makeAlphaColorOpaque(rawValue);
        if (opaque && opaque !== rawValue) {
          const search = content.slice(pos, close + 1);
          if (countTextOccurrences(content, search) === 1) {
            const nextBody = body.replace(decl[0], decl[0].replace(rawValue, opaque));
            return {
              file,
              search,
              replace: `${token}{${nextBody}}`,
              className,
              rawValue,
              opaque,
            };
          }
        }
      }
      pos += token.length;
    }
  }
  return null;
}

function parseCssColor(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const hex = /#([0-9a-f]{3,8})\b/i.exec(text);
  if (hex) {
    let raw = hex[1];
    if (raw.length === 3 || raw.length === 4) raw = raw.slice(0, 3).split('').map((ch) => ch + ch).join('');
    else if (raw.length === 6 || raw.length === 8) raw = raw.slice(0, 6);
    if (raw.length === 6) {
      return {
        r: Number.parseInt(raw.slice(0, 2), 16),
        g: Number.parseInt(raw.slice(2, 4), 16),
        b: Number.parseInt(raw.slice(4, 6), 16),
      };
    }
  }
  const rgb = /rgba?\(\s*([^)]+)\)/i.exec(text);
  if (rgb) {
    const args = rgb[1].split(/[,\s/]+/).filter(Boolean);
    if (args.length >= 3 && args.slice(0, 3).every((part) => /^-?\d+(?:\.\d+)?%?$/.test(part))) {
      const channel = (part) => {
        const number = Number.parseFloat(part);
        return Math.max(0, Math.min(255, part.endsWith('%') ? Math.round(number * 2.55) : Math.round(number)));
      };
      return { r: channel(args[0]), g: channel(args[1]), b: channel(args[2]) };
    }
  }
  if (/\bwhite\b/i.test(text)) return { r: 255, g: 255, b: 255 };
  if (/\bblack\b/i.test(text)) return { r: 0, g: 0, b: 0 };
  return null;
}

function relativeLuminance({ r, g, b }) {
  const linear = (channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function bestContrastColor(background) {
  const black = { r: 0, g: 0, b: 0 };
  const white = { r: 255, g: 255, b: 255 };
  return contrastRatio(background, black) >= contrastRatio(background, white)
    ? { css: '#000000', rgb: black }
    : { css: '#ffffff', rgb: white };
}

function cssDeclarations(body) {
  const declarations = [];
  for (const part of String(body || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf(':');
    if (index <= 0) continue;
    const name = trimmed.slice(0, index).trim().toLowerCase();
    const value = trimmed.slice(index + 1).trim().replace(/\s*!important\s*$/i, '');
    declarations.push([name, value]);
  }
  return declarations;
}

function cssDeclarationValue(body, property) {
  const values = cssDeclarations(body).filter(([name]) => name === property).map(([, value]) => value);
  return values[0] || null;
}

function findCssVariableRawValues(content, name, limit = 12) {
  const needle = `--${name}`;
  const values = [];
  const seen = new Set();
  let pos = 0;
  let guard = 0;
  while (pos < content.length && guard < 6000) {
    const found = content.indexOf(needle, pos);
    if (found < 0) break;
    guard += 1;
    pos = found + needle.length;
    let cursor = pos;
    while (/\s/.test(content[cursor] || '')) cursor += 1;
    if (content[cursor] !== ':') continue;
    const before = found > 0 ? content[found - 1] : '';
    if (before && /[A-Za-z0-9_-]/.test(before)) continue;
    let end = cursor + 1;
    while (end < content.length && !/[;}{]/.test(content[end]) && end - cursor < 500) end += 1;
    const raw = content.slice(cursor + 1, end).replace(/\s*!important\s*$/i, '').trim();
    if (raw && !seen.has(raw)) {
      seen.add(raw);
      values.push(raw);
      if (values.length >= limit) break;
    }
  }
  return values;
}

function expandCssVariables(value, localVars, content, depth = 0, seen = new Set()) {
  if (depth > 6 || !value) return [value];
  const match = /var\(\s*--([A-Za-z0-9_-]+)\s*(?:,\s*([^()]*))?\)/.exec(value);
  if (!match) return [value];
  const name = match[1];
  let candidates = [];
  if (localVars.has(name)) candidates = [localVars.get(name)];
  if (!candidates.length) candidates = findCssVariableRawValues(content, name);
  if (!candidates.length && match[2] != null) candidates = [match[2].trim()];
  if (!candidates.length) return [value];
  const output = [];
  for (const candidate of candidates.slice(0, 8)) {
    const seenKey = `${name}=${candidate}`;
    if (seen.has(seenKey)) continue;
    const nextSeen = new Set(seen);
    nextSeen.add(seenKey);
    for (const expandedCandidate of expandCssVariables(candidate, localVars, content, depth + 1, nextSeen)) {
      const replaced = value.replace(match[0], expandedCandidate);
      for (const resolved of expandCssVariables(replaced, localVars, content, depth + 1, nextSeen)) {
        output.push(resolved);
      }
    }
  }
  return [...new Set(output)].slice(0, 16);
}

function cssRuleBodiesForToken(content, token, limit = 12) {
  const bodies = [];
  const seen = new Set();
  let pos = 0;
  let guard = 0;
  while (pos < content.length && guard < 3000) {
    const found = content.indexOf(token, pos);
    if (found < 0) break;
    guard += 1;
    pos = found + token.length;
    const after = content[pos] || '';
    const before = found > 0 ? content[found - 1] : '';
    if (/[A-Za-z0-9_-]/.test(after) || after === '\\') continue;
    if (before && /[A-Za-z0-9_-]/.test(before) && before !== '}' && before !== ',' && before !== ';' && before !== '{') continue;
    let brace = -1;
    const scanEnd = Math.min(content.length, pos + 360);
    for (let index = pos; index < scanEnd; index += 1) {
      const ch = content[index];
      if (ch === '{') { brace = index; break; }
      if (ch === '}' || ch === ';') break;
    }
    if (brace < 0) continue;
    const close = content.indexOf('}', brace + 1);
    if (close < 0 || close - brace > 6000) { pos = brace + 1; continue; }
    const body = content.slice(brace + 1, close);
    if (body.includes('{')) continue;
    if (!seen.has(body)) {
      seen.add(body);
      bodies.push(body);
      if (bodies.length >= limit) break;
    }
    pos = close + 1;
  }
  return bodies;
}

function openingTagInfoAt(content, start) {
  if (content[start] !== '<') return null;
  let quote = '';
  let end = start + 1;
  const maxEnd = Math.min(content.length, start + 1_500_000);
  while (end < maxEnd) {
    const ch = content[end];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return { start, end: end + 1, tag: content.slice(start, end + 1) };
    }
    end += 1;
  }
  return null;
}

function sourceParentClasses(content, node) {
  const opening = getOpeningTag(String(node.html || ''));
  if (!opening) return [];
  const tagName = opening.tagName;
  if (!tagName || !/^[a-z][\w-]*$/i.test(tagName)) return [];
  const wantedClasses = (attrValue(opening.tag, 'class') || '').split(/\s+/).filter(Boolean);
  const wantedId = attrValue(opening.tag, 'id');
  const re = new RegExp(`<${escapeRegExp(tagName)}\\b`, 'gi');
  let match;
  let checked = 0;
  while ((match = re.exec(content)) && checked < 80) {
    checked += 1;
    const info = openingTagInfoAt(content, match.index);
    if (!info) continue;
    const tag = info.tag;
    if (wantedId && attrValue(tag, 'id') !== wantedId) continue;
    const sourceClasses = (attrValue(tag, 'class') || '').split(/\s+/).filter(Boolean);
    if (wantedClasses.length && !wantedClasses.some((name) => sourceClasses.includes(name))) continue;
    // Include the nearest preceding opening button-like ancestor class so
    // components whose color/background come from a parent control are resolved.
    const before = content.slice(Math.max(0, info.start - 900), info.start);
    const parentRe = /<([a-zA-Z][\w-]*)\b([^>]*)>/g;
    let last = null;
    let parentMatch;
    while ((parentMatch = parentRe.exec(before))) last = parentMatch;
    if (!last) return [];
    return (parseAttributes(last[2]).find(([name]) => name === 'class')?.[1] || '')
      .split(/\s+/)
      .filter((name) => name && /^[A-Za-z0-9_-]+$/.test(name));
  }
  return [];
}

function parseAttributes(attributeText) {
  const attrs = [];
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = re.exec(attributeText || ''))) {
    attrs.push([match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '']);
  }
  return attrs;
}

function bodyColorPairs(content, body) {
  const localVars = new Map();
  for (const [name, value] of cssDeclarations(body)) {
    if (name.startsWith('--')) localVars.set(name.slice(2), value);
  }
  const bgRaw = cssDeclarationValue(body, 'background-color') || cssDeclarationValue(body, 'background');
  const fgRaw = cssDeclarationValue(body, 'color');
  if (!bgRaw || /^(?:none|transparent|inherit|initial|unset)\b/i.test(bgRaw)) return [];
  const bgValues = expandCssVariables(bgRaw, localVars, content);
  const fgValues = fgRaw ? expandCssVariables(fgRaw, localVars, content) : [''];
  const pairs = [];
  for (const bgValue of bgValues) {
    const background = parseCssColor(bgValue);
    if (!background) continue;
    for (const fgValue of fgValues) {
      const foreground = fgValue ? parseCssColor(fgValue) : null;
      pairs.push({ background, foreground });
    }
  }
  return pairs;
}

/**
 * Infer a passing text color for a flagged contrast selector. The engine reads
 * literal CSS rules and custom properties from the linked source; when the
 * original foreground/background pair fails AA, it picks black or white for
 * the known background rather than blindly applying a mid-tone dark color.
 */
function inferContrastTextColor(content, node) {
  const opening = getOpeningTag(String(node.html || ''));
  if (!opening) return null;
  const selectors = [];
  const id = attrValue(opening.tag, 'id');
  if (id && /^[A-Za-z0-9_-]+$/.test(id)) selectors.push(`#${id}`);
  const ownClasses = (attrValue(opening.tag, 'class') || '').split(/\s+/).filter((name) => /^[A-Za-z0-9_-]+$/.test(name));
  for (const className of ownClasses) selectors.push(`.${className}`);
  for (const className of sourceParentClasses(content, node)) selectors.push(`.${className}`);
  const seenBodies = new Set();
  for (const selector of selectors) {
    for (const body of cssRuleBodiesForToken(content, selector)) {
      if (seenBodies.has(body)) continue;
      seenBodies.add(body);
      const pairs = bodyColorPairs(content, body);
      if (!pairs.length) continue;
      const failing = pairs.find(({ background, foreground }) => (
        foreground && contrastRatio(background, foreground) < 4.5
      ));
      const chosenPair = failing || pairs[0];
      if (!chosenPair) continue;
      const chosen = bestContrastColor(chosenPair.background);
      return { css: chosen.css, inferred: true, selector };
    }
  }
  return null;
}

function contrastOverrideCss(selectors, content, nodes) {
  const rules = [];
  let inferredCount = 0;
  let fallbackCount = 0;
  for (let index = 0; index < selectors.length; index += 1) {
    const selector = selectors[index];
    const node = nodes[index];
    const inferred = inferContrastTextColor(content, node);
    if (inferred) inferredCount += 1;
    else fallbackCount += 1;
    const color = inferred?.css || '#000000';
    // With a known background, choosing black or white guarantees at least
    // the AA threshold. If the stylesheet could not be resolved, also set a
    // white backdrop so the black override cannot land on a dark surface.
    rules.push(
      inferred
        ? `${selector} {\n  color: ${color} !important;\n}`
        : `${selector} {\n  color: #000000 !important;\n  background-color: #ffffff !important;\n}`,
    );
  }
  if (!rules.length) return { css: '', inferredCount, fallbackCount };
  const css = `/* WCAG contrast repair — colors derived from linked styles where available */\n${rules.join('\n')}`;
  return { css, inferredCount, fallbackCount };
}

function findRedundantAltMatch(finding, orderedFiles) {
  const htmlFile = orderedFiles.find((file) => ['.html', '.htm'].includes(file.ext));
  if (!htmlFile) return null;
  for (const node of finding.nodes || []) {
    const opening = getOpeningTag(String(node.html || ''));
    if (!opening || opening.tagName !== 'img') continue;
    const alt = attrValue(opening.tag, 'alt');
    if (!alt || !alt.trim()) continue;
    const decodedAlt = decodeHtmlEntities(alt).trim();
    if (decodedAlt.length < 3) continue;
    const wantedClasses = (attrValue(opening.tag, 'class') || '').split(/\s+/).filter(Boolean);
    const wantedId = attrValue(opening.tag, 'id');
    const content = htmlFile.content;
    const re = /<img\b/gi;
    let match;
    while ((match = re.exec(content))) {
      const info = openingTagInfoAt(content, match.index);
      if (!info) continue;
      const tag = info.tag;
      const rawAlt = attrValue(tag, 'alt');
      if (rawAlt == null || decodeHtmlEntities(rawAlt).trim() !== decodedAlt) continue;
      if (wantedId && attrValue(tag, 'id') !== wantedId) continue;
      const classes = (attrValue(tag, 'class') || '').split(/\s+/).filter(Boolean);
      if (wantedClasses.length && !wantedClasses.some((name) => classes.includes(name))) continue;
      const before = decodeHtmlEntities(content.slice(Math.max(0, info.start - 1800), info.start));
      const after = decodeHtmlEntities(content.slice(info.end, Math.min(content.length, info.end + 900)));
      if (!`${before} ${after}`.includes(decodedAlt)) continue;
      const fixedTag = setAttribute(tag, 'alt', '');
      if (fixedTag === tag) continue;
      const altAttribute = /\balt\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i.exec(tag);
      if (altAttribute && countTextOccurrences(content, altAttribute[0]) === 1) {
        // An entity-preserving minimal search matched the real minified source.
        return {
          file: htmlFile,
          search: altAttribute[0],
          replace: 'alt=""',
          decodedAlt,
          fallback: false,
        };
      }
      if (countTextOccurrences(content, tag) === 1) {
        return {
          file: htmlFile,
          search: tag,
          replace: fixedTag,
          decodedAlt,
          fallback: true,
        };
      }
    }
  }
  return null;
}

function patchForRule(finding, files, context) {
  const patches = [];
  const warnings = [];
  const allNodes = Array.isArray(finding.nodes) ? finding.nodes : [];
  const nodes = allNodes.slice(0, 80);
  const orderedFiles = orderFilesForRoute(files, context.pageRoute || '');

  const makePatch = (match, replace, explanation, confidence = 'medium', warning = '', extra = {}) => {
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
      ...extra,
    });
  };

  if (finding.rule_id === 'label-content-name-mismatch') {
    const htmlFile = orderedFiles.find((file) => ['.html', '.htm'].includes(file.ext));
    if (htmlFile) {
      for (const node of nodes) {
        const opening = getOpeningTag(String(node.html || ''));
        if (!opening) continue;
        const tagName = opening.tagName;
        if (!tagName || !/^[a-z][\w-]*$/i.test(tagName)) continue;
        const sourceAriaLabel = attrValue(opening.tag, 'aria-label');
        if (!sourceAriaLabel) continue;
        const wantedClasses = (attrValue(opening.tag, 'class') || '').split(/\s+/).filter(Boolean);
        const wantedId = attrValue(opening.tag, 'id');
        const content = htmlFile.content;
        const re = new RegExp(`<${escapeRegExp(tagName)}\\b`, 'gi');
        let match;
        let checked = 0;
        while ((match = re.exec(content)) && checked < 120) {
          checked += 1;
          const info = openingTagInfoAt(content, match.index);
          if (!info) continue;
          const tag = info.tag;
          const ariaLabel = attrValue(tag, 'aria-label');
          if (!ariaLabel) continue;
          if (wantedId && attrValue(tag, 'id') !== wantedId) continue;
          const classes = (attrValue(tag, 'class') || '').split(/\s+/).filter(Boolean);
          if (wantedClasses.length && !wantedClasses.some((name) => classes.includes(name))) continue;
          const closeIndex = content.toLowerCase().indexOf(`</${tagName.toLowerCase()}`, info.end);
          if (closeIndex < 0 || closeIndex - info.end > 20000) continue;
          const inner = decodeHtmlEntities(content.slice(info.end, closeIndex).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
          if (!inner) continue;
          const fixedTag = removeAttribute(tag, 'aria-label');
          if (fixedTag === tag) continue;
          const search = countTextOccurrences(content, tag) === 1 ? tag : null;
          if (!search) continue;
          makePatch(
            { file: htmlFile, match: search },
            fixedTag,
            `Removed aria-label “${truncate(ariaLabel, 80)}” because it did not contain the visible button text. The accessible name now comes from the visible text${inner.length > 80 ? ' and existing hidden description' : ''}.`,
            'medium',
            'Confirm the element’s visible text and any sr-only description still name the action clearly after removing aria-label.',
            { coversNodes: Math.max(1, nodes.length) },
          );
          break;
        }
      }
    }
    if (!patches.length) warnings.push('Could not locate the exact aria-label and visible text in the linked source for this label-in-name finding.');
    return { patches, warnings };
  }

  if (finding.rule_id === 'image-redundant-alt') {
    const redundant = findRedundantAltMatch(finding, orderedFiles);
    if (redundant) {
      makePatch(
        { file: redundant.file, match: redundant.search },
        redundant.replace,
        `Emptied redundant alt text (“${redundant.decodedAlt}”) because the same name is announced next to the image.`,
        'medium',
        'Confirm that the adjacent text still names the image or its link and that the image does not add separate information.',
        { coversNodes: Math.max(1, nodes.length) },
      );
    } else {
      warnings.push('Could not locate the exact image alt attribute in the linked source. The alt text may be generated by a template or component.');
    }
    return { patches, warnings };
  }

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
    const selectors = [...new Set(nodes.map((n) => n.selector).filter(Boolean).filter((s) => !s.includes('>>>')))].slice(0, 80);
    if (selectors.length) {
      const css = `/* WCAG 2.2 target size — review the visual result */\n${selectors.join(',\n')} {\n  min-inline-size: 24px;\n  min-block-size: 24px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}`;
      for (const file of orderedFiles.filter((f) => ['.html', '.htm'].includes(f.ext)).slice(0, 1)) {
        const block = addStyleBlock(file, css, 'target-size');
        if (block) makePatch({ file, match: block.search, index: file.content.indexOf(block.search) }, block.replace, 'Added a scoped minimum target size for the flagged controls.', 'medium', 'Run a visual regression check; increasing hit areas can shift tight layouts.', { coversNodes: nodes.length });
      }
    }
  }

  if (finding.rule_id === 'color-contrast') {
    if (finding.layer === 'review' || finding.severity === 'review') {
      warnings.push('Possible contrast issues from the review layer can depend on images, gradients or nested backgrounds; they are left as manual-review guidance instead of blind color overrides.');
      return { patches, warnings };
    }
    // A theme utility such as .text-subdued is often repeated on dozens of
    // elements across all three viewports. Repair the shared CSS declaration
    // first, then add one small override block only for elements the utility
    // does not cover. This avoids one duplicate style block per viewport.
    const classes = new Map();
    for (const node of nodes) {
      for (const className of htmlNodeClasses(node)) {
        classes.set(className, (classes.get(className) || 0) + 1);
      }
    }
    const rankedClasses = [...classes.entries()]
      .filter(([className, count]) => className.length >= 3 && count >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 16);
    const coveredNodes = new Set();
    let tokenPatches = 0;
    for (const [className] of rankedClasses) {
      if (tokenPatches >= 3) break;
      const rule = findClassAlphaColorRule(files, className);
      if (!rule) continue;
      const matching = nodes
        .map((node, index) => ({ node, index }))
        .filter(({ node }) => htmlNodeClasses(node).has(className) || String(node.selector || '').includes(`.${className}`));
      if (!matching.length) continue;
      makePatch(
        { file: rule.file, match: rule.search },
        rule.replace,
        `Raised the shared .${className} text color from ${rule.rawValue} to ${rule.opaque} so every affected instance inherits an opaque, higher-contrast token.`,
        'medium',
        `Confirm the .${className} design token against light, dark, hover and disabled surfaces.`,
        { coversNodes: matching.length },
      );
      for (const { index } of matching) coveredNodes.add(index);
      tokenPatches += 1;
    }

    const residual = nodes
      .map((node, index) => ({ node, index }))
      .filter(({ index, node }) => !coveredNodes.has(index) && node.selector && !String(node.selector).includes('>>>'));
    const selectors = [];
    const selectorNodes = [];
    const seenSelectors = new Set();
    for (const { node } of residual) {
      const selector = String(node.selector || '').trim();
      if (!selector || seenSelectors.has(selector)) continue;
      seenSelectors.add(selector);
      selectors.push(selector);
      selectorNodes.push(node);
    }
    if (selectors.length) {
      const html = orderedFiles.find((file) => ['.html', '.htm'].includes(file.ext));
      if (html) {
        const override = contrastOverrideCss(selectors, html.content, selectorNodes);
        if (override.css) {
          const block = addStyleBlock(html, override.css, 'contrast-overrides');
          if (block) {
            makePatch(
              { file: html, match: block.search },
              block.replace,
              `Added passing text colors for ${selectors.length} remaining contrast selector${selectors.length === 1 ? '' : 's'}; ${override.inferredCount} derived from the linked stylesheet${override.fallbackCount ? `, ${override.fallbackCount} with a safe fallback background` : ''}.`,
              override.fallbackCount ? 'low' : 'medium',
              override.fallbackCount
                ? 'For selectors whose background could not be derived, the patch adds black text on a white background. Confirm the visual result and simplify the design token rather than keeping the override.'
                : 'Confirm the derived text colors against the actual background, hover, focus and dark-mode surfaces.',
              { coversNodes: residual.length },
            );
          }
        }
      }
    }
    if (!patches.length) {
      warnings.push('Could not find a shared color token or a safe selector override for the flagged contrast elements.');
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
    const css = `/* Make keyboard focus visible on native controls, links and custom elements */\n:focus,\n:focus-visible {\n  outline: 3px solid #1a5cff !important;\n  outline-offset: 3px !important;\n}`;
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
  const seenPatch = new Map();

  // Batch review-layer contrast incompletes across viewports into one
  // deterministic high-contrast fallback style block. Axe cannot calculate
  // contrast over transparent headers, gradients or embedded forms; black on
  // white guarantees 21:1 and is flagged low confidence for visual review.
  const reviewContrastFindings = selected.filter((finding) => (
    finding.rule_id === 'color-contrast'
    && (finding.severity === 'review' || finding.layer === 'review')
    && (finding.nodes?.length || 0) > 0
  ));
  if (files.length && reviewContrastFindings.length) {
    const htmlFile = files.find((file) => ['.html', '.htm'].includes(file.ext));
    const selectorSet = new Set();
    for (const finding of reviewContrastFindings) {
      for (const node of finding.nodes || []) {
        const selector = String(node.selector || '').trim();
        if (selector && !selector.includes('>>>')) selectorSet.add(selector);
      }
    }
    const selectors = [...selectorSet].sort();
    if (htmlFile && selectors.length) {
      const css = `/* WCAG review contrast fallback — black text on a white surface guarantees 21:1 contrast for elements axe could not calculate */\n${selectors.map((selector) => `${selector} {\n  color: #000000 !important;\n  background-color: #ffffff !important;\n}`).join('\n')}`;
      const block = addStyleBlock(htmlFile, css, 'contrast-review');
      if (block) {
        const ids = reviewContrastFindings.map((finding) => finding.id);
        const maxNodes = Math.max(...reviewContrastFindings.map((finding) => finding.nodes?.length || 1));
        const nextPatch = {
          id: uid('patch'),
          findingId: ids[0],
          ruleId: 'color-contrast',
          file: htmlFile.rel,
          search: block.search,
          replace: block.replace,
          explanation: `Added a high-contrast black-on-white fallback for ${selectors.length} review-layer contrast element${selectors.length === 1 ? '' : 's'} that axe could not calculate over transparent or image backgrounds.`,
          confidence: 'low',
          warning: 'This guarantees contrast but may visibly restyle header, footer or embedded-form elements. Review the before/after and confirm the design.',
          before: block.search,
          after: block.replace,
          pageUrl: pageById.get(reviewContrastFindings[0].page_id)?.url || '',
          coversFindingIds: ids,
          coversNodes: maxNodes,
        };
        seenPatch.set(`${nextPatch.file}|${nextPatch.search}|${nextPatch.replace}`, nextPatch);
        patches.push(nextPatch);
      }
    }
  }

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

    const handledByReviewBatch = finding.rule_id === 'color-contrast'
      && (finding.severity === 'review' || finding.layer === 'review');
    if (files.length && !handledByReviewBatch) {
      const result = patchForRule(finding, files, {
        title: page?.title || 'Page title',
        lang: 'en',
        pageRoute: page?.route || (() => {
          try { return new URL(pageUrl).pathname; } catch { return ''; }
        })(),
      });
      for (const patch of result.patches) {
        const key = `${patch.file}|${patch.search}|${patch.replace}`;
        const existing = seenPatch.get(key);
        if (existing) {
          // The same source edit can cover the same finding in another
          // viewport. Keep one patch, but record all findings it resolves.
          const covered = new Set([existing.findingId, ...(existing.coversFindingIds || []), finding.id]);
          existing.coversFindingIds = [...covered].filter(Boolean);
          existing.coversNodes = Math.max(Number(existing.coversNodes) || 1, Number(patch.coversNodes) || 1);
          continue;
        }
        const nextPatch = {
          ...patch,
          pageUrl,
          coversFindingIds: [...new Set([finding.id, ...(patch.coversFindingIds || [])].filter(Boolean))],
        };
        seenPatch.set(key, nextPatch);
        patches.push(nextPatch);
      }
      warnings.push(...result.warnings);
    }

    const covered = patches.some((patch) => (
      patch.findingId === finding.id || (patch.coversFindingIds || []).includes(finding.id)
    ));
    if (!covered) {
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
