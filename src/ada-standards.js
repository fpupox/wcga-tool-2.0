import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { DATA_DIR, ROOT, findChromium } from './config.js';
import { now } from './util.js';

export const ADA_SOURCE_URL = 'https://www.access-board.gov/ada/';
export const ADA_SOURCE_TITLE = 'ADA Accessibility Standards';
export const ADA_PUBLISHER = 'U.S. Access Board';
const SEED_PATH = path.join(ROOT, 'resources', 'ada-standards.json');
const CACHE_PATH = path.join(DATA_DIR, 'ada-standards.json');
const MAX_SEARCH_RESULTS = 40;
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'about', 'as', 'at', 'be', 'by', 'can', 'could', 'do', 'does', 'find', 'first',
  'fix', 'for', 'from', 'help', 'how', 'i', 'in', 'is', 'issue', 'issues', 'it', 'look', 'looking', 'make',
  'my', 'need', 'needs', 'of', 'on', 'or', 'problem', 'problems', 'say', 'says', 'should', 'show', 'tell',
  'the', 'to', 'want', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'work', 'works', 'would',
  'you', 'your',
]);
const GENERIC_TERMS = new Set(['ada', 'standard', 'standards', 'accessibility', 'section', 'sections']);
const SEARCH_ALIASES = {
  signage: ['sign'],
  sign: ['signage'],
  restroom: ['toilet', 'bathing'],
  bathroom: ['toilet', 'bathing'],
  toilet: ['restroom', 'bathing'],
  ramp: ['slope'],
  slope: ['ramp'],
  doorway: ['door', 'gate'],
  door: ['doorway', 'gate'],
  fountain: ['drinking'],
  pool: ['swimming'],
};

let snapshot = loadSnapshot();
let refreshPromise = null;
let lastRefreshError = null;

function emptySnapshot() {
  return {
    schemaVersion: 1,
    source: {
      title: ADA_SOURCE_TITLE,
      publisher: ADA_PUBLISHER,
      url: ADA_SOURCE_URL,
      citation: `${ADA_PUBLISHER}. ${ADA_SOURCE_TITLE}.`,
      retrievedAt: null,
      contentHash: null,
      documentTitle: null,
    },
    chapters: [],
    sections: [],
    stats: { chapterCount: 0, sectionCount: 0, characterCount: 0 },
  };
}

function normalizeSnapshot(value, origin = 'seed') {
  if (!value || !Array.isArray(value.sections) || !Array.isArray(value.chapters)) return null;
  const chapters = value.chapters.map((chapter) => ({
    ...chapter,
    sectionCount: Array.isArray(chapter.sectionIds) ? chapter.sectionIds.length : (chapter.sectionCount || 0),
  }));
  const sections = value.sections.map((section) => ({
    ...section,
    chapterTitle: section.chapterTitle || '',
    text: String(section.text || ''),
  }));
  const source = {
    ...emptySnapshot().source,
    ...(value.source || {}),
  };
  return {
    schemaVersion: value.schemaVersion || 1,
    source,
    chapters,
    sections,
    stats: {
      chapterCount: chapters.length,
      sectionCount: sections.length,
      characterCount: sections.reduce((total, section) => total + section.text.length, 0),
    },
    loadedFrom: origin,
  };
}

function loadSnapshot() {
  for (const [file, origin] of [[CACHE_PATH, 'cache'], [SEED_PATH, 'seed']]) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const normalized = normalizeSnapshot(parsed, origin);
      if (normalized) return normalized;
    } catch (error) {
      if (origin === 'cache') lastRefreshError = `Could not read the cached ADA Standards: ${error.message}`;
    }
  }
  return emptySnapshot();
}

