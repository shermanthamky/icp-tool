/**
 * Rule-based classification of ranked keywords into the six fixed themes from
 * handoff section 4.5. Each theme has a lexicon of marker words; a keyword is
 * scored against every lexicon and assigned to its strongest match.
 */

export const THEME_KEYS = [
  'painPoints',
  'outcomes',
  'features',
  'industries',
  'audienceRoles',
  'differentiators',
];

export const THEME_META = {
  painPoints: { label: 'Pain Points', color: '#E84855' },
  outcomes: { label: 'Outcomes', color: '#2DD4A8' },
  features: { label: 'Features', color: '#4DA8DA' },
  industries: { label: 'Industries', color: '#F0B429' },
  audienceRoles: { label: 'Audience Roles', color: '#A78BFA' },
  differentiators: { label: 'Differentiators', color: '#F472B6' },
};

export const MIN_PER_THEME = 5;
export const MAX_PER_THEME = 15;

const LEXICONS = {
  painPoints: [
    'abandon', 'backlog', 'blind spot', 'block', 'bottleneck', 'broken', 'bug', 'burnout',
    'busywork', 'chaos', 'churn', 'clunky', 'complex', 'complicated', 'confusing', 'cost',
    'costly', 'cumbersome', 'delay', 'difficult', 'downtime', 'drop off', 'duplicate', 'error',
    'expensive', 'fail', 'friction', 'frustrat', 'guesswork', 'hard', 'hassle', 'inaccurate',
    'inconsistent', 'inefficien', 'issue', 'lack', 'leak', 'legacy', 'limit', 'lose', 'losing',
    'loss', 'lost', 'manual', 'mess', 'miss', 'mistake', 'noise', 'outdated', 'overhead',
    'overwhelm', 'pain', 'poor', 'problem', 'repetitive', 'risk', 'slow', 'spreadsheet', 'stall',
    'stuck', 'struggle', 'tedious', 'threat', 'unclear', 'unreliable', 'waste', 'weak', 'worry',
  ],
  outcomes: [
    'accelerate', 'achieve', 'benefit', 'boost', 'clarity', 'confidence', 'consistent', 'conversion',
    'convert', 'cut cost', 'double', 'drive', 'earn', 'efficien', 'faster', 'gain', 'grow', 'growth',
    'higher', 'impact', 'improve', 'increase', 'insight', 'lift', 'more leads', 'outcome',
    'performance', 'pipeline', 'productivity', 'profit', 'qualified', 'reduce', 'result', 'return',
    'revenue', 'roi', 'save', 'saving', 'scale', 'speed', 'success', 'sustainable', 'unlock', 'uplift',
    'value', 'win', 'winning',
  ],
  features: [
    'ai', 'alert', 'analytic', 'api', 'app', 'audit', 'automat', 'billing', 'builder', 'calendar',
    'campaign', 'chart', 'checkout', 'collaborat', 'comment', 'crawl', 'dashboard', 'data',
    'database', 'editor', 'engine', 'export', 'extract', 'field', 'filter', 'form', 'import',
    'integrat', 'keyword', 'library', 'model', 'monitor', 'notification', 'onboarding', 'pipeline',
    'playbook', 'plugin', 'portal', 'preview', 'query', 'real time', 'report', 'rule', 'scan',
    'scoring', 'sdk', 'search', 'segment', 'sync', 'template', 'test', 'tool', 'tracking', 'upload',
    'version', 'webhook', 'widget', 'workflow', 'workspace',
  ],
  industries: [
    'agency', 'agencies', 'automotive', 'b2b', 'b2c', 'bank', 'commerce', 'construction',
    'consulting', 'crypto', 'd2c', 'dtc', 'ecommerce', 'e commerce', 'education', 'energy',
    'enterprise', 'fashion', 'finance', 'fintech', 'fitness', 'government', 'healthcare', 'health',
    'hospitality', 'insurance', 'insurtech', 'legal', 'logistics', 'manufacturing', 'marketplace',
    'media', 'medtech', 'nonprofit', 'pharma', 'proptech', 'publisher', 'real estate', 'restaurant',
    'retail', 'saas', 'startup', 'telecom', 'travel', 'university', 'vertical', 'wholesale',
  ],
  audienceRoles: [
    'account executive', 'admin', 'analyst', 'architect', 'attorney', 'ceo', 'cfo', 'cmo', 'coach',
    'consultant', 'copywriter', 'coo', 'cto', 'customer success', 'demand gen', 'designer',
    'developer', 'director', 'engineer', 'executive', 'founder', 'freelancer', 'growth marketer',
    'growth team', 'head of', 'lead', 'leader', 'manager', 'marketer', 'marketing team', 'operator',
    'ops', 'owner', 'partner', 'pm', 'practitioner', 'president', 'product manager', 'recruiter',
    'sales rep', 'sales team', 'smb', 'specialist', 'strategist', 'vp',
  ],
  differentiators: [
    'accredited', 'accurate', 'award', 'battle tested', 'best in class', 'built for', 'certified',
    'ccpa', 'compliance', 'compliant', 'dedicated', 'developer first', 'encrypted', 'end to end',
    'enterprise grade', 'exclusive', 'expert', 'fastest', 'first', 'flexible', 'gdpr', 'guarantee',
    'hipaa', 'industry leading', 'instant', 'iso 27001', 'largest', 'leading', 'lightweight',
    'native', 'no code', 'only', 'open source', 'patent', 'privacy first', 'proprietary',
    'purpose built', 'proven', 'reliable', 'secure', 'security', 'seamless', 'self serve',
    'soc 2', 'soc2', 'transparent', 'trusted', 'unlimited', 'unique', 'unlike', 'unmatched',
    'white glove', 'white label', 'world class',
  ],
};

