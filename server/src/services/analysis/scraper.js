import * as cheerio from 'cheerio';
import config from '../../config.js';
import { createRobotsChecker } from './robots.js';
import { assertAllowedTarget, BlockedTargetError } from './net-guard.js';
import { normalizeWhitespace } from './text.js';

/** Paths prioritised when choosing which linked pages to crawl (section 2.3). */
export const PRIORITY_PATHS = ['/pricing', '/features', '/about', '/solutions', '/product'];

const IGNORED_EXTENSIONS =
  /\.(?:png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|json|xml|pdf|zip|gz|mp4|mp3|woff2?|ttf|eot)(?:$|\?)/i;

const IGNORED_PATH_HINTS =
  /\/(?:wp-admin|wp-content|cdn-cgi|static|assets|media|login|signin|sign-in|signup|sign-up|cart|checkout|account|search|feed|rss|sitemap)(?:\/|$)/i;

/** Removed before body extraction: chrome that repeats on every page. */
const CHROME_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'iframe',
  'nav',
  'footer',
  'header nav',
  '[role="navigation"]',
  '[aria-hidden="true"]',
  '.nav',
  '.navbar',
  '.navigation',
  '.footer',
  '.site-footer',
  '.site-header',
  '.cookie',
  '.cookie-banner',
  '#nav',
  '#footer',
];

export class ScrapeError extends Error {
  constructor(message, { code = 'scrape_failed', status } = {}) {
    super(message);
    this.name = 'ScrapeError';
    this.code = code;
    if (status) this.status = status;
  }
}

/**
 * Fetches a URL following redirects manually so the hop limit from section 2.3
 * ("max 5") is enforced explicitly, and caps the response size.
 */
export async function fetchDocument(url, { fetchImpl = fetch, settings = config.analysis } = {}) {
  let current = url;
  for (let hop = 0; hop <= settings.maxRedirects; hop += 1) {
    // Re-checked on every hop: a redirect must not be able to reach an internal host.
    try {
      await assertAllowedTarget(current, { allowPrivate: settings.allowPrivateTargets });
    } catch (error) {
      if (error instanceof BlockedTargetError) {
        throw new ScrapeError(error.message, { code: 'blocked_target' });
      }
      throw error;
    }

    let response;
    try {
      response = await fetchImpl(current, {
        redirect: 'manual',
        headers: {
          'user-agent': settings.userAgent,
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(settings.requestTimeoutMs),
      });
    } catch (error) {
      const reason = error?.name === 'TimeoutError' ? 'timed out' : error?.message ?? 'request failed';
      throw new ScrapeError(`Could not reach ${current} (${reason})`, { code: 'unreachable' });
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new ScrapeError(`${current} returned ${response.status} without a redirect target`, {
          code: 'bad_redirect',
          status: response.status,
        });
      }
      current = new URL(location, current).toString();
      continue;
    }

    if (!response.ok) {
      throw new ScrapeError(`Website returned ${response.status} ${response.statusText}`.trim(), {
        code: 'http_error',
        status: response.status,
      });
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType && !/text\/html|application\/xhtml|text\/plain/i.test(contentType)) {
      throw new ScrapeError(`${current} is not an HTML page (${contentType})`, {
        code: 'unsupported_content_type',
      });
    }

    const html = await readCapped(response, settings.maxResponseBytes);
    return { url: current, html, status: response.status };
  }

  throw new ScrapeError(`Too many redirects starting at ${url}`, { code: 'too_many_redirects' });
}

async function readCapped(response, maxBytes) {
  if (!response.body) return await response.text();
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(value);
    if (size >= maxBytes) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/**
 * Splits a page into the three relevance buckets the ranker weights differently:
 * headings, meta (title/description/og), and body copy including button and
 * label text plus image alt text.
 */
export function extractPageContent(html, pageUrl) {
  const $ = cheerio.load(html);

  const meta = [];
  const title = normalizeWhitespace($('title').first().text());
  if (title) meta.push(title);
  for (const selector of [
    'meta[name="description"]',
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[name="keywords"]',
    'meta[name="twitter:description"]',
  ]) {
    const content = normalizeWhitespace($(selector).attr('content'));
    if (content) meta.push(content);
  }

  const headings = [];
  $('h1, h2, h3, h4, [role="heading"]').each((_index, element) => {
    const text = normalizeWhitespace($(element).text());
    if (text && text.length <= 200) headings.push(text);
  });

  $(CHROME_SELECTORS.join(', ')).remove();

  const body = [];
  const pushBody = (value) => {
    const text = normalizeWhitespace(value);
    if (text.length >= 3 && text.length <= 600) body.push(text);
  };

  $('p, li, blockquote, figcaption, dd, dt, td, h5, h6, summary, strong, em').each(
    (_index, element) => pushBody($(element).text()),
  );
  $('button, a.button, a.btn, [role="button"], input[type="submit"]').each((_index, element) => {
    pushBody($(element).attr('value') ?? $(element).text());
  });
  $('label').each((_index, element) => pushBody($(element).text()));
  $('img[alt]').each((_index, element) => pushBody($(element).attr('alt')));

  return {
    url: pageUrl,
    title,
    sections: {
      headings: dedupe(headings),
      meta: dedupe(meta),
      body: dedupe(body),
    },
  };
}

function dedupe(values) {
  const seen = new Set();
  const output = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(value);
  }
  return output;
}

