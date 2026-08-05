/**
 * Minimal robots.txt support (handoff section 2.8: "before scraping, check and
 * honour disallow rules"). Implements the group/longest-match rules that matter
 * in practice: user-agent groups, Disallow, Allow, and `*`/`$` wildcards.
 */

export function parseRobots(text) {
  const groups = [];
  let current = null;
  let expectingAgents = false;

  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === 'user-agent') {
      if (!current || !expectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
        expectingAgents = true;
      }
      current.agents.push(value.toLowerCase());
      continue;
    }
    if (!current) continue;
    expectingAgents = false;
    if (field === 'disallow' || field === 'allow') {
      current.rules.push({ allow: field === 'allow', path: value });
    }
  }

  return groups;
}

function matchesPath(pattern, path) {
  if (pattern === '') return false;
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const segments = body.split('*');
  let index = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment === '') continue;
    const found = path.indexOf(segment, index);
    if (i === 0 && found !== 0) return false;
    if (found === -1) return false;
    index = found + segment.length;
  }
  if (anchored) return index === path.length;
  return true;
}

function selectGroup(groups, userAgent) {
  const agent = userAgent.toLowerCase();
  let specific = null;
  let wildcard = null;
  for (const group of groups) {
    for (const candidate of group.agents) {
      if (candidate === '*') {
        wildcard = wildcard ? { ...wildcard, rules: [...wildcard.rules, ...group.rules] } : group;
      } else if (agent.includes(candidate)) {
        specific = specific ? { ...specific, rules: [...specific.rules, ...group.rules] } : group;
      }
    }
  }
  return specific ?? wildcard;
}

export function isAllowed(robotsText, url, userAgent) {
  const groups = parseRobots(robotsText);
  if (groups.length === 0) return true;
  const group = selectGroup(groups, userAgent);
  if (!group) return true;

  const target = new URL(url);
  const path = `${target.pathname}${target.search}`;

  let decision = true;
  let bestLength = -1;
  for (const rule of group.rules) {
    if (!matchesPath(rule.path, path)) continue;
    // Longest matching rule wins; Allow beats Disallow at equal length.
    if (rule.path.length > bestLength || (rule.path.length === bestLength && rule.allow)) {
      decision = rule.allow;
      bestLength = rule.path.length;
    }
  }
  return decision;
}

export function createRobotsChecker({ userAgent, fetchImpl = fetch, timeoutMs = 8000, enabled = true }) {
  const cache = new Map();

  async function textFor(origin) {
    if (cache.has(origin)) return cache.get(origin);
    let text = '';
    try {
      const response = await fetchImpl(`${origin}/robots.txt`, {
        headers: { 'user-agent': userAgent, accept: 'text/plain,*/*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      // A missing or server-erroring robots.txt means "no restrictions".
      text = response.ok ? await response.text() : '';
    } catch {
      text = '';
    }
    cache.set(origin, text);
    return text;
  }

  return {
    async allows(url) {
      if (!enabled) return true;
      const origin = new URL(url).origin;
      return isAllowed(await textFor(origin), url, userAgent);
    },
  };
}
