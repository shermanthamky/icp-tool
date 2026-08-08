import { normalizeWhitespace, readsAsNounPhrase, splitSentences, titleCase } from './text.js';

/**
 * Structured insights per handoff section 2.3.5: top 5 pain points, 4 value
 * propositions, 4 differentiators, 4 social-proof phrases. Every entry keeps the
 * page or post it came from so the dashboard can show attribution.
 */

const PROOF_SIGNALS = [
  /\b\d[\d,.]*\s*(?:k|m|b)?\+?\s*(?:customers|clients|companies|teams|brands|businesses|users|developers|marketers|agencies|stores|merchants)\b/i,
  /\btrusted by\b/i,
  /\bloved by\b/i,
  /\bjoin\s+\d/i,
  /\bused by\b/i,
  /\brated\b.*\b(?:g2|capterra|trustpilot|stars?)\b/i,
  /\b\d{1,3}(?:\.\d+)?%\s*(?:satisfaction|retention|uptime|faster|more|increase|growth|of)\b/i,
  /\b(?:award|awarded|leader|#1|no\.\s?1)\b/i,
  /\b\d{1,3}(?:,\d{3})*\+\b/,
  /\b(?:testimonial|case study|customer story)\b/i,
];

const PROOF_NOISE = /\b(?:cookie|privacy policy|terms of service|subscribe|newsletter)\b/i;

export function buildInsights({ themes, documents, companyName }) {
  const painPoints = topFrom(themes.painPoints, 5);
  const valueProps = topFrom(themes.outcomes, 4);
  const differentiators = topFrom(themes.differentiators, 4);
  const socialProof = extractSocialProof(documents, {
    companyName,
    fallbackOutcome: valueProps[0]?.text,
  });

  return {
    insights: {
      painPoints: painPoints.map((entry) => entry.text),
      valueProps: valueProps.map((entry) => entry.text),
      differentiators: differentiators.map((entry) => entry.text),
      socialProof: socialProof.map((entry) => entry.text),
    },
    attribution: {
      painPoints,
      valueProps,
      differentiators,
      socialProof,
    },
  };
}

/**
 * Insights are read as copy, so candidates are preferred in this order:
 * noun phrases ("manual reporting"), then any other phrase, then bare words.
 * Relevance order is preserved inside each tier.
 */
function topFrom(themeKeywords = [], limit) {
  const toEntry = (keyword) => ({
    text: keyword.text,
    source: keyword.source,
    relevance: keyword.relevance,
  });
  const tiers = [[], [], []];
  for (const keyword of themeKeywords) {
    const isPhrase = keyword.text.includes(' ');
    if (isPhrase && readsAsNounPhrase(keyword.text)) tiers[0].push(keyword);
    else if (isPhrase) tiers[1].push(keyword);
    else tiers[2].push(keyword);
  }
  return tiers.flat().slice(0, limit).map(toEntry);
}

function extractSocialProof(documents, { companyName, fallbackOutcome }) {
  const found = [];
  const seen = new Set();

  for (const doc of documents) {
    const entries = [
      ...(doc.sections?.headings ?? []),
      ...(doc.sections?.body ?? []),
      ...(doc.sections?.meta ?? []),
    ];
    for (const entry of entries) {
      for (const sentence of splitSentences(entry)) {
        const clean = normalizeWhitespace(sentence);
        if (clean.length < 12 || clean.length > 120) continue;
        if (PROOF_NOISE.test(clean)) continue;
        if (!PROOF_SIGNALS.some((pattern) => pattern.test(clean))) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ text: clean, source: doc.label, matched: true });
      }
    }
  }

  // Strongest-looking proof first: shorter, number-bearing claims read best in copy.
  found.sort((a, b) => proofWeight(b) - proofWeight(a));
  const selected = found.slice(0, 4);

  if (selected.length < 4) {
    for (const filler of proofFallbacks(companyName, fallbackOutcome)) {
      if (selected.length >= 4) break;
      if (seen.has(filler.toLowerCase())) continue;
      seen.add(filler.toLowerCase());
      selected.push({ text: filler, source: 'Derived: analysis summary', matched: false });
    }
  }

  return selected;
}

function proofWeight(entry) {
  let weight = 0;
  if (/\d/.test(entry.text)) weight += 3;
  if (/\+/.test(entry.text)) weight += 1;
  if (/trusted|loved|used by|join/i.test(entry.text)) weight += 2;
  if (entry.text.length <= 60) weight += 1;
  return weight;
}

/**
 * Used only when the sources contain no quantified proof. Clearly attributed as
 * derived so a marketer does not mistake it for a real customer claim.
 */
function proofFallbacks(companyName, outcome) {
  const brand = companyName ? titleCase(companyName) : 'the team';
  const win = outcome ?? 'better results';
  return [
    `Teams choose ${brand} for ${win}.`,
    `No quantified proof point found on the analysed pages — add one.`,
    `Suggested proof to collect: customer count or ${win} percentage.`,
    `Suggested proof to collect: a named customer quote about ${win}.`,
  ];
}
