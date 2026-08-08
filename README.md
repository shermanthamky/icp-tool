# Convert

Turn a customer's website and social presence into landing-page keywords and copy angles.

Convert crawls a company's public pages (and optionally its LinkedIn and X profiles),
ranks the language it finds, groups it into six keyword themes, extracts the messaging
insights behind it, and generates landing-page and Google Ads copy for a chosen campaign
goal. Built to the Convert PRD V2 and Developer Handoff Package V3.

- **Frontend:** single-file SPA (`web/index.html`) — Tailwind CDN, Chart.js, vanilla JS, no build step.
- **Backend:** Node 20+/Express API with a real scraping and keyword-extraction engine.
- **Storage:** SQLite by default (zero setup), PostgreSQL when `DATABASE_URL` is set.

---

## Quick start

```bash
npm install
npm start                       # http://localhost:4000
```

The server serves both the API (`/v1`) and the frontend, so opening
<http://localhost:4000> is all that is needed. A SQLite database is created at
`data/convert.sqlite` on first boot.

Try it end to end without touching a real website:

```bash
npm run fixture-site            # serves a sample customer site on :4310
# then analyse http://127.0.0.1:4310 from the app
```

### Running against PostgreSQL

```bash
createdb convert
DATABASE_URL=postgres://user:pass@localhost:5432/convert npm run migrate
DATABASE_URL=postgres://user:pass@localhost:5432/convert npm start
```

The schema lives in `server/src/db/schema.postgres.sql`. Optional Supabase-style
row-level security policies are in `server/src/db/schema.postgres.rls.sql`; the API
enforces ownership in every query regardless.

### Tests

```bash
npm test                        # 64 tests against SQLite
npm run test:postgres           # the same tests against PostgreSQL
```

Tests never reach the public internet: a fixture site is served locally and social
providers are stubbed so both the success and the graceful-degradation paths are covered.

---

## Configuration

Every value has a working default; only `JWT_SECRET` is mandatory in production.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | HTTP port |
| `JWT_SECRET` | dev-only fallback | Token signing key. **Required in production.** |
| `JWT_TTL` | `7d` | Token lifetime (no refresh token in V1) |
| `BCRYPT_ROUNDS` | `12` | Password hashing cost |
| `DATABASE_URL` | — | Enables the PostgreSQL driver |
| `SQLITE_PATH` | `data/convert.sqlite` | SQLite file (`:memory:` supported) |
| `WEB_DIR` | `web/` | Static frontend directory |
| `CORS_ORIGINS` | `*` | Comma-separated allowed origins. Set this in production. |
| `GUEST_ANALYSES_PER_HOUR` | `5` | Guest rate limit, per IP |
| `USER_ANALYSES_PER_HOUR` | `20` | Analysis rate limit, per user |
| `AUTH_ATTEMPTS_PER_HOUR` | `60` | Login/signup rate limit, per IP |
| `SHARED_REPORTS_PER_HOUR` | `120` | Public shared-report reads per IP |
| `MAX_CONCURRENT_ANALYSES` | `10` | Server-wide analysis concurrency |
| `MAX_ADDITIONAL_PAGES` | `5` | Linked pages crawled beyond the homepage |
| `MAX_REDIRECTS` | `5` | Redirect hops per request |
| `SCRAPE_TIMEOUT_MS` | `15000` | Per-request timeout |
| `MAX_RESPONSE_BYTES` | `2500000` | Response size cap |
| `RESPECT_ROBOTS_TXT` | `true` | Honour robots.txt disallow rules |
| `ALLOW_PRIVATE_TARGETS` | `true` outside production | Permit crawling loopback/private addresses (local fixtures only) |
| `SCRAPE_USER_AGENT` | `ConvertBot/1.0 …` | Crawler identity |
| `MIN_STEP_DURATION_MS` | `350` | Floor per progress step, so the processing page stays readable |
| `LINKEDIN_API_URL`, `LINKEDIN_API_KEY` | — | LinkedIn provider (Proxycurl-style: `GET ?url=…`, bearer auth) |
| `TWITTER_BEARER_TOKEN` | — | X API v2 token for profile and post text |
| `ENFORCE_PLAN_LIMITS` | `false` | Enforce per-plan project ceilings |
| `PLAN_LIMIT_FREE` / `SOLO` / `PRO` / `AGENCY` | `1` / `10` / `0` / `0` | Project ceilings (`0` = unlimited) |

---

## API