/** Same-origin, content-bearing links, ordered with the priority paths first. */
export function discoverLinks(html, baseUrl, { limit = 5 } = {}) {
  const $ = cheerio.load(html);
  const base = new URL(baseUrl);
  const candidates = new Map();

  $('a[href]').each((_index, element) => {
    const href = $(element).attr('href');
    if (!href) return;
    let resolved;
    try {
      resolved = new URL(href, base);
    } catch {
      return;
    }
    if (resolved.origin !== base.origin) return;
    if (!/^https?:$/.test(resolved.protocol)) return;
    resolved.hash = '';
    const path = resolved.pathname.replace(/\/+$/, '') || '/';
    if (path === (base.pathname.replace(/\/+$/, '') || '/')) return;
    if (IGNORED_EXTENSIONS.test(path)) return;
    if (IGNORED_PATH_HINTS.test(path)) return;
    if (path.split('/').filter(Boolean).length > 3) return;
    const key = resolved.toString();
    if (!candidates.has(key)) candidates.set(key, { url: key, path });
  });

  const scored = [...candidates.values()].map((candidate) => ({
    ...candidate,
    priority: priorityFor(candidate.path),
  }));

  scored.sort((a, b) => a.priority - b.priority || a.path.length - b.path.length);
  return scored.slice(0, limit).map((candidate) => candidate.url);
}

function priorityFor(path) {
  const lower = path.toLowerCase();
  const exact = PRIORITY_PATHS.findIndex((priority) => lower === priority);
  if (exact !== -1) return exact;
  const partial = PRIORITY_PATHS.findIndex((priority) => lower.startsWith(priority));
  if (partial !== -1) return PRIORITY_PATHS.length + partial;
  return PRIORITY_PATHS.length * 2 + lower.split('/').filter(Boolean).length;
}

export function sourceLabel(pageUrl, homeUrl) {
  try {
    const target = new URL(pageUrl);
    const path = `${target.pathname}${target.search}` || '/';
    return `Website: ${path === '' ? '/' : path}`;
  } catch {
    return `Website: ${homeUrl}`;
  }
}

/**
 * Step 1 of the workflow: fetch and parse the homepage. A failure here is fatal
 * and marks the project as failed.
 */
export async function fetchHomePage(
  startUrl,
  { fetchImpl = fetch, settings = config.analysis, robots } = {},
) {
  const checker =
    robots ??
    createRobotsChecker({
      userAgent: settings.userAgent,
      fetchImpl,
      enabled: settings.respectRobotsTxt,
    });

  if (!(await checker.allows(startUrl))) {
    throw new ScrapeError(`robots.txt on ${new URL(startUrl).host} disallows crawling this URL`, {
      code: 'robots_disallowed',
    });
  }

  const home = await fetchDocument(startUrl, { fetchImpl, settings });
  const page = {
    ...extractPageContent(home.html, home.url),
    label: sourceLabel(home.url, startUrl),
    kind: 'website',
  };
  return { page, html: home.html, homeUrl: home.url, robots: checker };
}

/**
 * Step 2: follow up to `maxAdditionalPages` internal links. Per-page failures are
 * collected so the analysis can continue on whatever was reachable.
 */
export async function crawlLinkedPages(
  html,
  homeUrl,
  { fetchImpl = fetch, settings = config.analysis, robots } = {},
) {
  const pages = [];
  const errors = [];
  if (settings.maxAdditionalPages <= 0) return { pages, errors };

  const checker =
    robots ??
    createRobotsChecker({
      userAgent: settings.userAgent,
      fetchImpl,
      enabled: settings.respectRobotsTxt,
    });

  // Over-fetch the candidate list so unreachable links do not eat the page budget.
  const links = discoverLinks(html, homeUrl, { limit: settings.maxAdditionalPages * 3 });

  for (const link of links) {
    if (pages.length >= settings.maxAdditionalPages) break;
    try {
      if (!(await checker.allows(link))) {
        errors.push({ url: link, error: 'Disallowed by robots.txt' });
        continue;
      }
      const document = await fetchDocument(link, { fetchImpl, settings });
      pages.push({
        ...extractPageContent(document.html, document.url),
        label: sourceLabel(document.url, homeUrl),
        kind: 'website',
      });
    } catch (error) {
      errors.push({ url: link, error: error.message });
    }
  }

  return { pages, errors };
}

/** Convenience wrapper used by tests and any caller that wants the whole crawl. */
export async function crawlSite(startUrl, options = {}) {
  const home = await fetchHomePage(startUrl, options);
  const linked = await crawlLinkedPages(home.html, home.homeUrl, {
    ...options,
    robots: home.robots,
  });
  return { pages: [home.page, ...linked.pages], errors: linked.errors, homeUrl: home.homeUrl };
}

/**
 * Falls back to the hostname when a site exposes no usable title.
 *
 * Titles are usually "<tagline> | <Brand>", so the shortest separated segment is
 * the brand. Hyphens are not separators here: they appear inside words such as
 * "privacy-friendly" far more often than they divide a title.
 */
export function inferCompanyName(pages, url) {
  const title = pages[0]?.title ?? '';
  const cleaned = title
    .split(/[|\u2013\u2014:·•]|\s+[-–]\s+/)
    .map((part) => normalizeWhitespace(part))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length)[0];
  if (cleaned && cleaned.length >= 2 && cleaned.length <= 40) return cleaned;
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    const [name] = host.split('.');
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return 'Your company';
  }
}
