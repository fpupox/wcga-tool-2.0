import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { mimeType, resolveInside } from './util.js';

/**
 * Serve a local project to Chromium on an ephemeral loopback port.
 * This is intentionally simple: static files, index fallback, range requests
 * for media, and a hard path-traversal boundary.
 */
export function createStaticServer(root, { spaFallback = true, headers = {} } = {}) {
  const absoluteRoot = path.resolve(root);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { pathname = url.pathname; }
      if (pathname.includes('\0')) throw new Error('Invalid path');

      let file = resolveInside(absoluteRoot, '.' + pathname);
      let stat = null;
      try { stat = fs.statSync(file); } catch { /* not found */ }

      if (stat?.isDirectory()) {
        file = path.join(file, 'index.html');
        try { stat = fs.statSync(file); } catch { stat = null; }
      }

      if (!stat?.isFile() && spaFallback && path.extname(pathname) === '' && String(req.headers.accept || '').includes('text/html')) {
        const fallback = path.join(absoluteRoot, 'index.html');
        if (fs.existsSync(fallback)) { file = fallback; stat = fs.statSync(fallback); }
      }

      if (!stat?.isFile()) {
        res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`<!doctype html><html lang="en"><title>Not found</title><body style="font:16px system-ui;padding:3rem"><h1>404</h1><p>${pathname.replace(/[<>&]/g, '')}</p></body></html>`);
        return;
      }

      const type = mimeType(file);
      const size = stat.size;
      const range = req.headers.range;
      const baseHeaders = {
        'content-type': type,
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
        ...headers,
      };

      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          let start = match[1] ? Number(match[1]) : 0;
          let end = match[2] ? Number(match[2]) : size - 1;
          if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) {
            res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${size}` });
            res.end();
            return;
          }
          end = Math.min(end, size - 1);
          res.writeHead(206, {
            ...baseHeaders,
            'content-range': `bytes ${start}-${end}/${size}`,
            'content-length': end - start + 1,
            'accept-ranges': 'bytes',
          });
          fs.createReadStream(file, { start, end }).pipe(res);
          return;
        }
      }

      res.writeHead(200, { ...baseHeaders, 'content-length': size, 'accept-ranges': 'bytes' });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    } catch (error) {
      res.writeHead(error.statusCode || 500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(error.statusCode === 400 ? 'Bad path' : 'Server error');
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        root: absoluteRoot,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