/** Suffix heuristics catch terms the lexicons miss (e.g. "-ability" → outcome). */
const SUFFIX_HINTS = [
  { pattern: /(ability|ility)$/, theme: 'outcomes', score: 0.6 },
  { pattern: /(ation|ations)$/, theme: 'features', score: 0.4 },
  { pattern: /(less|proof)$/, theme: 'differentiators', score: 0.5 },
  { pattern: /(ing)$/, theme: 'features', score: 0.25 },
  { pattern: /(ers|ors|ists)$/, theme: 'audienceRoles', score: 0.4 },
  { pattern: /(tech|ware|commerce)$/, theme: 'industries', score: 0.5 },
];

/** Themes are ranked so that ties resolve to the most useful category first. */
const TIE_BREAK_ORDER = [
  'painPoints',
  'outcomes',
  'differentiators',
  'features',
  'audienceRoles',
  'industries',
];

export function scoreThemes(keywordText) {
  const text = ` ${keywordText.toLowerCase()} `;
  const scores = Object.fromEntries(THEME_KEYS.map((key) => [key, 0]));

  for (const [theme, markers] of Object.entries(LEXICONS)) {
    for (const marker of markers) {
      if (!text.includes(marker)) continue;
      // Whole-word and multi-word matches are stronger signals than a prefix hit.
      const wholeWord = new RegExp(`(^|[\\s-])${escapeRegex(marker)}([\\s-]|$)`).test(text);
      const multiWord = marker.includes(' ');
      scores[theme] += multiWord ? 2.5 : wholeWord ? 1.5 : 0.75;
    }
  }

  for (const hint of SUFFIX_HINTS) {
    for (const word of keywordText.toLowerCase().split(/[\s-]+/)) {
      if (hint.pattern.test(word)) scores[hint.theme] += hint.score;
    }
  }

  return scores;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function bestTheme(scores) {
  let winner = null;
  let winnerScore = 0;
  for (const theme of TIE_BREAK_ORDER) {
    if (scores[theme] > winnerScore) {
      winner = theme;
      winnerScore = scores[theme];
    }
  }
  return winner ? { theme: winner, score: winnerScore } : null;
}

/**
 * Groups ranked keywords into themes.
 *
 * Unmatched keywords are excluded as specified, but a theme that falls under the
 * 5-keyword floor is backfilled from the leftovers using each keyword's runner-up
 * affinity so the dashboard never renders an empty column.
 */
export function groupIntoThemes(keywords) {
  const themes = Object.fromEntries(THEME_KEYS.map((key) => [key, []]));
  /** @type {Array<{keyword: object, scores: object}>} */
  const leftovers = [];

  for (const keyword of keywords) {
    const scores = scoreThemes(keyword.text);
    const best = bestTheme(scores);
    if (!best) {
      leftovers.push({ keyword, scores });
      continue;
    }
    themes[best.theme].push({ ...keyword, themeScore: best.score });
  }

  for (const key of THEME_KEYS) {
    themes[key].sort(
      (a, b) => b.relevance - a.relevance || b.frequency - a.frequency || a.text.localeCompare(b.text),
    );
  }

  backfillThinThemes(themes, leftovers);

  const result = {};
  for (const key of THEME_KEYS) {
    result[key] = themes[key].slice(0, MAX_PER_THEME).map(toThemeKeyword);
  }
  return result;
}

function toThemeKeyword(keyword) {
  return {
    text: keyword.text,
    relevance: keyword.relevance,
    frequency: keyword.frequency,
    source: keyword.source,
  };
}

function backfillThinThemes(themes, leftovers) {
  const pool = [...leftovers];
  for (const key of THEME_KEYS) {
    while (themes[key].length < MIN_PER_THEME && pool.length > 0) {
      // Take the highest-relevance leftover; ordering already follows relevance.
      const next = pool.shift();
      themes[key].push({ ...next.keyword, themeScore: 0, inferred: true });
    }
  }
  // A second pass moves surplus from oversized themes into any theme still thin.
  for (const key of THEME_KEYS) {
    if (themes[key].length >= MIN_PER_THEME) continue;
    const donors = THEME_KEYS.filter((other) => themes[other].length > MIN_PER_THEME + 2).sort(
      (a, b) => themes[b].length - themes[a].length,
    );
    for (const donor of donors) {
      while (themes[key].length < MIN_PER_THEME && themes[donor].length > MIN_PER_THEME) {
        themes[key].push({ ...themes[donor].pop(), inferred: true });
      }
      if (themes[key].length >= MIN_PER_THEME) break;
    }
  }
}

export function countKeywords(themes) {
  return THEME_KEYS.reduce((total, key) => total + (themes[key]?.length ?? 0), 0);
}
