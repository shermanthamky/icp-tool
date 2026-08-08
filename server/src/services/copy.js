import { titleCase } from './analysis/text.js';

/**
 * Copy recommendation generation (handoff section 5.2).
 *
 * Deterministic template composition over the analysed keyword themes and
 * insights: 5 headlines, 3 subheads, 4 benefits, 4 CTAs, and Google Ads
 * clusters, angles, and negatives. Recomputed on demand per goal rather than
 * stored, so switching goals on the copy page is always consistent with the
 * latest analysis.
 */

export const GOALS = ['demo', 'leads', 'purchase', 'awareness'];

export const GOAL_META = {
  demo: { label: 'Demo Bookings', style: 'Action verb' },
  leads: { label: 'Lead Generation', style: 'Value verb' },
  purchase: { label: 'Purchases / Signups', style: 'Urgency verb' },
  awareness: { label: 'Brand Awareness', style: 'Education verb' },
};

export const BASE_NEGATIVE_KEYWORDS = [
  'free',
  'tutorial',
  'course',
  'template',
  'diy',
  'open source',
  'download',
  'pdf',
  'examples',
  'what is',
  'definition',
  'wiki',
  'reddit',
  'youtube',
  'jobs',
];

/** Goal-specific negatives layered on top of the shared list. */
const GOAL_NEGATIVES = {
  demo: ['self serve', 'no sales call', 'pricing calculator'],
  leads: ['unsubscribe', 'spam', 'purchased list'],
  purchase: ['trial only', 'freeware', 'crack', 'coupon code'],
  awareness: ['login', 'sign in', 'support ticket'],
};

const CTA_PATTERNS = {
  demo: (context) => [
    'Book a Demo',
    'Schedule a Walkthrough',
    'See It in Action',
    `Book a ${titleCase(context.outcomeShort)} Demo`,
  ],
  leads: (context) => [
    'Get Started',
    'Start Your Free Trial Today',
    'Try It Free',
    `Get Your ${titleCase(context.outcomeShort)} Plan`,
  ],
  purchase: (context) => [
    'Start Now',
    'Get Full Access Instantly',
    `Unlock ${titleCase(context.outcome)}`,
    'Buy Now, Launch Today',
  ],
  awareness: (context) => [
    'Learn More',
    `Discover ${titleCase(context.differentiator)}`,
    'See How It Works',
    `Explore the ${titleCase(context.outcomeShort)} Guide`,
  ],
};

function firstText(entries, fallback) {
  const value = entries?.[0];
  if (!value) return fallback;
  return typeof value === 'string' ? value : value.text ?? fallback;
}

function textsFrom(entries = [], limit) {
  return entries
    .slice(0, limit)
    .map((entry) => (typeof entry === 'string' ? entry : entry.text))
    .filter(Boolean);
}

function shorten(value, maxWords = 2) {
  return value.split(' ').slice(0, maxWords).join(' ');
}

/**
 * @param {object} args
 * @param {object} args.themes    grouped keyword themes
 * @param {object} args.insights  structured insights
 * @param {string} args.goal      campaign goal
 * @param {string} args.companyName
 */
export function generateCopyRecommendations({ themes = {}, insights = {}, goal, companyName }) {
  if (!GOALS.includes(goal)) {
    throw new Error(`Unsupported campaign goal: ${goal}`);
  }

  const brand = companyName ? titleCase(companyName) : 'Your product';
  const pain = firstText(insights.painPoints ?? themes.painPoints, 'wasted ad spend');
  const painAlt = (insights.painPoints ?? [])[1] ?? pain;
  const outcome = firstText(insights.valueProps ?? themes.outcomes, 'measurable growth');
  const outcomeAlt = (insights.valueProps ?? [])[1] ?? outcome;
  const differentiator = firstText(
    insights.differentiators ?? themes.differentiators,
    'purpose-built platform',
  );
  const feature = firstText(themes.features, 'automated workflows');
  const role = firstText(themes.audienceRoles, 'growth teams');
  const industry = firstText(themes.industries, 'modern teams');
  const proof = firstText(insights.socialProof, null);

  const context = {
    brand,
    pain,
    painAlt,
    outcome,
    outcomeAlt,
    outcomeShort: shorten(outcome),
    differentiator,
    feature,
    role,
    industry,
    proof,
  };

  return {
    goal,
    goalLabel: GOAL_META[goal].label,
    headlines: buildHeadlines(context, goal),
    subheads: buildSubheads(context),
    benefits: buildBenefits(context),
    ctas: CTA_PATTERNS[goal](context).map((cta) => cta.trim()),
    adKeywords: {
      clusters: buildClusters(themes),
      angles: buildAngles(context, goal),
      negatives: buildNegatives(goal, themes),
    },
  };
}

