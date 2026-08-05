import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canonicalizeTerm,
  extractCandidatePhrases,
  readsAsNounPhrase,
  splitSentences,
} from '../src/services/analysis/text.js';
import { brandTokens, extractKeywords, heatTier } from '../src/services/analysis/keywords.js';
import { groupIntoThemes, MAX_PER_THEME, scoreThemes, THEME_KEYS } from '../src/services/analysis/themes.js';
import { buildInsights } from '../src/services/analysis/insights.js';
import { isAllowed, parseRobots } from '../src/services/analysis/robots.js';
import { isPrivateAddress, assertAllowedTarget } from '../src/services/analysis/net-guard.js';
import { discoverLinks, extractPageContent, inferCompanyName } from '../src/services/analysis/scraper.js';
import { isLikelyAuthWall, twitterHandle } from '../src/services/analysis/social.js';
import { PAGES } from './fixtures/site.js';

function doc(sections, overrides = {}) {
  return { label: 'Website: /', kind: 'website', sections, ...overrides };
}

test('candidate phrases break on stop words and punctuation', () => {
  const phrases = extractCandidatePhrases('Stop losing revenue to slow checkout, and manual reporting');
  assert.ok(phrases.includes('slow checkout'));
  assert.ok(phrases.includes('manual reporting'));
  // "checkout and manual" would cross both a comma and a stop word.
  assert.ok(!phrases.includes('checkout manual'));
});

test('sentence splitting keeps thousands separators intact', () => {
  const sentences = splitSentences('Trusted by 4,200+ ecommerce brands. Rated 4.8 stars on G2.');
  assert.deepEqual(sentences, ['Trusted by 4,200+ ecommerce brands.', 'Rated 4.8 stars on G2.']);
});

test('canonicalization folds plurals onto one term', () => {
  assert.equal(canonicalizeTerm('integrations'), 'integration');
  assert.equal(canonicalizeTerm('agencies'), 'agency');
  assert.equal(canonicalizeTerm('analytics'), 'analytic');
});

test('noun-phrase detection rejects mid-clause fragments', () => {
  assert.equal(readsAsNounPhrase('manual reporting'), true);
  assert.equal(readsAsNounPhrase('teams stop losing'), false);
  assert.equal(readsAsNounPhrase('reduce checkout abandonment'), false);
});

test('relevance weights headings above body copy and normalises to 100', () => {
  // One heading mention scores 3.0; two body mentions score 2.0.
  const { keywords } = extractKeywords([
    doc({ headings: ['slow checkout'], body: ['manual reporting', 'manual reporting'] }),
  ]);
  const top = keywords[0];
  assert.equal(top.relevance, 100);
  assert.equal(top.text, 'slow checkout', 'a heading mention outweighs two body mentions');
  assert.ok(keywords.every((keyword) => keyword.relevance <= 100 && keyword.relevance >= 0));

  const body = keywords.find((keyword) => keyword.text === 'manual reporting');
  assert.ok(body.relevance < 100 && body.relevance > 40, 'body copy still scores, but lower');
});

test('repetition on one page cannot dominate the whole scale', () => {
  const { keywords } = extractKeywords([
    doc({
      headings: ['conversion analytics'],
      // A directory page that repeats one phrase hundreds of times.
      body: Array.from({ length: 400 }, () => 'partner directory listing'),
    }),
  ]);
  const heading = keywords.find((keyword) => keyword.text === 'conversion analytics');
  const repeated = keywords.find((keyword) => keyword.text === 'partner directory listing');
  assert.equal(repeated.frequency, 400, 'the raw count is still reported');
  assert.ok(
    heading.relevance > 20,
    `a heading term keeps a meaningful score (got ${heading.relevance})`,
  );
});

test('page furniture is excluded from the keyword set', () => {
  const { keywords } = extractKeywords([
    doc({ body: ['indieweb avatar', 'indieweb-avatar', 'favicon image', 'conversion analytics'] }),
  ]);
  const texts = keywords.map((keyword) => keyword.text);
  assert.ok(texts.includes('conversion analytics'));
  assert.ok(!texts.some((text) => /avatar|favicon|image/.test(text)), 'alt-text noise is dropped');
});

