import { canonicalizeTerm, countWords, extractCandidatePhrases, normalizeTerm } from './text.js';

/**
 * Position weights from handoff section 5.3:
 *   relevance = (heading*3 + meta*2 + body*1 + social*0.8) / total_corpus_terms * 100
 * then normalised so the strongest keyword scores 100.
 */
export const POSITION_WEIGHTS = {
  heading: 3.0,
  meta: 2.0,
  body: 1.0,
  social: 0.8,
};

const SECTION_TO_BUCKET = {
  headings: 'heading',
  meta: 'meta',
  body: 'body',
};

/**
 * A marketer can act on "manual reporting" but not on "manual", so longer phrases
 * get a modest multiplier over the raw position-weighted score.
 */
const PHRASE_LENGTH_BOOST = 0.35;

/**
 * Sublinear term frequency, applied per page and per position bucket.
 *
 * The handoff's formula sums raw counts, which real sites break: a directory page
 * repeating "avatar" in a thousand image alt attributes buried every genuine
 * message. Diminishing returns keep the ranking and the position weights intact
 * while stopping one repeated element from consuming the whole 0–100 scale.
 */
function dampen(count) {
  return count > 0 ? 1 + Math.log(count) : 0;
}

/**
 * Page furniture that survives text extraction but is never a keyword a marketer
 * would target. Mostly image alt text and asset naming.
 */
const BOILERPLATE_TERMS = new Set([
  'alt', 'avatar', 'avatars', 'banner', 'breadcrumb', 'button', 'caption', 'div', 'favicon',
  'gif', 'href', 'icon', 'icons', 'image', 'images', 'img', 'jpeg', 'jpg', 'logo', 'logos',
  'newsletter', 'pagination', 'permalink', 'placeholder', 'png', 'rss', 'screenshot', 'sidebar',
  'span', 'subscribe', 'svg', 'thumbnail', 'url', 'urls', 'webp',
]);

/**
 * Words that often appear in a company name but are still legitimate keywords, so
 * they are never treated as brand tokens.
 */
const GENERIC_NAME_WORDS = new Set([
  'ai', 'analytics', 'app', 'automation', 'cloud', 'commerce', 'convert', 'data', 'design',
  'digital', 'group', 'growth', 'health', 'hub', 'insight', 'insights', 'labs', 'marketing',
  'media', 'page', 'pay', 'platform', 'sales', 'search', 'shop', 'software', 'store', 'studio',
  'systems', 'tech', 'technologies', 'works',
]);

function emptyCounts() {
  return { heading: 0, meta: 0, body: 0, social: 0 };
}

/**
 * Brand tokens are dropped from the keyword set: a customer's own name is never a
 * useful landing-page keyword recommendation.
 */
export function brandTokens({ companyName, url } = {}) {
  const tokens = new Set();
  const add = (value) => {
    for (const word of normalizeTerm(value ?? '').split(' ')) {
      if (word.length < 4) continue;
      if (GENERIC_NAME_WORDS.has(word)) continue;
      tokens.add(word);
      tokens.add(canonicalizeTerm(word));
    }
  };
  add(companyName);
  if (url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      add(host.split('.').slice(0, -1).join(' '));
    } catch {
      /* ignore unparseable urls */
    }
  }
  return tokens;
}

/**
 * @param {Array<{label: string, kind: 'website'|'social', sections: {headings?: string[], meta?: string[], body?: string[]}}>} documents
 * @param {{minFrequency?: number, brand?: Set<string>}} [options]
 * @returns {{keywords: Array<{text: string, relevance: number, frequency: number, source: string, buckets: object, sources: object}>, totalTerms: number}}
 */
