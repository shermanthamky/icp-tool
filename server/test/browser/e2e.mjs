/**
 * Browser end-to-end check for the SPA.
 *
 * Kept out of `npm test` because it needs a Chrome binary and a running server:
 *
 *   npm start                  # in one shell (GUEST_ANALYSES_PER_HOUR=200 helps)
 *   npm run fixture-site       # in another
 *   npm run test:browser       # here (set HEADFUL=1 to watch it)
 *
 * Every assertion is a user-visible outcome: rendered charts, advancing progress,
 * goal-specific copy, working downloads, inline validation, and mobile layout.
 */
import { accessSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let puppeteer;
try {
  puppeteer = require('puppeteer-core');
} catch {
  console.error('puppeteer-core is not installed. Run: npm install');
  process.exit(1);
}

const APP = process.env.APP_URL ?? 'http://localhost:4000';
const SITE = process.env.FIXTURE_URL ?? 'http://127.0.0.1:4310';
const HEADFUL = process.env.HEADFUL === '1';
const PACE = Number(process.env.PACE_MS ?? (HEADFUL ? 1200 : 0));
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/local/bin/google-chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((path) => {
    try {
      accessSync(path);
      return true;
    } catch {
      return false;
    }
  });

if (!CHROME) {
  console.error('No Chrome binary found. Set CHROME_PATH.');
  process.exit(1);
}

const EMAIL = `browser-check-${Date.now()}@example.com`;
const logs = [];
let failures = 0;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: HEADFUL ? false : 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1440,900', '--window-position=0,0'],
  defaultViewport: null,
});
const page = (await browser.pages())[0] ?? (await browser.newPage());
await page.setViewport({ width: 1440, height: 900 });
page.on('console', (message) => logs.push(`[${message.type()}] ${message.text()}`));
page.on('pageerror', (error) => logs.push(`[pageerror] ${error.message}`));
page.on('requestfailed', (request) =>
  logs.push(`[requestfailed] ${request.url()} ${request.failure()?.errorText}`),
);

const pause = (ms = PACE) => new Promise((resolve) => setTimeout(resolve, ms));

async function step(name, fn) {
  const startedAt = Date.now();
  try {
    await fn();
    console.log(`PASS  ${name} (${Date.now() - startedAt}ms)`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
  await pause();
}

const text = (selector) => page.$eval(selector, (el) => el.textContent.trim());
const count = (selector) => page.$$eval(selector, (nodes) => nodes.length);

/** offsetParent is null for position:fixed elements, so use computed style. */
const visible = (selector) =>
  page
    .$eval(selector, (el) => {
      if (el.hidden) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    })
    .catch(() => false);

async function type(selector, value) {
  await page.waitForSelector(selector, { visible: true });
  await page.click(selector);
  await page.$eval(selector, (el) => {
    el.value = '';
  });
  await page.type(selector, value, { delay: HEADFUL ? 45 : 10 });
  const actual = await page.$eval(selector, (el) => el.value);
  if (actual !== value) throw new Error(`typing into ${selector} produced "${actual}"`);
}

/** Counts painted pixels, so an empty canvas cannot pass as a rendered chart. */
const chartIsPainted = (id) =>
  page.evaluate((canvasId) => {
    const canvas = document.getElementById(canvasId);
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let painted = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index] > 0) painted += 1;
    return painted;
  }, id);

async function scrollThrough(selector) {
  if (!HEADFUL) return;
  for (const stop of await page.$$(selector)) {
    await stop.scrollIntoView();
    await pause(700);
  }
}

