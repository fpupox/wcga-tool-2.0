import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(6).toString('hex')}`;
}

export const now = () => Date.now();

export function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeAttr(value = '') {
  return escapeHtml(value).replaceAll('`', '&#96;');
}

export function truncate(value = '', max = 400) {
  const s = String(value);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function humanize(value = '') {
  return String(value)
    .replace(/[_\-.]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function deriveProjectName(sourceType, source = '') {
  const smart = (value) => humanize(value)
    .replace(/\bWcga\b/g, 'WCAG')
    .replace(/\bWcag\b/g, 'WCAG')
    .replace(/\bAda\b/g, 'ADA');
  const raw = String(source || '').trim();
  if (sourceType === 'url') {
    try {
      const url = new URL(raw);
      const host = url.hostname.replace(/^www\./i, '');
      const baseHost = smart(host.replace(/\.(com|org|gov|net|io|edu|co|us|dev|app)$/i, ''));
      const path = decodeURIComponent(url.pathname)
        .replace(/^\/+|\/+$/g, '')
        .split('/')
        .filter(Boolean)
        .pop() || '';
      const cleanPath = smart(path.replace(/\.[a-z0-9]{2,5}$/i, ''));
      if (cleanPath && !/^(index|home|default)$/i.test(cleanPath)) return `${cleanPath} · ${baseHost}`.slice(0, 120);
      return (baseHost || host).slice(0, 120);
    } catch {
      return raw.slice(0, 120) || 'Web project';
    }
  }
  if (sourceType === 'html') return 'Pasted HTML project';
  const base = raw.split(/[\\/]/).filter(Boolean).pop() || 'Local project';
  if (sourceType === 'file') return smart(base.replace(/\.[a-z0-9]{2,5}$/i, '')) || 'Local page';
  return smart(base) || 'Local project';
}

export function slugify(value = '') {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isPathInside(parent, candidate) {
  const p = path.resolve(parent);
  const c = path.resolve(candidate);
  return c === p || c.startsWith(p + path.sep);
}

export function resolveInside(parent, ...parts) {
  const resolved = path.resolve(parent, ...parts);
  if (!isPathInside(parent, resolved)) {
    const err = new Error('Path escapes the allowed directory');
    err.statusCode = 400;
    throw err;
  }
  return resolved;
}

export function formatDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
};

export function mimeType(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function sendError(res, status, message, details = undefined) {
  sendJson(res, status, { error: message, ...(details ? { details } : {}) });
}

async function readBodyBytes(req, limit) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) {
    const err = new Error('Request body is too large');
    err.statusCode = 413;
    throw err;
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
}

export async function readJsonBody(req, limit = 2 * 1024 * 1024) {
  const buffer = await readBodyBytes(req, limit);
  if (!buffer.length) return {};
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON body');
    err.statusCode = 400;
    throw err;
  }
}

/**
 * Reads a JSON request body that may have been gzip-compressed by the browser
 * and sent with `x-wcga-json-encoding: gzip` or `content-encoding: gzip`.
 * Large HTML/folder uploads use this so the request stays well below proxy
 * body limits while still enforcing raw and decompressed size caps.
 */
export async function readJsonBodyAllowGzip(req, { limit = 32 * 1024 * 1024, maxDecompressed = 64 * 1024 * 1024 } = {}) {
  const raw = await readBodyBytes(req, limit);
  if (!raw.length) return {};
  const encoding = String(req.headers['x-wcga-json-encoding'] || req.headers['content-encoding'] || '').trim().toLowerCase();
  let buffer = raw;
  if (encoding === 'gzip') {
    try {
      buffer = zlib.gunzipSync(raw, { maxOutputLength: maxDecompressed });
    } catch (error) {
      const tooLarge = error?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|buffer length/i.test(String(error?.message || ''));
      const err = new Error(tooLarge ? 'Request body is too large' : 'Invalid compressed request body');
      err.statusCode = tooLarge ? 413 : 400;
      throw err;
    }
  } else if (encoding && encoding !== 'identity') {
    const err = new Error('Unsupported request body encoding');
    err.statusCode = 415;
    throw err;
  }
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON body');
    err.statusCode = 400;
    throw err;
  }
}

export function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function safeFilename(value = 'file') {
  return String(value).replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'file';
}

export function dataUri(file) {
  const ext = path.extname(file).toLowerCase().replace('.', '') || 'png';
  const mime = ext === 'jpg' ? 'jpeg' : ext;
  return `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

export function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  return [value];
}

export function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
}

function invalidTarget(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function blockedIpv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  return a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224;
}

function blockedAddress(address) {
  const ip = String(address || '').toLowerCase().split('%')[0];
  if (!ip) return true;
  if (isIP(ip) === 4) return blockedIpv4(ip);
  if (isIP(ip) === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:') || ip.startsWith('::')) return true;
    const first = ip.split(':')[0];
    return first.startsWith('fc') || first.startsWith('fd')
      || ['fe8', 'fe9', 'fea', 'feb', 'ff'].some((prefix) => first.startsWith(prefix))
      || ip.startsWith('2001:db8:');
  }
  return true;
}

/**
 * Live URL audits only accept public http(s) targets. DNS is resolved here,
 * before Chromium opens the page, so loopback, link-local, private, CGNAT and
 * documentation ranges are rejected. This is a local-tool boundary, not a
 * general-purpose SSRF firewall: browser subresources follow normal browser policy.
 */
export async function assertPublicHttpUrl(value) {
  if (!isHttpUrl(value)) throw invalidTarget('Enter a valid http:// or https:// URL');
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (!host) throw invalidTarget('Enter a valid host name');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw invalidTarget('Loopback and private hostnames are blocked by the local safety policy');
  }
  const direct = host.replace(/^\[|\]$/g, '');
  if (isIP(direct)) {
    if (blockedAddress(direct)) throw invalidTarget('Private, link-local and reserved addresses are blocked by the local safety policy');
    return url.toString();
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw invalidTarget('Could not resolve the target host');
  }
  if (!addresses.length) throw invalidTarget('Could not resolve the target host');
  if (addresses.some((entry) => blockedAddress(entry.address))) {
    throw invalidTarget('That host resolves to a private, link-local or reserved address');
  }
  return url.toString();
}

export function stripTags(value = '') {
  return String(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function excerpt(value = '', length = 160) {
  const s = String(value);
  return s.length > length ? s.slice(0, length - 1) + '…' : s;
}

export function currentFilename(importMetaUrl) {
  return fileURLToPath(importMetaUrl);
}