Base path `/v1` (also mounted at `/api/v1`). Authenticated endpoints take
`Authorization: Bearer <jwt>`. Errors are `{ "error": { code, message, details? } }`,
where `details` is a list of `{ field, message }` for form-level display.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/auth/signup` | Create an account, returns `{ user, token }` |
| `POST` | `/auth/login` | Authenticate, returns `{ user, token }` |
| `POST` | `/auth/logout` | Revoke the current token |
| `GET` | `/auth/me` | Current user profile |
| `PUT` | `/user/profile` | Update the display name (email is immutable) |
| `DELETE` | `/user/data` | Delete the account and everything it owns |
| `GET` | `/projects` | List projects, newest first; `?status=` filter |
| `POST` | `/projects` | Create a project and start its analysis |
| `DELETE` | `/projects` | Delete every project for the user |
| `GET` | `/projects/:id` | Full project with themes, insights, and sources |
| `PUT` | `/projects/:id` | Update metadata without re-analysing |
| `DELETE` | `/projects/:id` | Delete one project |
| `GET` | `/projects/:id/status` | Progress snapshot for polling |
| `GET` | `/projects/:id/progress/stream` | SSE progress (`?access_token=` for `EventSource`) |
| `POST` | `/projects/:id/analyze` | Re-run analysis, optionally overriding the sources |
| `GET` | `/projects/:id/copy?goal=` | Generated or saved copy for a goal; includes `edited` and `stale` |
| `PUT` | `/projects/:id/copy?goal=` | Save an edited copy set for one campaign goal |
| `DELETE` | `/projects/:id/copy?goal=` | Discard saved copy and return to generated recommendations |
| `PATCH` | `/projects/:id/themes` | Save all six edited keyword themes as `{ themes }` |
| `DELETE` | `/projects/:id/themes` | Discard keyword edits and restore the analysed themes |
| `POST` | `/projects/:id/share` | Create or return the project's share link |
| `DELETE` | `/projects/:id/share` | Revoke the project's share link |
| `GET` | `/projects/:id/export/csv` | Keyword CSV download |
| `GET` | `/projects/:id/export/report?goal=` | Copy report download |
| `GET` | `/shared/:token` | Public read-only report; rate limited and unauthenticated |
| `POST` | `/guest/analyze` | Analysis without an account (rate limited per IP) |
| `GET` | `/health`, `/meta` | Service status and design-system metadata |

### Statuses and enums

- `status`: `processing` → `complete` \| `failed` (a failed project keeps `errorMessage`).
- `goal`: `demo`, `leads`, `purchase`, `awareness`.
- Themes: `painPoints`, `outcomes`, `features`, `industries`, `audienceRoles`, `differentiators`.

`PUT /projects/:id/copy` accepts `headlines`, `subheads`, `benefits`, `ctas`, and
`adKeywords` with `angles`, `negatives`, and `{ name, keywords }` clusters. Array
counts and item lengths are bounded by the API. The read-only fields the matching
`GET` returns (`projectId`, `goal`, `goalLabel`, `edited`, `stale`, `editedAt`) may be
sent back untouched, so a client can fetch, edit, and save the same object; any other
unrecognised key is rejected. The public frontend route `/share/<token>` renders the
corresponding shared report without an account.

### Storage

- `analysis_results` keeps the output from the latest completed analysis.
- `project_theme_edits` stores a full-theme override, leaving analysed themes available for reset.
- `project_copy_edits` stores JSON copy overrides by `(project_id, goal)`, including a stale flag.
- `project_shares` stores one unique, 256-bit random share token per project.

All three edit/share tables cascade when their owning project is deleted. SQLite
stores JSON as text; PostgreSQL uses JSONB.

---

## How the analysis engine works

`server/src/services/analysis/` implements the workflow in seven observable steps
(15/30/45/60/75/88/100 %), each streamed to the processing page:

1. **Homepage fetch** — robots.txt is consulted, redirects are followed manually up to the
   hop limit, responses are size-capped, and non-HTML content is rejected. A homepage
   failure fails the project with an actionable message.
2. **Linked pages** — same-origin links are ranked with `/pricing`, `/features`, `/about`,
   `/solutions`, `/product` first; up to five are crawled. Per-page failures are recorded
   and the run continues.
3. **Social sources** — LinkedIn and X are fetched through a configured API provider when
   credentials exist, otherwise best-effort. Failures never fail the analysis: they are
   reported as skipped sources with a reason.
4. **Keyword extraction** — text is split into headings, meta, and body buckets. Candidate
   phrases (1–3 content words, bounded by stop words and punctuation) are counted, then
   scored:

   ```text
   relevance = (heading×3 + meta×2 + body×1 + social×0.8) ÷ corpus_terms × 100
   ```

   normalised so the strongest term scores 100. Three refinements keep the output usable on
   real sites: term frequency is **sublinear per page**, so a directory repeating one alt
   text a thousand times cannot consume the whole scale; a **phrase-length boost** favours
   actionable phrases over bare words; and a **sub-phrase is dropped** when it never occurs
   outside a longer phrase ("manual" inside "manual reporting"). Brand tokens and page
   furniture (avatar, favicon, thumbnail, …) are excluded.
5. **Theme classification** — lexicon and suffix rules assign each keyword to one of the six
   themes. Unmatched keywords are excluded; a theme below the five-keyword floor is
   backfilled so the dashboard never renders empty.
6. **Insights** — top 5 pain points, 4 value propositions, 4 differentiators, and 4
   social-proof phrases. Proof is lifted from quantified claims in the copy; insight
   selection prefers noun phrases so the text drops cleanly into generated copy. Every
   entry keeps its source page.
7. **Copy generation** — headlines, subheads, benefits, CTAs, ad clusters, angles, and
   negatives are produced on demand per goal (`services/copy.js`). A saved per-goal user
   edit replaces that generated response until reset.

Analyses are queued: one at a time per user, bounded server-wide concurrency.

---

## Security

- Passwords are bcrypt-hashed; the hash never leaves the auth service, and login responses
  are identical for unknown emails and wrong passwords.
- Every project query filters by `user_id`, so one account can never read or mutate
  another's data.
- **SSRF protection:** user-supplied URLs are resolved and checked against loopback,
  link-local, and private ranges before every request *and* on every redirect hop
  (`services/analysis/net-guard.js`). Production refuses private targets;
  `ALLOW_PRIVATE_TARGETS` exists so local fixtures can be analysed.
- Rate limits on analysis (per user), guest analysis and public report reads (per IP),
  plus auth attempts.
- Scraped text is escaped before it reaches the DOM.
- CORS is restricted to `CORS_ORIGINS`; robots.txt is honoured; privacy consent is required
  and recorded before any project analysis runs.

---

## Layout

```text
server/src/
  app.js, server.js, config.js
  db/            driver abstraction + SQLite/Postgres schemas
  repositories/  users, projects (ownership enforced in SQL)
  middleware/    auth, validation, CORS, rate limiting, error handling
  routes/        auth, user, projects, guest
  services/
    analysis/    scraper, robots, net-guard, social, keywords, themes, insights,
                 progress, runner
    copy.js      goal-specific copy generation
    export.js    CSV and text report