function cleanText(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanTitle(value) {
  return cleanText(value).replace(/\s+/g, ' ');
}

function sectionNumber(title, chapterTitle = '') {
  const fromTitle = /^(\d{1,4}(?:\.\d+)*)\s+\S/.exec(title);
  if (fromTitle) {
    const first = Number(fromTitle[1].split('.')[0]);
    if (first >= 101 && first <= 1010) return fromTitle[1];
  }
  const fromChapter = /^Chapter\s+(\d+)\b/i.exec(chapterTitle);
  return fromChapter ? fromChapter[1] : '';
}

function slugify(value, fallback = 'section') {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return slug || fallback;
}

function makeCitation(section, chapter) {
  if (section.number && section.level > 1) {
    const title = section.title.startsWith(section.number)
      ? section.title.slice(section.number.length).trim()
      : section.title;
    return `ADA Standards § ${section.number} — ${title || section.title}`;
  }
  if (chapter?.number) return `ADA Standards Chapter ${chapter.number} — ${chapter.title}`;
  return `ADA Standards — ${section.title}`;
}

/**
 * Build the local service model from the official page's DOM. The page
 * contains the ADA Standards, the DOJ/DOT introductions, and advisory text.
 */
function buildSnapshot({ documentTitle, rawSections, retrievedAt }) {
  const chapters = [];
  const chapterById = new Map();
  let currentChapter = null;
  let autoChapter = null;

  const sections = [];
  const usedSectionIds = new Set();
  const usedChapterIds = new Set();
  const uniqueId = (base, set) => {
    let candidate = base || 'ada-section';
    let suffix = 2;
    while (set.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    set.add(candidate);
    return candidate;
  };
  for (let index = 0; index < rawSections.length; index += 1) {
    const raw = rawSections[index];
    const title = cleanTitle(raw.title);
    if (!title) continue;
    const level = Math.max(1, Math.min(4, Number(raw.level) || 2));
    const isChapter = level === 1 && /^Chapter\s+\d+\b/i.test(title);
    if (isChapter) {
      const number = (/^Chapter\s+(\d+)\b/i.exec(title) || [])[1] || '';
      const id = uniqueId(raw.id || `chapter-${number || index}`, usedChapterIds);
      currentChapter = {
        id,
        number,
        title,
        anchorId: raw.id || '',
        sectionIds: [],
      };
      chapters.push(currentChapter);
      chapterById.set(id, currentChapter);
    } else if (level === 1 && !currentChapter) {
      // Front matter before Chapter 1: keep it browsable as an introduction.
      const id = uniqueId(raw.id || 'ada-introduction', usedChapterIds);
      currentChapter = {
        id,
        number: '',
        title,
        anchorId: raw.id || '',
        sectionIds: [],
      };
      chapters.push(currentChapter);
      chapterById.set(id, currentChapter);
    }
    if (!currentChapter) {
      if (!autoChapter) {
        autoChapter = { id: 'ada-overview', number: '', title: 'ADA Standards overview', anchorId: '', sectionIds: [] };
        chapters.push(autoChapter);
        chapterById.set(autoChapter.id, autoChapter);
      }
      currentChapter = autoChapter;
    }

    const number = sectionNumber(title, currentChapter.title);
    const id = uniqueId(raw.id || `ada-auto-${String(index + 1).padStart(4, '0')}-${slugify(title)}`, usedSectionIds);
    const chapterId = currentChapter.id;
    const anchorId = raw.id || '';
    const section = {
      id,
      anchorId,
      level,
      number,
      title,
      text: cleanText(raw.text),
      chapterId,
      chapterTitle: currentChapter.title,
      chapterNumber: currentChapter.number || '',
      url: `${ADA_SOURCE_URL}${anchorId ? `#${anchorId}` : ''}`,
      parentId: null,
    };
    sections.push(section);
    currentChapter.sectionIds.push(id);
  }

  // Establish parent/child links from heading levels within each chapter.
  const stack = [];
  for (const section of sections) {
    while (stack.length && sections[stack[stack.length - 1]].level >= section.level) stack.pop();
    if (stack.length) section.parentId = sections[stack[stack.length - 1]].id;
    stack.push(sections.indexOf(section));
  }

  for (const chapter of chapters) {
    chapter.sectionCount = chapter.sectionIds.length;
    chapter.sectionIds = [...new Set(chapter.sectionIds)];
    chapter.sectionCount = chapter.sectionIds.length;
  }

  const contentHash = crypto.createHash('sha256')
    .update(sections.map((section) => `${section.id}\n${section.title}\n${section.text}`).join('\n\n'))
    .digest('hex');

  const source = {
    title: ADA_SOURCE_TITLE,
    publisher: ADA_PUBLISHER,
    url: ADA_SOURCE_URL,
    citation: `${ADA_PUBLISHER}. ${ADA_SOURCE_TITLE}. ${ADA_SOURCE_URL}`,
    retrievedAt: retrievedAt || now(),
    contentHash,
    documentTitle: documentTitle || ADA_SOURCE_TITLE,
  };

  return {
    schemaVersion: 1,
    source,
    chapters,
    sections,
    stats: {
      chapterCount: chapters.length,
      sectionCount: sections.length,
      characterCount: sections.reduce((total, section) => total + section.text.length, 0),
    },
  };
}

async function fetchFromOfficialSource() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      deviceScaleFactor: 1,
      userAgent: 'WCAG-Tool/0.1 ADA Standards local reference importer',
    });
    const page = await context.newPage();
    const response = await page.goto(ADA_SOURCE_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    if (response && !response.ok()) throw new Error(`The Access Board returned HTTP ${response.status()}.`);
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    const raw = await page.evaluate(() => {
      const content = document.querySelector('main .usa-prose') || document.querySelector('main');
      if (!content) return { documentTitle: document.title, sections: [] };
      const headings = [...content.querySelectorAll('h1,h2,h3,h4')]
        .filter((heading) => heading.textContent.trim() || heading.id);
      const sections = [];
      headings.forEach((heading, index) => {
        const next = headings[index + 1];
        let text = '';
        try {
          const range = document.createRange();
          range.setStartAfter(heading);
          if (next) range.setEndBefore(next);
          else range.setEnd(content, content.childNodes.length);
          const holder = document.createElement('div');
          holder.appendChild(range.cloneContents());
          text = holder.innerText || holder.textContent || '';
        } catch { /* a heading may sit outside the normal content flow */ }
        sections.push({
          level: Number(heading.tagName.slice(1)),
          id: heading.id || '',
          title: heading.textContent || '',
          text,
        });
      });
      return { documentTitle: document.title, sections };
    });
    if (!raw.sections.length) throw new Error('The Access Board page did not contain readable standards sections.');
    return buildSnapshot({
      documentTitle: raw.documentTitle,
      rawSections: raw.sections,
      retrievedAt: now(),
    });
  } finally {
    await browser.close().catch(() => {});
  }
}

