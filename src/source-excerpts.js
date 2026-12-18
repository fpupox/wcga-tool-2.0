// Build compact, high-signal source context for the LLM. Small files are sent in
// full; large files (for example a single uploaded 15 MB HTML document) contribute
// excerpts around tokens taken from the selected findings, so the model can still
// see the relevant markup and CSS without receiving the entire file.

const CONTEXT_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.vue', '.svelte', '.php', '.cshtml', '.razor', '.twig', '.njk', '.nunjucks', '.liquid', '.ejs', '.hbs',
]);

const SKIP_ATTRS = new Set([
  'type', 'role', 'tabindex', 'aria-expanded', 'aria-haspopup', 'aria-hidden', 'width', 'height',
  'viewbox', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'focusable',
  'loading', 'decoding', 'sizes', 'srcset', 'xmlns', 'version', 'preserveaspectratio', 'aria-current',
]);
const PREFERRED_ATTR_WEIGHTS = {
  id: 88,
  'aria-label': 82,
  'aria-labelledby': 78,
  'aria-describedby': 74,
  class: 74,
  alt: 70,
  title: 66,
  href: 64,
  'aria-controls': 62,
  placeholder: 62,
  name: 58,
  for: 58,
  src: 58,
  action: 56,
  value: 54,
  style: 44,
};
const EXCERPT_BEFORE = 700;
const EXCERPT_AFTER = 1500;
const EXCERPT_OVERLAP = 600;
const EXCERPT_GAP = 120;
const EXCERPT_OVERHEAD = 160;