await step('landing page renders', async () => {
  await page.goto(APP, { waitUntil: 'networkidle2' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle2' });
  const heading = await text('h1');
  if (!/landing-page keywords/i.test(heading)) throw new Error(`unexpected h1: ${heading}`);
  if ((await count('[data-goal-group="guest"] .goal-option')) !== 4) {
    throw new Error('expected four campaign goal options');
  }
  await scrollThrough('#view-landing section');
  await page.evaluate(() => window.scrollTo({ top: 0 }));
});

await step('guest analysis returns a keyword dashboard', async () => {
  await type('#guest-url', SITE);
  await page.click('#guest-submit');
  await page.waitForSelector('#guest-results:not([hidden])', { timeout: 120000 });
  if ((await count('#guest-summary .card')) !== 4) throw new Error('expected four summary cards');
  if ((await count('#guest-themes .card')) !== 6) throw new Error('expected six theme panels');
  if ((await count('#guest-insights .card')) !== 4) throw new Error('expected four insight panels');
  if ((await count('#guest-themes .tag')) < 30) throw new Error('keyword tags are missing');
  for (const id of ['guest-radar', 'guest-bar']) {
    const painted = await chartIsPainted(id);
    if (painted < 500) throw new Error(`${id} rendered no data (${painted} painted pixels)`);
  }
  if (!(await visible('.locked-overlay'))) throw new Error('copy recommendations are not gated');
  await scrollThrough('#guest-results .card');
});

await step('signup migrates the guest analysis into a saved project', async () => {
  await page.click('[data-action="open-auth"][data-mode="signup"]');
  await page.waitForSelector('#auth-modal:not([hidden])');
  if (!(await visible('#auth-guest-note'))) throw new Error('guest migration note is missing');
  await type('#auth-name', 'Jane Smith');
  await type('#auth-email', EMAIL);
  await type('#auth-password', 'secret123');
  await page.click('#auth-submit');
  await page.waitForSelector('#view-app:not([hidden])', { timeout: 20000 });
  await page.waitForSelector('.app-page[data-page="keywords"]:not([hidden])', { timeout: 120000 });
  console.log(`      migrated project: ${await text('#keywords-title')}`);
});

await step('logout and login round-trip', async () => {
  await page.click('#sidebar [data-action="logout"]');
  await page.waitForSelector('#view-landing:not([hidden])');
  await page.click('[data-action="open-auth"][data-mode="login"]');
  await page.waitForSelector('#auth-modal:not([hidden])');
  await type('#auth-email', EMAIL);
  await type('#auth-password', 'secret123');
  await page.click('#auth-submit');
  await page.waitForSelector('.app-page[data-page="dashboard"]:not([hidden])', { timeout: 20000 });
  if ((await count('[data-project-card]')) < 1) throw new Error('projects did not survive login');
});

await step('a new analysis reports live progress and lands on the dashboard', async () => {
  await page.click('#sidebar [data-action="show-page"][data-page="new-analysis"]');
  await page.waitForSelector('.app-page[data-page="new-analysis"]:not([hidden])');
  await type('#project-name', 'Acme Demo');
  await type('#project-url', SITE);
  // The radio input is visually hidden, so drive it directly.
  await page.evaluate(() =>
    document.querySelector('[data-goal-group="project"] input[value="demo"]').click(),
  );
  await page.click('#project-consent');
  await page.click('#project-submit');

  await page.waitForSelector('.app-page[data-page="processing"]:not([hidden])');
  if ((await count('#processing-steps .step-row')) !== 7) throw new Error('expected seven steps');

  const readings = new Set();
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (await visible('.app-page[data-page="keywords"]')) break;
    readings.add(await text('#processing-percent').catch(() => '—'));
    await pause(120);
  }
  await page.waitForSelector('.app-page[data-page="keywords"]:not([hidden])', { timeout: 30000 });
  if (readings.size < 2) throw new Error(`progress never advanced: ${[...readings]}`);
  console.log(`      progress: ${[...readings].join(' → ')}`);
});

await step('keyword dashboard shows themes, insights, and source attribution', async () => {
  if ((await count('#keywords-themes .card')) !== 6) throw new Error('expected six theme panels');
  if ((await count('#keywords-insights .card')) !== 4) throw new Error('expected four insight panels');
  for (const id of ['keywords-radar', 'keywords-bar']) {
    if ((await chartIsPainted(id)) < 500) throw new Error(`${id} rendered no data`);
  }
  const attribution = await text('#keywords-sources');
  if (!/Website: \/pricing/.test(attribution)) throw new Error('crawled pages are not listed');
  const tooltip = await page.$eval('#keywords-themes .tag', (el) => el.getAttribute('title'));
  if (!/Relevance .*mention.*Website/.test(tooltip)) throw new Error(`unexpected tooltip: ${tooltip}`);
  console.log(`      tag tooltip: ${tooltip}`);
  await scrollThrough('#keywords-content > div');
});

await step('copy recommendations change with the campaign goal', async () => {
  await page.click('#sidebar [data-action="show-page"][data-page="copy"]');
  await page.waitForSelector('.app-page[data-page="copy"]:not([hidden])');
  await page.waitForFunction(() => document.querySelectorAll('#copy-sections .card').length >= 6, {
    timeout: 20000,
  });

  const readCopy = () =>
    page.evaluate(() => {
      const sections = [...document.querySelectorAll('#copy-sections .card')];
      const sectionWith = (needle) => sections.find((node) => node.textContent.includes(needle));
      const items = (needle) =>
        [...(sectionWith(needle)?.querySelectorAll('.copy-block span') ?? [])].map((node) =>
          node.textContent.trim(),
        );
      return {
        headlines: items('Hero headlines'),
        subheads: items('Supporting subheads'),
        benefits: items('Benefit statements'),
        ctas: items('Calls to action'),
        angles: items('Ad message angles'),
        clusterKeywords: sectionWith('keyword clusters')?.querySelectorAll('.tag').length ?? 0,
        negatives: sectionWith('Negative keywords')?.querySelectorAll('.tag').length ?? 0,
      };
    });

  const demo = await readCopy();
  for (const [key, expected] of Object.entries({
    headlines: 5,
    subheads: 3,
    benefits: 4,
    ctas: 4,
    angles: 3,
  })) {
    if (demo[key].length !== expected) {
      throw new Error(`expected ${expected} ${key}, saw ${demo[key].length}`);
    }
  }
  if (demo.negatives < 10) throw new Error(`expected 10+ negatives, saw ${demo.negatives}`);
  if (demo.clusterKeywords < 6) throw new Error('ad keyword clusters are empty');
  console.log(`      demo  → "${demo.headlines[3]}" / "${demo.ctas[0]}"`);

  const tabs = await page.$$('#copy-goal-tabs .goal-tab');
  await tabs[1].click();
  await page.waitForFunction(() => !document.querySelector('#copy-sections .spin'), { timeout: 20000 });
  await pause(400);
  const leads = await readCopy();
  console.log(`      leads → "${leads.headlines[3]}" / "${leads.ctas[0]}"`);
  if (leads.ctas[0] === demo.ctas[0]) throw new Error('CTAs did not change with the goal');
  if (leads.headlines[3] === demo.headlines[3]) throw new Error('headlines did not change with the goal');

  await page.click('#copy-sections [data-action="copy-text"]');
  await page.waitForFunction(() => document.querySelector('#toasts .toast'), { timeout: 5000 });
});

await step('edited copy persists when the copy page is reopened', async () => {
  const editedHeadline = 'A browser-edited headline that persists';
  await page.click('[data-action="edit-copy"]');
  await page.waitForSelector('#copy-editor');
  await page.$eval(
    '#copy-edit-headlines',
    (input, headline) => {
      const lines = input.value.split(/\r?\n/);
      lines[0] = headline;
      input.value = lines.join('\n');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    editedHeadline,
  );
  await page.click('#copy-editor button[type="submit"]');
  await page.waitForFunction(
    (headline) =>
      [...document.querySelectorAll('#copy-sections .copy-block span')].some(
        (node) => node.textContent.trim() === headline,
      ),
    { timeout: 20000 },
    editedHeadline,
  );

  await page.click('#copy-content [data-action="show-page"][data-page="keywords"]');
  await page.waitForSelector('.app-page[data-page="keywords"]:not([hidden])');
  await page.click('#keywords-content [data-action="show-page"][data-page="copy"]');
  await page.waitForSelector('.app-page[data-page="copy"]:not([hidden])');
  await page.waitForFunction(
    (headline) =>
      [...document.querySelectorAll('#copy-sections .copy-block span')].some(
        (node) => node.textContent.trim() === headline,
      ),
    { timeout: 20000 },
    editedHeadline,
  );
  if (!(await text('#copy-status')).includes('Saved edits')) {
    throw new Error('saved edit status is missing');
  }
});

await step('a share link opens a read-only report in a fresh page', async () => {
  await page.click('#copy-content [data-action="show-page"][data-page="keywords"]');
  await page.waitForSelector('.app-page[data-page="keywords"]:not([hidden])');
  await page.click('[data-action="share-report"]');
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-action="share-report"]').dataset.sharePath),
    { timeout: 10000 },
  );
  const sharePath = await page.$eval(
    '[data-action="share-report"]',
    (button) => button.dataset.sharePath,
  );

  const sharedPage = await browser.newPage();
  sharedPage.on('console', (message) => logs.push(`[shared:${message.type()}] ${message.text()}`));
  sharedPage.on('pageerror', (error) => logs.push(`[shared:pageerror] ${error.message}`));
  sharedPage.on('requestfailed', (request) =>
    logs.push(`[shared:requestfailed] ${request.url()} ${request.failure()?.errorText}`),
  );
  await sharedPage.goto(`${APP}${sharePath}`, { waitUntil: 'networkidle2' });
  await sharedPage.waitForSelector('#shared-report:not([hidden])', { timeout: 20000 });
  const banner = await sharedPage.$eval('#view-share', (node) => node.textContent);
  if (!/read-only shared report/i.test(banner)) throw new Error('read-only banner is missing');
  if ((await sharedPage.$$eval('#shared-themes .card', (nodes) => nodes.length)) !== 6) {
    throw new Error('shared keyword dashboard is incomplete');
  }
  if ((await sharedPage.$$eval('#shared-copy .card', (nodes) => nodes.length)) < 6) {
    throw new Error('shared copy recommendations are incomplete');
  }
  await sharedPage.close();
});