test('keyword frequency counts every mention and records a source', () => {
  const { keywords } = extractKeywords([
    doc({ body: ['manual reporting is slow'] }),
    doc({ body: ['manual reporting again'] }, { label: 'Website: /pricing' }),
    doc({ body: ['manual reporting once more'] }, { label: 'Website: /pricing' }),
  ]);
  const term = keywords.find((keyword) => keyword.text === 'manual reporting');
  assert.equal(term.frequency, 3);
  assert.equal(term.source, 'Website: /pricing', 'attributed to the page mentioning it most');
});

test('a sub-phrase that never appears alone is dropped', () => {
  const { keywords } = extractKeywords([
    doc({ body: ['manual reporting', 'manual reporting', 'attribution reporting'] }),
  ]);
  const texts = keywords.map((keyword) => keyword.text);
  assert.ok(texts.includes('manual reporting'));
  assert.ok(!texts.includes('manual'), '"manual" only ever occurs inside "manual reporting"');
  assert.ok(texts.includes('reporting'), '"reporting" appears in two different phrases');
});

test('brand tokens are excluded but generic words in the name are kept', () => {
  const brand = brandTokens({ companyName: 'Northwind Analytics', url: 'https://northwind.com' });
  assert.ok(brand.has('northwind'));
  assert.ok(!brand.has('analytics'), 'analytics is a legitimate keyword, not a brand token');

  const { keywords } = extractKeywords(
    [doc({ headings: ['Northwind Analytics'], body: ['conversion analytics', 'northwind analytics'] })],
    { brand },
  );
  assert.ok(!keywords.some((keyword) => keyword.text.includes('northwind')));
  assert.ok(keywords.some((keyword) => keyword.text === 'conversion analytics'));
});

test('social copy is weighted lower than website copy', () => {
  const { keywords } = extractKeywords([
    doc({ body: ['website phrase here'] }),
    { label: 'Social: LinkedIn About', kind: 'social', sections: { body: ['social phrase here'] } },
  ]);
  const website = keywords.find((keyword) => keyword.text === 'website phrase');
  const social = keywords.find((keyword) => keyword.text === 'social phrase');
  assert.ok(website.relevance > social.relevance);
});

test('heat tiers follow the documented thresholds', () => {
  assert.equal(heatTier(92), 'hot');
  assert.equal(heatTier(40), 'warm');
  assert.equal(heatTier(12), 'cool');
});

test('theme scoring matches the intended category', () => {
  assert.ok(scoreThemes('slow checkout').painPoints > 0);
  assert.ok(scoreThemes('increase conversion').outcomes > 0);
  assert.ok(scoreThemes('attribution reporting').features > 0);
  assert.ok(scoreThemes('ecommerce brands').industries > 0);
  assert.ok(scoreThemes('growth marketers').audienceRoles > 0);
  assert.ok(scoreThemes('soc 2 compliant').differentiators > 0);
});

test('grouping produces all six themes and caps each one', () => {
  const keywords = Array.from({ length: 200 }, (_value, index) => ({
    text: `slow checkout ${index}`,
    relevance: 100 - index * 0.4,
    frequency: 3,
    source: 'Website: /',
  }));
  const themes = groupIntoThemes(keywords);
  assert.deepEqual(Object.keys(themes), THEME_KEYS);
  for (const key of THEME_KEYS) {
    assert.ok(themes[key].length <= MAX_PER_THEME, `${key} respects the cap`);
  }
  const relevances = themes.painPoints.map((keyword) => keyword.relevance);
  assert.deepEqual(relevances, [...relevances].sort((a, b) => b - a), 'sorted by relevance');
});

test('insights prefer phrases and extract quantified proof with attribution', () => {
  const themes = {
    painPoints: [
      { text: 'manual', relevance: 90, frequency: 9, source: 'Website: /' },
      { text: 'manual reporting', relevance: 80, frequency: 4, source: 'Website: /pricing' },
    ],
    outcomes: [{ text: 'conversion analytics', relevance: 70, frequency: 5, source: 'Website: /' }],
    differentiators: [{ text: 'transparent pricing', relevance: 60, frequency: 3, source: 'Website: /pricing' }],
  };
  const documents = [
    doc({
      headings: ['Trusted by 4,200+ ecommerce brands'],
      body: ['We publish our uptime.', 'Rated 4.8 stars on G2.'],
    }),
  ];

  const { insights, attribution } = buildInsights({ themes, documents, companyName: 'Northwind' });
  assert.equal(insights.painPoints[0], 'manual reporting', 'phrase wins over bare word');
  assert.ok(insights.socialProof.includes('Trusted by 4,200+ ecommerce brands'));
  assert.equal(attribution.painPoints[0].source, 'Website: /pricing');
  assert.equal(insights.socialProof.length, 4);
});