server/test/     64 tests, fixture customer site
web/index.html   the whole frontend
```

---

## Deliberate decisions and known limits

- **IDs are UUIDs.** The handoff's examples show `usr_`/`proj_` prefixes, but its data model
  specifies UUID columns; IDs are opaque strings to clients either way.
- **Generated copy remains on demand; user edits are stored.** Overrides are scoped by
  project and goal. Re-running analysis keeps those edits but marks them `stale: true`,
  because preserving deliberate wording is safer than silently deleting it. Saving the
  copy again clears the stale flag.
- **Re-running analysis discards keyword overrides.** Themes are coupled directly to the
  crawled corpus, so a new analysis starts from its new output.
- **Share links expose only report data.** Tokens are generated from 32 random bytes and
  resolve project name, URL, goal, themes, insights, sources, and goal copy. Account
  identifiers, owner names, and email addresses are never selected for the public payload.
- **`sources` is an additive field** on the analysis result. The handoff requires source
  attribution for every keyword *and* insight while typing `insights` as string arrays, so
  attribution lives alongside in `sources` and the documented shapes stay unchanged.
- **`plan` on the user** supports the V1 plan ceilings from section 7.4. There is no payment
  flow; limits are off by default so evaluation is not capped at one project.
- **Logout uses an in-process token blocklist.** Correct for a single instance; a
  multi-instance deployment should move it to Redis or use short-lived tokens.
- **Progress state is in memory.** A restart mid-analysis leaves a project in `processing`;
  the status endpoint falls back to the persisted row and re-running recovers it. A durable
  job queue is the next step.
- **LinkedIn and X require credentials** to return real content. Without them the analysis
  proceeds on website data and reports the skipped source, as specified.
- **No email verification or password reset** in V1, matching the handoff's open questions.
