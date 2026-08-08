import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BASE_NEGATIVE_KEYWORDS,
  GOALS,
  generateCopyRecommendations,
} from '../src/services/copy.js';
import {
  copyRecommendationsToReport,
  keywordsToCsv,
  safeFilename,
} from '../src/services/export.js';

const THEMES = {
  painPoints: [
    { text: 'manual reporting', relevance: 90, frequency: 8, source: 'Website: /' },
    { text: 'slow checkout', relevance: 70, frequency: 5, source: 'Website: /pricing' },
  ],
  outcomes: [
    { text: 'conversion analytics', relevance: 95, frequency: 9, source: 'Website: /' },
    { text: 'qualified pipeline', relevance: 60, frequency: 4, source: 'Website: /' },
  ],
  features: [{ text: 'attribution reporting', relevance: 80, frequency: 6, source: 'Website: /features' }],
  industries: [{ text: 'ecommerce brands', relevance: 75, frequency: 7, source: 'Website: /' }],
  audienceRoles: [{ text: 'growth marketers', relevance: 65, frequency: 5, source: 'Website: /about' }],
  differentiators: [{ text: 'transparent pricing', relevance: 55, frequency: 3, source: 'Website: /pricing' }],
};

const INSIGHTS = {
  painPoints: ['manual reporting', 'slow checkout'],
  valueProps: ['conversion analytics', 'qualified pipeline'],
  differentiators: ['transparent pricing'],
  socialProof: ['Trusted by 4,200+ ecommerce brands'],
};

function generate(goal) {
  return generateCopyRecommendations({
    themes: THEMES,
    insights: INSIGHTS,
    goal,
    companyName: 'Northwind',
  });
}

test('every goal returns the documented number of recommendations', () => {
  for (const goal of GOALS) {
    const copy = generate(goal);
    assert.equal(copy.headlines.length, 5, `${goal} headlines`);
    assert.equal(copy.subheads.length, 3, `${goal} subheads`);
    assert.equal(copy.benefits.length, 4, `${goal} benefits`);
    assert.equal(copy.ctas.length, 4, `${goal} ctas`);
    assert.equal(copy.adKeywords.clusters.length, 3, `${goal} clusters`);
    assert.equal(copy.adKeywords.angles.length, 3, `${goal} angles`);
    assert.ok(copy.adKeywords.negatives.length >= 10, `${goal} has at least 10 negatives`);
  }
});

test('copy is built from the analysed keywords', () => {
  const copy = generate('leads');
  assert.equal(copy.headlines[0], 'Stop Losing Revenue to Manual Reporting');
  assert.ok(copy.subheads[1].includes('Northwind'), 'company name appears in the subhead');
  assert.ok(copy.benefits[0].includes('manual reporting'));
  assert.deepEqual(copy.adKeywords.clusters.map((cluster) => cluster.name), [
    'Primary',
    'Problem-Aware',
    'Solution-Aware',
  ]);
  assert.deepEqual(copy.adKeywords.clusters[0].keywords, ['conversion analytics', 'qualified pipeline']);
  assert.deepEqual(copy.adKeywords.clusters[1].keywords, ['manual reporting', 'slow checkout']);
});

test('each goal has its own CTA voice and a distinct hero option', () => {
  assert.equal(generate('demo').ctas[0], 'Book a Demo');
  assert.equal(generate('leads').ctas[0], 'Get Started');
  assert.equal(generate('purchase').ctas[0], 'Start Now');
  assert.equal(generate('awareness').ctas[0], 'Learn More');

  const headlines = new Set(GOALS.map((goal) => generate(goal).headlines[3]));
  assert.equal(headlines.size, GOALS.length, 'the goal-specific headline differs per goal');
});

test('negative keywords always include the documented baseline', () => {
  const negatives = generate('leads').adKeywords.negatives;
  for (const keyword of BASE_NEGATIVE_KEYWORDS) {
    assert.ok(negatives.includes(keyword), `${keyword} is present`);
  }
  assert.equal(new Set(negatives).size, negatives.length, 'no duplicates');
});

test('missing analysis data falls back rather than throwing', () => {
  const copy = generateCopyRecommendations({ themes: {}, insights: {}, goal: 'demo', companyName: null });
  assert.equal(copy.headlines.length, 5);
  assert.ok(copy.headlines.every((headline) => headline.length > 0));
  assert.deepEqual(copy.adKeywords.clusters[0].keywords, []);
});

test('an unsupported goal is rejected', () => {
  assert.throws(() => generateCopyRecommendations({ goal: 'virality' }), /Unsupported campaign goal/);
});

test('CSV export uses the documented columns and escapes cells', () => {
  const csv = keywordsToCsv({
    ...THEMES,
    painPoints: [{ text: 'slow, clunky checkout', relevance: 92.3, frequency: 34, source: 'Website: /pricing' }],
  });
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines[0], 'Keyword,Theme,Relevance,Frequency,Source');
  assert.equal(lines[1], '"slow, clunky checkout",Pain Points,92.3,34,Website: /pricing');
  assert.equal(lines.length, 1 + 7, 'one row per keyword across all themes');
});

test('the text report contains every copy section', () => {
  const report = copyRecommendationsToReport({
    project: { name: 'Northwind', url: 'https://northwind.test', linkedin: null, twitter: null },
    copy: generate('demo'),
    insights: INSIGHTS,
    themes: THEMES,
  });
  for (const heading of [
    'HERO HEADLINES',
    'SUPPORTING SUBHEADS',
    'BENEFIT STATEMENTS',
    'CALLS TO ACTION',
    'GOOGLE ADS — KEYWORD CLUSTERS',
    'GOOGLE ADS — MESSAGE ANGLES',
    'GOOGLE ADS — NEGATIVE KEYWORDS',
    'SOURCE INSIGHTS',
    'TOP KEYWORDS BY THEME',
  ]) {
    assert.ok(report.includes(heading), `${heading} is present`);
  }
  assert.ok(report.includes('Book a Demo'));
  assert.ok(report.includes('Demo Bookings (demo)'));
});

test('export filenames are filesystem safe', () => {
  assert.equal(safeFilename('Acme Inc. / EMEA', 'keywords.csv'), 'acme_inc_emea_keywords.csv');
  assert.equal(safeFilename('', 'keywords.csv'), 'project_keywords.csv');
});