test('social proof falls back to prompts when no proof exists', () => {
  const { insights } = buildInsights({
    themes: { painPoints: [], outcomes: [], differentiators: [] },
    documents: [doc({ body: ['We build software.'] })],
    companyName: 'Acme',
  });
  assert.equal(insights.socialProof.length, 4);
  assert.ok(insights.socialProof.some((entry) => /proof/i.test(entry)));
});

test('robots.txt rules are honoured, longest match first', () => {
  const robots = `User-agent: *
Disallow: /private
Allow: /private/public
User-agent: ConvertBot
Disallow: /nope`;
  assert.equal(parseRobots(robots).length, 2);
  assert.equal(isAllowed(robots, 'https://a.com/nope', 'ConvertBot/1.0'), false);
  assert.equal(isAllowed(robots, 'https://a.com/private', 'OtherBot'), false);
  assert.equal(isAllowed(robots, 'https://a.com/private/public', 'OtherBot'), true);
  assert.equal(isAllowed(robots, 'https://a.com/pricing', 'OtherBot'), true);
  assert.equal(isAllowed('', 'https://a.com/anything', 'ConvertBot'), true);
});

test('private and public addresses are classified correctly', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.5.5', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1']) {
    assert.equal(isPrivateAddress(address), true, `${address} is private`);
  }
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700::1111']) {
    assert.equal(isPrivateAddress(address), false, `${address} is public`);
  }
});

test('the crawler refuses private targets unless explicitly allowed', async () => {
  await assert.rejects(
    () => assertAllowedTarget('http://169.254.169.254/latest/meta-data', { allowPrivate: false }),
    /private address/,
  );
  await assert.rejects(() => assertAllowedTarget('http://localhost:3000', { allowPrivate: false }), /localhost/);
  await assert.rejects(() => assertAllowedTarget('file:///etc/passwd', { allowPrivate: true }), /http and https/);
  await assertAllowedTarget('http://127.0.0.1:4310', { allowPrivate: true });
});

test('page extraction splits headings, meta, and body while dropping chrome', () => {
  const page = extractPageContent(PAGES['/'], 'https://northwind.test/');
  assert.ok(page.sections.headings.some((heading) => /slow checkout/i.test(heading)));
  assert.ok(page.sections.meta.some((meta) => /real-time conversion analytics/i.test(meta)));
  assert.ok(page.sections.body.some((body) => /automated attribution reporting/i.test(body)));
  assert.ok(
    !page.sections.body.some((body) => /All rights reserved/i.test(body)),
    'footer boilerplate is excluded',
  );
  assert.ok(page.sections.body.some((body) => /Book a demo/i.test(body)), 'button labels are kept');
});

test('link discovery prioritises the documented paths and ignores noise', () => {
  const links = discoverLinks(PAGES['/'], 'https://northwind.test/', { limit: 5 });
  const paths = links.map((link) => new URL(link).pathname);
  assert.deepEqual(paths.slice(0, 4), ['/pricing', '/features', '/about', '/solutions']);
  assert.ok(!paths.includes('/login'), 'auth pages are skipped');
});

test('company name is inferred from the page title', () => {
  const page = extractPageContent(PAGES['/'], 'https://northwind.test/');
  assert.equal(inferCompanyName([page], 'https://northwind.test/'), 'Northwind Analytics');
  assert.equal(inferCompanyName([], 'https://acme-corp.io/'), 'Acme-corp');

  // A hyphen inside a word must not be treated as a title separator.
  const hyphenated = {
    title: 'Simple, privacy-friendly analytics alternative | Plausible Analytics',
    sections: {},
  };
  assert.equal(inferCompanyName([hyphenated], 'https://plausible.io/'), 'Plausible Analytics');
});

test('social helpers detect auth walls and parse handles', () => {
  assert.equal(isLikelyAuthWall('<div>Sign in to see more</div>'), true);
  assert.equal(isLikelyAuthWall('<div>Our company</div>'), false);
  assert.equal(twitterHandle('https://x.com/northwind'), 'northwind');
  assert.equal(twitterHandle('not a url'), null);
});
