import { collectLinks, launchBrowser, loadPage, newPage } from './browser.js';

function routeOf(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || '/';
  } catch { return url; }
}

/**
 * Read the target page and follow same-origin HTML links to build a page plan.
 * This is discovery only: no axe run, no screenshots, no evidence storage.
 */
export async function discoverPages(startUrl, { maxPages = 30, maxDepth = 2 } = {}) {
  const limit = Math.max(1, Math.min(30, Number(maxPages) || 30));
  const browser = await launchBrowser();
  let context;
  try {
    const created = await newPage(browser, { viewport: { width: 1440, height: 900 } });
    context = created.context;
    const page = created.page;
    const queue = [{ url: startUrl, depth: 0 }];
    const seen = new Set([startUrl]);
    const pages = [];
    const failures = [];
    const accessDenied = [];
    while (queue.length && pages.length < limit) {
      const current = queue.shift();
      try {
        const response = await loadPage(page, current.url, { waitMs: 180 });
        const status = response?.status() || 0;
        if (status === 401 || status === 403) {
          accessDenied.push({
            url: current.url,
            status,
            message: `HTTP ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'} — skipped because the page is not publicly accessible.`,
          });
          continue;
        }
        const finalUrl = page.url();
        const title = await page.title().catch(() => '');
        const links = await collectLinks(page, finalUrl).catch(() => []);
        pages.push({
          url: finalUrl,
          route: routeOf(finalUrl),
          title: title || routeOf(finalUrl),
          depth: current.depth,
        });
        if (current.depth < maxDepth) {
          for (const link of links) {
            if (seen.has(link) || pages.length + queue.length >= limit) continue;
            seen.add(link);
            queue.push({ url: link, depth: current.depth + 1 });
          }
        }
      } catch (error) {
        failures.push({ url: current.url, error: error.message });
      }
    }
    return {
      seed: startUrl,
      pages,
      count: pages.length,
      truncated: Boolean(queue.length),
      failures,
      accessDenied,
      limit,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}