function codePoint(value) {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return '';
  try { return String.fromCodePoint(value); } catch { return ''; }
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => codePoint(Number(dec)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function encodeEntities(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeToken(value, { preserveWhitespace = false } = {}) {
  let text = String(value ?? '').replaceAll('\u00a0', ' ');
  if (!preserveWhitespace) text = text.replace(/\s+/g, ' ');
  return text.trim();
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

/** Extract searchable source tokens from one axe node. */
export function sourceTokensForNode(node = {}, { limit = 18 } = {}) {
  const tokens = [];
  const seen = new Set();
  const push = (normalized, weight) => {
    if (normalized.length < 3 || normalized.length > 260) return;
    if (/^(?:data|blob):/i.test(normalized)) return;
    if (/^(?:true|false|null|undefined|none|auto|inherit|initial|self)$/i.test(normalized)) return;
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(normalized)) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tokens.push({ value: normalized, weight });
  };
  const add = (value, weight, options = {}) => {
    const normalized = normalizeToken(value, options);
    push(normalized, weight);
    if (normalized.startsWith('<')) return;
    // axe's normalized html decodes entities while the source may contain
    // &amp;, &#39;, etc. Keep both forms so either can find the real file.
    const decoded = normalizeToken(decodeEntities(normalized), options);
    if (decoded !== normalized) push(decoded, Math.max(20, weight - 1));
    const encoded = normalizeToken(encodeEntities(decoded || normalized), options);
    if (encoded !== normalized) push(encoded, Math.max(20, weight - 1));
  };

  const html = String(node.html || '').trim();
  if (!html) return [];

  if (html.length <= 600) add(html, 100, { preserveWhitespace: true });
  const openingMatch = /^<([a-zA-Z][\w:-]*)([^>]*)>/.exec(html);
  if (openingMatch) {
    const opening = openingMatch[0];
    if (opening.length <= 900) add(opening, 88, { preserveWhitespace: true });

    for (const [name, rawValue] of parseAttributes(openingMatch[2] || '')) {
      const value = normalizeToken(rawValue);
      const decoded = normalizeToken(decodeEntities(rawValue));
      if (name === 'class') {
        add(rawValue, PREFERRED_ATTR_WEIGHTS.class);
        for (const className of decoded.split(/\s+/)) {
          if (className.length >= 3 && className.length <= 80) add(className, 48);
        }
        continue;
      }
      if (SKIP_ATTRS.has(name) || name === 'class') continue;
      if (name.startsWith('on')) continue;
      let weight = PREFERRED_ATTR_WEIGHTS[name];
      if (name.startsWith('data-')) weight = weight ?? 60;
      if (name.startsWith('aria-') && weight == null) weight = 52;
      if (!weight) continue;
      add(value, weight);
      if (decoded && decoded !== value) add(decoded, Math.max(20, weight - 2));
    }
  }

  // Visible text is often the best bridge between axe's serialized node and
  // the original markup when attributes were normalized by the browser.
  for (const chunk of html.split(/<[^>]*>/g)) {
    const text = normalizeToken(chunk);
    if (text.length < 3) continue;
    if (text.length <= 220) add(text, 60);
    const decoded = normalizeToken(decodeEntities(text));
    if (decoded.length >= 3 && decoded.length <= 220 && decoded !== text) add(decoded, 57);
  }

  const selector = String(node.selector || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/::?[\w-]+(?:\([^)]*\))?/g, ' ');
  for (const match of selector.matchAll(/\.((?:\\.|[A-Za-z0-9_-])+)/g)) {
    const className = match[1].replace(/\\(.)/g, '$1');
    if (className.length >= 4 && className.length <= 80) add(className, 42);
  }
  for (const match of selector.matchAll(/#((?:\\.|[A-Za-z0-9_-])+)/g)) {
    const id = match[1].replace(/\\(.)/g, '$1');
    if (id.length >= 3 && id.length <= 100) add(id, 72);
  }

  return tokens
    .sort((a, b) => b.weight - a.weight || b.value.length - a.value.length)
    .slice(0, limit);
}

function excerptText(content, start, end) {
  const prefix = start > 0 ? `[${start} source characters omitted]\n` : '';
  const suffix = end < content.length ? `\n[${content.length - end} source characters omitted]` : '';
  return `${prefix}${content.slice(start, end)}${suffix}`;
}

function fallbackExcerpt(content, maxChars) {
  if (!maxChars || maxChars < 200) return '';
  const bodyIndex = content.search(/<body\b/i);
  const anchor = bodyIndex > 0 && bodyIndex < content.length - 200 ? bodyIndex : 0;
  const start = Math.max(0, anchor - (bodyIndex > 0 ? 400 : 0));
  const end = Math.min(content.length, start + Math.max(200, maxChars - 100));
  return excerptText(content, start, end);
}

function boundedExcerpts(content, queries, maxChars) {
  const bodyIndex = content.search(/<body\b/i);
  const positionsCache = new Map();
  const positionsFor = (token) => {
    if (positionsCache.has(token)) return positionsCache.get(token);
    const positions = [];
    let index = content.indexOf(token);
    while (index >= 0 && positions.length < 6) {
      positions.push(index);
      index = content.indexOf(token, index + token.length);
    }
    // A class token often appears in an embedded stylesheet before any markup.
    // Include its first body occurrence so the excerpt also shows the element
    // the finding actually points at.
    if (bodyIndex > 0) {
      const bodyOccurrence = content.indexOf(token, bodyIndex);
      if (bodyOccurrence >= 0 && !positions.includes(bodyOccurrence)) {
        if (positions.length > 1) positions.splice(1, 0, bodyOccurrence);
        else positions.push(bodyOccurrence);
      }
    }
    positionsCache.set(token, positions);
    return positions;
  };

  const candidates = [];
  const wouldOverlap = (start, end) => candidates.some((candidate) => (
    Math.min(end, candidate.end) - Math.max(start, candidate.start) > EXCERPT_OVERLAP
  ));
  const addCandidate = (position, token, weight) => {
    const start = Math.max(0, position - EXCERPT_BEFORE);
    const end = Math.min(content.length, position + token.length + EXCERPT_AFTER);
    if (wouldOverlap(start, end)) return false;
    candidates.push({ start, end, weight });
    return true;
  };

  let full = false;
  for (const nodeTokens of queries) {
    let addedForNode = 0;
    for (const token of nodeTokens) {
      if (addedForNode >= 2 || full) break;
      for (const position of positionsFor(token.value)) {
        if (addedForNode >= 2) break;
        if (addCandidate(position, token.value, token.weight)) {
          addedForNode += 1;
          if (candidates.length >= 110) { full = true; break; }
        }
      }
    }
    if (full) break;
  }

  if (!candidates.length) return fallbackExcerpt(content, maxChars);
  candidates.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const candidate of candidates) {
    const last = merged.at(-1);
    if (last && candidate.start <= last.end + EXCERPT_GAP) {
      last.end = Math.max(last.end, candidate.end);
      last.weight = Math.max(last.weight, candidate.weight);
    } else {
      merged.push({ ...candidate });
    }
  }

  merged.sort((a, b) => b.weight - a.weight
    || (b.end - b.start) - (a.end - a.start)
    || a.start - b.start);
  const chosen = [];
  let used = 0;
  for (const range of merged) {
    const length = range.end - range.start;
    if (used + length + EXCERPT_OVERHEAD > maxChars) continue;
    chosen.push(range);
    used += length + EXCERPT_OVERHEAD;
  }
  if (!chosen.length) return fallbackExcerpt(content, maxChars);
  chosen.sort((a, b) => a.start - b.start);
  return chosen.map((range) => excerptText(content, range.start, range.end)).join('\n\n');
}

/**
 * Render source file context under a total character budget.
 * files: [{ rel, ext, content }]
 * findings: full finding objects with nodes (html + selector)
 */
export function buildSourceContext(files = [], { findings = [], maxTotal = 90_000, maxFile = 24_000 } = {}) {
  const queries = [];
  for (const finding of findings) {
    for (const node of (finding.nodes || []).slice(0, 4)) {
      const tokens = sourceTokensForNode(node);
      if (tokens.length) queries.push(tokens);
    }
  }

  const largeFileCount = files.filter((file) => (
    file && typeof file.content === 'string'
    && CONTEXT_EXTENSIONS.has(String(file.ext || '').toLowerCase())
    && file.content.length > maxFile
  )).length;
  const largeFileBudget = largeFileCount
    ? Math.max(14_000, largeFileCount === 1
      ? Math.floor(maxTotal * 0.6)
      : Math.floor(maxTotal / Math.max(largeFileCount + 1, 2)))
    : 0;

  const sections = [];
  let used = 0;
  for (const file of files) {
    if (!file || typeof file.content !== 'string') continue;
    const ext = String(file.ext || '').toLowerCase();
    if (!CONTEXT_EXTENSIONS.has(ext)) continue;
    const rel = String(file.rel || 'source-file');
    const separator = sections.length ? 2 : 0;
    const room = maxTotal - used - separator;
    if (room < 500) break;

    if (file.content.length <= maxFile) {
      const header = `--- FILE: ${rel} ---\n`;
      if (header.length + 200 > room) continue;
      let content = file.content;
      if (content.length > room - header.length) {
        const clipped = Math.max(0, room - header.length - 80);
        if (clipped < 1000) continue;
        content = `${content.slice(0, clipped)}\n[truncated to fit source context budget]`;
      }
      const section = `${header}${content}`;
      sections.push(section);
      used += section.length + separator;
      continue;
    }

    const headerNote = `--- FILE: ${rel} (targeted excerpts from ${file.content.length} source characters; search text must match the source) ---\n`;
    const perFileBudget = Math.min(room - headerNote.length - 1, largeFileBudget);
    if (perFileBudget < 1500) continue;
    const excerpts = boundedExcerpts(file.content, queries, perFileBudget);
    if (!excerpts) continue;
    const section = `${headerNote}${excerpts}`;
    if (used + section.length + separator > maxTotal) continue;
    sections.push(section);
    used += section.length + separator;
  }
  return sections.join('\n\n');
}