function persistSnapshot(value) {
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(CACHE_PATH, JSON.stringify(value), 'utf8');
}

export async function refreshAdaStandards() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const fresh = await fetchFromOfficialSource();
      persistSnapshot(fresh);
      snapshot = normalizeSnapshot(fresh, 'cache') || fresh;
      lastRefreshError = null;
      return getAdaStatus();
    } catch (error) {
      lastRefreshError = error.message;
      throw error;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export function getAdaStatus() {
  return {
    source: snapshot.source,
    stats: snapshot.stats,
    chapters: snapshot.chapters.map((chapter) => ({
      id: chapter.id,
      number: chapter.number,
      title: chapter.title,
      sectionCount: chapter.sectionCount,
    })),
    loadedFrom: snapshot.loadedFrom || 'seed',
    lastRefreshError,
    refreshing: Boolean(refreshPromise),
  };
}

function chapterOf(section) {
  return snapshot.chapters.find((chapter) => chapter.id === section.chapterId) || null;
}

function sectionSummary(section, score = null) {
  return {
    id: section.id,
    anchorId: section.anchorId,
    number: section.number,
    title: section.title,
    level: section.level,
    chapterId: section.chapterId,
    chapterTitle: section.chapterTitle,
    chapterNumber: section.chapterNumber,
    citation: makeCitation(section, chapterOf(section)),
    url: section.url,
    ...(score == null ? {} : { score }),
  };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termPattern(term, flags = 'i') {
  return new RegExp(`\\b${escapeRegExp(term)}(?:s|es)?\\b`, flags);
}

function firstTermIndex(text, terms) {
  let best = null;
  for (const term of terms) {
    const match = termPattern(term).exec(text);
    if (match && (best == null || match.index < best)) best = match.index;
  }
  return best;
}

function countTerm(text, term) {
  return (text.match(termPattern(term, 'gi')) || []).length;
}

function makeSnippet(text, terms) {
  if (!text) return '';
  const first = firstTermIndex(text, terms);
  const start = first == null ? 0 : Math.max(0, first - 90);
  const end = Math.min(text.length, start + 280);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

export function searchAda(query, { limit = 20, chapterId = null } = {}) {
  const q = cleanTitle(query).toLowerCase();
  const rawTerms = [...new Set(q.match(/[a-z0-9]+(?:\.[0-9]+)*/g) || [])].filter((term) => term.length > 1);
  const terms = [...new Set(rawTerms
    .filter((term) => !STOP_WORDS.has(term))
    .flatMap((term) => [term, ...(SEARCH_ALIASES[term] || [])]))];
  if (!terms.length) return [];
  const max = Math.max(1, Math.min(MAX_SEARCH_RESULTS, Number(limit) || 20));
  const results = [];
  for (const section of snapshot.sections) {
    if (chapterId && section.chapterId !== chapterId) continue;
    const title = section.title.toLowerCase();
    const childText = section.text
      ? ''
      : snapshot.sections
        .filter((item) => item.parentId === section.id)
        .map((item) => item.text)
        .filter(Boolean)
        .join('\n');
    const searchText = `${section.text}${childText ? `\n${childText}` : ''}`;
    const text = searchText.toLowerCase();
    const chapter = section.chapterTitle.toLowerCase();
    let score = 0;
    if (q.length > 2 && termPattern(q).test(title)) score += 28;
    if (q.length > 2 && termPattern(q).test(text)) score += 8;
    for (const term of terms) {
      const generic = GENERIC_TERMS.has(term);
      if (termPattern(term).test(title)) score += generic ? 2 : 12;
      if (section.number && section.number.toLowerCase() === term) score += 25;
      if (termPattern(term).test(chapter)) score += generic ? 1 : 2;
      if (generic) continue;
      const occurrences = countTerm(text, term);
      if (occurrences) score += Math.min(8, occurrences);
    }
    if (!score) continue;
    results.push({
      ...sectionSummary(section, score),
      snippet: makeSnippet(searchText, terms),
    });
  }
  results.sort((a, b) => b.score - a.score || a.level - b.level || a.title.localeCompare(b.title));
  return results.slice(0, max);
}

export function getAdaSection(id) {
  const section = snapshot.sections.find((item) => item.id === id);
  if (!section) return null;
  const children = snapshot.sections
    .filter((item) => item.parentId === section.id)
    .map((item) => sectionSummary(item));
  const ancestry = [];
  let parent = section.parentId;
  while (parent) {
    const item = snapshot.sections.find((candidate) => candidate.id === parent);
    if (!item) break;
    ancestry.unshift(sectionSummary(item));
    parent = item.parentId;
  }
  return {
    ...sectionSummary(section),
    text: section.text,
    parentId: section.parentId,
    children,
    ancestry,
  };
}

export function listAdaSections(chapterId = null) {
  return snapshot.sections
    .filter((section) => !chapterId || section.chapterId === chapterId)
    .map((section) => sectionSummary(section));
}

export function getAdaSnapshotForAgent() {
  return {
    source: snapshot.source,
    stats: snapshot.stats,
    chapters: snapshot.chapters.map((chapter) => ({ id: chapter.id, number: chapter.number, title: chapter.title })),
  };
}