/**
 * Four of the five patterns are goal-independent; the fourth slot carries the
 * goal's framing so switching goals on the copy page changes the hero options,
 * not only the CTAs.
 */
const GOAL_HEADLINES = {
  demo: (context) => `See ${titleCase(context.outcome)} in Action, Live`,
  leads: (context) => `Finally, a Solution That Delivers on ${titleCase(context.outcome)}`,
  purchase: (context) => `Get ${titleCase(context.outcome)} Without the Wait`,
  awareness: (context) => `What ${titleCase(context.pain)} Is Really Costing You`,
};

function buildHeadlines(context, goal) {
  return [
    `Stop Losing Revenue to ${titleCase(context.pain)}`,
    `${titleCase(context.outcome)} Starts Here`,
    `The ${titleCase(context.differentiator)} Built for Growth`,
    GOAL_HEADLINES[goal](context),
    `Transform Your Approach to ${titleCase(context.pain)}`,
  ];
}

function buildSubheads(context) {
  return [
    `Join thousands of teams who have already unlocked ${context.outcome} with ${context.brand}.`,
    `${context.brand} helps you eliminate ${context.pain} and unlock ${context.outcome} — in minutes.`,
    `Purpose-built for ${context.role} that need ${context.differentiator} without the enterprise price tag.`,
  ];
}

function buildBenefits(context) {
  return [
    `Eliminate ${context.pain} with automated, intelligent workflows`,
    `Achieve ${context.outcome} 3x faster than with legacy solutions`,
    `Built with ${context.differentiator} at the core — no compromises`,
    `Scale confidently with ${context.feature} trusted by industry leaders`,
  ];
}

function buildClusters(themes) {
  return [
    { name: 'Primary', keywords: textsFrom(themes.outcomes, 6) },
    { name: 'Problem-Aware', keywords: textsFrom(themes.painPoints, 6) },
    { name: 'Solution-Aware', keywords: textsFrom(themes.features, 6) },
  ];
}

const GOAL_ANGLES = {
  demo: (context) => `Watch ${titleCase(context.brand)} fix ${context.pain} in a 20-minute walkthrough.`,
  leads: (context) => `Still fighting ${context.pain}? Here is the faster path to ${context.outcomeAlt}.`,
  purchase: (context) => `${titleCase(context.outcome)} today — no procurement cycle required.`,
  awareness: (context) => `The real cost of ${context.pain}, measured across ${context.industry}.`,
};

function buildAngles(context, goal) {
  return [
    `The ${titleCase(context.outcome)} Playbook: How Top Teams Win`,
    GOAL_ANGLES[goal](context),
    `${titleCase(context.differentiator)} for ${titleCase(context.role)} in ${titleCase(context.industry)}`,
  ];
}

function buildNegatives(goal, themes) {
  const negatives = [...BASE_NEGATIVE_KEYWORDS, ...(GOAL_NEGATIVES[goal] ?? [])];
  // Job-seeker and student traffic is the most common waste for these terms.
  const roleTerms = textsFrom(themes.audienceRoles, 2).map((role) => `${role} salary`);
  return [...new Set([...negatives, ...roleTerms, 'internship', 'certification'])];
}

export default generateCopyRecommendations;
