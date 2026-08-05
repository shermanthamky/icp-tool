import * as cheerio from 'cheerio';
import config from '../../config.js';
import { normalizeWhitespace } from './text.js';

/**
 * Social sources (handoff sections 2.3 and 7.3).
 *
 * LinkedIn and X both block anonymous scraping, so each fetcher prefers a
 * configured API provider and degrades to a best-effort public fetch. Any
 * failure is returned as a skipped source with a reason — never thrown — because
 * the analysis must continue on website data alone.
 */

const LINKEDIN_AUTH_WALL = /(authwall|sign in to see|join linkedin|please log in)/i;

export function isLikelyAuthWall(html) {
  return LINKEDIN_AUTH_WALL.test(html);
}

async function fetchText(url, { fetchImpl, timeoutMs, userAgent }) {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`.trim());
  }
  return response.text();
}

function extractSocialText(html) {
  const $ = cheerio.load(html);
  $('script, style, noscript, svg, nav, footer').remove();
  const meta = [];
  for (const selector of [
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[name="description"]',
  ]) {
    const content = normalizeWhitespace($(selector).attr('content'));
    if (content) meta.push(content);
  }
  const body = [];
  $('p, li, h1, h2, h3, span[dir="auto"]').each((_index, element) => {
    const text = normalizeWhitespace($(element).text());
    if (text.length >= 8 && text.length <= 400) body.push(text);
  });
  return { meta, body: [...new Set(body)].slice(0, 120) };
}

export async function fetchLinkedIn(
  url,
  { fetchImpl = fetch, settings = config.analysis, social = config.social } = {},
) {
  if (!url) return null;
  const label = 'Social: LinkedIn About';

  if (social.linkedinApiUrl && social.linkedinApiKey) {
    try {
      const endpoint = new URL(social.linkedinApiUrl);
      endpoint.searchParams.set('url', url);
      const response = await fetchImpl(endpoint, {
        headers: { authorization: `Bearer ${social.linkedinApiKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(settings.requestTimeoutMs),
      });
      if (!response.ok) throw new Error(`provider returned ${response.status}`);
      const payload = await response.json();
      return normalizeProviderPayload(payload, { label, kind: 'social', url });
    } catch (error) {
      return skipped(label, url, `LinkedIn provider request failed: ${error.message}`);
    }
  }

  try {
    const html = await fetchText(url, {
      fetchImpl,
      timeoutMs: settings.requestTimeoutMs,
      userAgent: settings.userAgent,
    });
    if (isLikelyAuthWall(html)) {
      return skipped(
        label,
        url,
        'LinkedIn returned an authentication wall. Configure LINKEDIN_API_URL and LINKEDIN_API_KEY to include LinkedIn copy.',
      );
    }
    const sections = extractSocialText(html);
    if (sections.body.length === 0 && sections.meta.length === 0) {
      return skipped(label, url, 'LinkedIn page contained no readable text');
    }
    return { label, kind: 'social', url, sections };
  } catch (error) {
    return skipped(label, url, `LinkedIn fetch failed: ${error.message}`);
  }
}

export async function fetchTwitter(
  url,
  { fetchImpl = fetch, settings = config.analysis, social = config.social } = {},
) {
  if (!url) return null;
  const label = 'Social: X/Twitter profile';
  const handle = twitterHandle(url);

  if (social.twitterBearerToken && handle) {
    try {
      const sections = await fetchTwitterApi(handle, {
        fetchImpl,
        settings,
        token: social.twitterBearerToken,
      });
      return { label, kind: 'social', url, sections };
    } catch (error) {
      return skipped(label, url, `X API request failed: ${error.message}`);
    }
  }

  try {
    const html = await fetchText(url, {
      fetchImpl,
      timeoutMs: settings.requestTimeoutMs,
      userAgent: settings.userAgent,
    });
    const sections = extractSocialText(html);
    if (sections.body.length === 0 && sections.meta.length === 0) {
      return skipped(
        label,
        url,
        'X/Twitter returned no readable text. Set TWITTER_BEARER_TOKEN to include profile and post copy.',
      );
    }
    return { label, kind: 'social', url, sections };
  } catch (error) {
    return skipped(label, url, `X/Twitter fetch failed: ${error.message}`);
  }
}

async function fetchTwitterApi(handle, { fetchImpl, settings, token }) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  const userResponse = await fetchImpl(
    `https://api.twitter.com/2/users/by/username/${encodeURIComponent(handle)}?user.fields=description,name`,
    { headers, signal: AbortSignal.timeout(settings.requestTimeoutMs) },
  );
  if (!userResponse.ok) throw new Error(`users lookup returned ${userResponse.status}`);
  const user = await userResponse.json();
  const userId = user?.data?.id;
  const meta = [user?.data?.description, user?.data?.name].filter(Boolean).map(normalizeWhitespace);
  const body = [];

  if (userId) {
    const tweetsResponse = await fetchImpl(
      `https://api.twitter.com/2/users/${userId}/tweets?max_results=50&exclude=retweets,replies`,
      { headers, signal: AbortSignal.timeout(settings.requestTimeoutMs) },
    );
    if (tweetsResponse.ok) {
      const tweets = await tweetsResponse.json();
      for (const tweet of tweets?.data ?? []) {
        const text = normalizeWhitespace(tweet.text).replace(/https?:\/\/\S+/g, '');
        if (text.length >= 8) body.push(text);
      }
    }
  }

  return { meta, body };
}

export function twitterHandle(url) {
  try {
    const parsed = new URL(url);
    const [handle] = parsed.pathname.split('/').filter(Boolean);
    return handle ?? null;
  } catch {
    return null;
  }
}

function normalizeProviderPayload(payload, { label, kind, url }) {
  const meta = [payload?.name, payload?.tagline, payload?.description, payload?.about]
    .filter(Boolean)
    .map(normalizeWhitespace);
  const body = [];
  for (const value of [payload?.specialties, payload?.posts, payload?.updates]) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        const text = normalizeWhitespace(typeof entry === 'string' ? entry : entry?.text);
        if (text.length >= 8) body.push(text);
      }
    } else if (typeof value === 'string') {
      body.push(normalizeWhitespace(value));
    }
  }
  return { label, kind, url, sections: { meta, body } };
}

function skipped(label, url, reason) {
  return { label, url, kind: 'social', skipped: true, reason, sections: { meta: [], body: [] } };
}

export async function fetchSocialSources({ linkedin, twitter }, options = {}) {
  const results = await Promise.all([
    fetchLinkedIn(linkedin, options),
    fetchTwitter(twitter, options),
  ]);
  const sources = results.filter(Boolean);
  return {
    documents: sources.filter((source) => !source.skipped),
    skipped: sources.filter((source) => source.skipped),
  };
}
