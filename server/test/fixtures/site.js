/**
 * A small fixture site used by the tests and by `npm run fixture-site`.
 * The copy deliberately contains pain points, outcomes, features, industries,
 * roles, differentiators, and a quantified proof point so the analysis pipeline
 * has something realistic to classify.
 */

const shell = (title, description, body) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta property="og:description" content="${description}">
</head>
<body>
  <nav><a href="/">Home</a><a href="/pricing">Pricing</a><a href="/features">Features</a>
    <a href="/about">About</a><a href="/solutions">Solutions</a><a href="/blog">Blog</a>
    <a href="/login">Login</a></nav>
  ${body}
  <footer><p>&copy; 2026 Northwind Analytics. All rights reserved. Cookie policy.</p></footer>
</body>
</html>`;

export const PAGES = {
  '/': shell(
    'Northwind Analytics — Conversion analytics for ecommerce marketing teams',
    'Northwind Analytics helps ecommerce marketing teams stop losing revenue to slow checkout and manual reporting, with real-time conversion analytics.',
    `<main>
      <h1>Stop losing revenue to slow checkout and manual reporting</h1>
      <p>Northwind Analytics gives ecommerce marketing teams real-time conversion analytics,
         so every landing page decision increases qualified pipeline instead of guesswork.</p>
      <h2>Trusted by 4,200+ ecommerce brands</h2>
      <p>98% customer satisfaction across retail, fashion, and marketplace teams.</p>
      <h2>Built for growth marketers, not analysts</h2>
      <ul>
        <li>Automated attribution reporting replaces manual spreadsheet exports</li>
        <li>Real-time dashboard alerts when conversion rate drops</li>
        <li>Keyword and landing page scoring for every campaign</li>
      </ul>
      <h3>Why teams switch</h3>
      <p>Legacy analytics tools are slow, expensive, and confusing. Northwind is purpose-built,
         developer-first, and SOC 2 compliant, with unlimited workspaces.</p>
      <button>Book a demo</button>
      <p>Increase conversion rate, reduce wasted ad spend, and grow revenue faster.</p>
    </main>`,
  ),
  '/pricing': shell(
    'Pricing — Northwind Analytics',
    'Transparent pricing for ecommerce marketing teams and agencies.',
    `<main>
      <h1>Transparent pricing that scales with revenue</h1>
      <p>No hidden fees, no annual lock-in. Agencies get unlimited client workspaces.</p>
      <ul>
        <li>Solo: automated reporting, conversion analytics, keyword scoring</li>
        <li>Pro: real-time alerts, attribution reporting, priority support</li>
        <li>Agency: white label exports, unlimited workspaces, dedicated onboarding</li>
      </ul>
      <h2>Save 30% of reporting time in the first month</h2>
      <p>Marketing managers and demand gen leads cut manual reporting from hours to minutes.</p>
      <button>Start your free trial today</button>
    </main>`,
  ),
  '/features': shell(
    'Features — Northwind Analytics',
    'Real-time conversion analytics, automated attribution reporting, and landing page scoring.',
    `<main>
      <h1>Real-time conversion analytics for every landing page</h1>
      <h2>Automated attribution reporting</h2>
      <p>Connect your ad platform, ecommerce store, and CRM. Northwind syncs data automatically
         and eliminates manual spreadsheet work.</p>
      <h2>Landing page keyword scoring</h2>
      <p>Every page is scored against the keywords your best customers actually use.</p>
      <h2>Alerts and workflow automation</h2>
      <p>Real-time alerts, webhook integrations, and API access for developers.</p>
      <button>See it in action</button>
    </main>`,
  ),
  '/about': shell(
    'About — Northwind Analytics',
    'Northwind Analytics was founded by ecommerce operators and growth marketers.',
    `<main>
      <h1>Founded by ecommerce operators and growth marketers</h1>
      <p>We were the marketing managers drowning in manual reporting, so we built the
         conversion analytics platform we wanted: fast, transparent, and privacy first.</p>
      <h2>Rated 4.8 stars on G2</h2>
      <p>Used by retail, fashion, fintech, and marketplace teams in 34 countries.</p>
    </main>`,
  ),
  '/solutions': shell(
    'Solutions — Northwind Analytics',
    'Solutions for ecommerce, retail, and agency marketing teams.',
    `<main>
      <h1>Solutions for ecommerce, retail, and agency teams</h1>
      <p>Agencies manage every client workspace in one place. Retail teams track checkout
         abandonment. Ecommerce founders see revenue impact per campaign.</p>
      <h2>Reduce checkout abandonment</h2>
      <p>Identify the friction causing high abandonment rate and fix it in days, not quarters.</p>
      <button>Get started</button>
    </main>`,
  ),
  '/blog': shell(
    'Blog — Northwind Analytics',
    'Conversion analytics guides for marketers.',
    `<main><h1>Conversion analytics guides</h1><p>How top ecommerce teams increase conversion rate.</p></main>`,
  ),
};

export const ROBOTS_TXT = `User-agent: *
Disallow: /admin
Disallow: /private
Allow: /
`;

export function fixtureHandler(pathname) {
  if (pathname === '/robots.txt') {
    return { status: 200, contentType: 'text/plain; charset=utf-8', body: ROBOTS_TXT };
  }
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const page = PAGES[normalized];
  if (!page) {
    return { status: 404, contentType: 'text/html; charset=utf-8', body: '<h1>Not found</h1>' };
  }
  return { status: 200, contentType: 'text/html; charset=utf-8', body: page };
}