await step('exports download with attachment headers', async () => {
  const files = await page.evaluate(async () => {
    const token = localStorage.getItem('convert_token');
    const id = document.querySelector('[data-project-card]')?.dataset.projectCard;
    const output = [];
    for (const path of [
      `/v1/projects/${id}/export/csv`,
      `/v1/projects/${id}/export/report?goal=demo`,
    ]) {
      const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
      output.push({
        status: response.status,
        disposition: response.headers.get('content-disposition'),
        bytes: (await response.text()).length,
      });
    }
    return output;
  });
  for (const file of files) {
    if (file.status !== 200 || !/attachment; filename=/.test(file.disposition ?? '') || file.bytes < 100) {
      throw new Error(`bad export: ${JSON.stringify(file)}`);
    }
  }
  console.log(
    `      ${files.map((file) => `${file.disposition.split('filename=')[1]} ${file.bytes}b`).join(', ')}`,
  );
});

await step('settings updates the profile and the sidebar', async () => {
  await page.click('#sidebar [data-action="show-page"][data-page="settings"]');
  await page.waitForSelector('.app-page[data-page="settings"]:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#settings-name').value.length > 0);
  if (!(await page.$eval('#settings-email', (el) => el.disabled))) {
    throw new Error('email must be read-only');
  }
  await type('#settings-name', 'Jane Doe');
  await page.click('#profile-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector('#sidebar-name').textContent === 'Jane Doe', {
    timeout: 10000,
  });
});