export function extractKeywords(documents, { minFrequency = 1, brand = new Set() } = {}) {
  /** @type {Map<string, {frequency: number, sources: Map<string, number>, variants: Map<string, number>, perDoc: Map<string, object>}>} */
  const terms = new Map();
  let totalTerms = 0;

  for (const doc of documents) {
    for (const [sectionName, entries] of Object.entries(doc.sections ?? {})) {
      const bucket = doc.kind === 'social' ? 'social' : SECTION_TO_BUCKET[sectionName] ?? 'body';
      for (const entry of entries ?? []) {
        totalTerms += countWords(entry);
        for (const phrase of extractCandidatePhrases(entry)) {
          const key = canonicalizeTerm(phrase);
          if (containsBrandToken(key, brand)) continue;
          if (isBoilerplate(key)) continue;
          let record = terms.get(key);
          if (!record) {
            record = {
              frequency: 0,
              sources: new Map(),
              variants: new Map(),
              perDoc: new Map(),
            };
            terms.set(key, record);
          }
          let docCounts = record.perDoc.get(doc.label);
          if (!docCounts) {
            docCounts = emptyCounts();
            record.perDoc.set(doc.label, docCounts);
          }
          docCounts[bucket] += 1;
          record.frequency += 1;
          record.sources.set(doc.label, (record.sources.get(doc.label) ?? 0) + 1);
          record.variants.set(phrase, (record.variants.get(phrase) ?? 0) + 1);
        }
      }
    }
  }

  if (totalTerms === 0) return { keywords: [], totalTerms: 0 };

  const supersetFrequency = indexSupersets(terms);

  const scored = [];
  for (const [key, record] of terms) {
    if (record.frequency < minFrequency) continue;

    // Every occurrence of "manual reporting" also counted "manual", so keep only
    // the share of a term's mentions that happen outside its longest superset. A
    // term that never appears on its own contributes nothing and is dropped.
    const exclusive = record.frequency - (supersetFrequency.get(key) ?? 0);
    if (exclusive <= 0) continue;
    const exclusivityRatio = exclusive / record.frequency;

    const buckets = emptyCounts();
    let weighted = 0;
    for (const counts of record.perDoc.values()) {
      for (const [bucket, weight] of Object.entries(POSITION_WEIGHTS)) {
        buckets[bucket] += counts[bucket];
        weighted += dampen(counts[bucket]) * weight;
      }
    }

    const lengthBoost = 1 + PHRASE_LENGTH_BOOST * (key.split(' ').length - 1);
    const raw = ((weighted * exclusivityRatio * lengthBoost) / totalTerms) * 100;

    scored.push({
      key,
      text: mostCommonVariant(record.variants),
      rawRelevance: raw,
      frequency: record.frequency,
      buckets,
      source: dominantSource(record.sources),
      sources: Object.fromEntries(record.sources),
    });
  }

  const maxRaw = scored.reduce((max, item) => Math.max(max, item.rawRelevance), 0);
  const keywords = scored
    .map((item) => ({
      text: item.text,
      relevance: maxRaw > 0 ? round1((item.rawRelevance / maxRaw) * 100) : 0,
      frequency: item.frequency,
      source: item.source,
      buckets: item.buckets,
      sources: item.sources,
      key: item.key,
    }))
    .sort(
      (a, b) => b.relevance - a.relevance || b.frequency - a.frequency || a.text.localeCompare(b.text),
    );

  return { keywords, totalTerms };
}

function containsBrandToken(key, brand) {
  if (brand.size === 0) return false;
  return key.split(' ').some((word) => brand.has(word));
}

function isBoilerplate(key) {
  // Hyphenated compounds are split too, so "indieweb-avatar" is caught.
  return key.split(/[\s-]+/).some((word) => BOILERPLATE_TERMS.has(word));
}

/**
 * Maps each phrase to the frequency of its strongest longer phrase. Built by
 * walking every multi-word term and registering its contiguous sub-phrases, which
 * is O(terms) rather than comparing every pair.
 */
function indexSupersets(terms) {
  const supersets = new Map();
  for (const [key, record] of terms) {
    const words = key.split(' ');
    if (words.length < 2) continue;
    for (let size = 1; size < words.length; size += 1) {
      for (let start = 0; start + size <= words.length; start += 1) {
        const sub = words.slice(start, start + size).join(' ');
        const current = supersets.get(sub) ?? 0;
        if (record.frequency > current) supersets.set(sub, record.frequency);
      }
    }
  }
  return supersets;
}

function mostCommonVariant(variants) {
  let best = null;
  let bestCount = -1;
  for (const [variant, count] of variants) {
    // Prefer the more frequent surface form, then the shorter one for stability.
    if (count > bestCount || (count === bestCount && variant.length < best.length)) {
      best = variant;
      bestCount = count;
    }
  }
  return best;
}

/** Source attribution (handoff section 2.3.6): the page that mentions a term most. */
function dominantSource(sources) {
  let best = null;
  let bestCount = -1;
  for (const [label, count] of sources) {
    if (count > bestCount || (count === bestCount && label.localeCompare(best) < 0)) {
      best = label;
      bestCount = count;
    }
  }
  return best ?? 'Website: /';
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

/** Relevance tiers drive the hot/warm/cool tag colours in the dashboard. */
export function heatTier(relevance) {
  if (relevance >= 66) return 'hot';
  if (relevance >= 33) return 'warm';
  return 'cool';
}