await step('validation reports every problem at once', async () => {
  await page.click('#sidebar [data-action="show-page"][data-page="new-analysis"]');
  await page.waitForSelector('.app-page[data-page="new-analysis"]:not([hidden])');
  await page.$eval('#project-form', (form) => form.reset());
  await type('#project-url', 'not-a-url');
  await type('#project-linkedin', 'https://linkedin.com/in/someone');
  await page.click('#project-submit');
  const errors = await page.$$eval('#project-form .field-error.is-visible', (nodes) =>
    nodes.map((node) => node.textContent.trim()),
  );
  for (const pattern of [/name/i, /valid http/i, /linkedin\.com\/company/i, /permission/i]) {
    if (!errors.some((message) => pattern.test(message))) {
      throw new Error(`no error matching ${pattern}: ${JSON.stringify(errors)}`);
    }
  }
  console.log(`      ${errors.length} inline errors shown together`);
});

await step('mobile layout fits the viewport and the sidebar toggles', async () => {
  await page.click('#sidebar [data-action="show-page"][data-page="keywords"]');
  await page.waitForSelector('.app-page[data-page="keywords"]:not([hidden])');
  await page.setViewport({ width: 420, height: 900 });
  await pause(900);

  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  if (layout.scrollWidth > layout.clientWidth + 2) {
    throw new Error(`horizontal overflow: ${JSON.stringify(layout)}`);
  }

  const sidebarRight = () => page.$eval('#sidebar', (el) => el.getBoundingClientRect().right);
  if ((await sidebarRight()) > 1) throw new Error('sidebar should start off-canvas');
  await page.click('[data-action="toggle-sidebar"]');
  await pause(600);
  if ((await sidebarRight()) < 100 || !(await visible('#sidebar-overlay'))) {
    throw new Error('the hamburger did not open the sidebar');
  }
  // Click beside the 256px sidebar: the overlay's centre sits underneath it.
  await page.mouse.click(360, 450);
  await pause(600);
  if ((await sidebarRight()) > 1 || (await visible('#sidebar-overlay'))) {
    throw new Error('tapping the overlay did not close the sidebar');
  }
  await page.setViewport({ width: 1440, height: 900 });
  await pause(600);
});

const noise = logs.filter((entry) => !/cdn\.tailwindcss\.com/.test(entry));
console.log(`\nconsole messages (excluding the Tailwind CDN notice): ${noise.length}`);
for (const entry of noise.slice(0, 20)) console.log(`  ${entry}`);

await browser.close();
if (failures > 0 || noise.length > 0) process.exit(1);
