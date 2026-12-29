# Linwerk

The Linwerk website, built with Next.js (App Router), React 19 and TypeScript. It is a port of the static design
prototype and matches it pixel for pixel.

It needs Node 22 or later.

```bash
npm install
npm run dev
```

Other scripts: `npm run build`, `npm run start`, `npm run lint`, `npm run format`, `npm run types`, `npm test`,
`npm run test:growth`.

`overrides` in `package.json` holds `domutils` at 4.1.2, because mailparser still pulls in a version with known
denial-of-service faults; remove it when `npm audit` is clean without it.

## Routes

| Route                     | Notes                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `/`                       | Home, with the two newest articles; refreshed hourly                                             |
| `/services`               | Services, integrations sphere, FAQ schema                                                        |
| `/industries`             | Industries, FAQ schema                                                                           |
| `/about`                  | About us, dot globe                                                                              |
| `/careers`                | Open roles board (filters and search), FAQ schema                                                |
| `/careers/[slug]`         | A role, statically generated from `src/data/jobs.ts`; its application form posts to `/api/apply` |
| `/blog`                   | Every article, built-in and published from the database; refreshed hourly                        |
| `/blog/[slug]`            | An article: from `src/data/articles.ts`, or from the database with sources                       |
| `/request`                | Request engineers form; posts to `/api/request`                                                  |
| `/contact`                | Contact form; posts to `/api/contact`                                                            |
| `/thanks`                 | After a form sent without JavaScript                                                             |
| `/privacy/prospects`      | The notice for business contacts, linked from outreach email                                     |
| `/unsubscribe`            | Confirmation page behind the unsubscribe link in outreach email                                  |
| `/sitemap.xml`            | Public pages, roles and articles, written on each request                                        |
| `/robots.txt`             | Keeps crawlers out of `/admin`, `/api/` and `/unsubscribe`                                       |
| `/api/health`             | For an uptime monitor: 503 when the database is unreachable                                      |
| `/api/cron`               | The daily job: waiting emails, and deletion past the date                                        |
| `/api/growth/tick`        | One turn of the growth system; Vercel calls it with `CRON_SECRET`                                |
| `/api/growth/unsubscribe` | POST unsubscribes (one-click and the page's button); GET only shows the page                     |
| `/admin`                  | Admin panel, behind a password and an optional code: the overview                                |
| `/admin/messages`         | Messages from all website forms                                                                  |
| `/admin/activity`         | Activity log: what was done in the panel, in which sign-in                                       |
| `/admin/pipeline`         | Companies and contacts                                                                           |
| `/admin/outreach`         | Researched drafts to potential clients, and their approval                                       |
| `/admin/inbox`            | Replies, and LinkedIn notes to send by hand                                                      |
| `/admin/content`          | Articles and LinkedIn posts                                                                      |
| `/admin/agents`           | The agents; each run's trace is at `/admin/runs/[id]`                                            |
| `/admin/reports`          | Daily reports                                                                                    |
| `/admin/learning`         | Lessons and playbooks                                                                            |
| `/admin/settings`         | Settings of the growth system                                                                    |
| `/admin/guide`            | How to use the panel: shows `docs/growth/admin-guide.md`                                         |

`/technologies` and `/security-compliance` come from `src/data/info-pages.ts`; `/privacy`, `/terms`,
`/terms-of-use` and `/cookies` from `src/data/legal.ts`.

Most pages are prerendered when the site is built. These are not, or not only:

- `/`, `/blog` and the built-in articles are prerendered and then regenerated hourly; publishing an article also
  refreshes `/` and `/blog`. While the database fails, `/blog` and the articles stay as they were.
- An article from the database is rendered on its first request and cached the same way, so publishing needs no
  redeploy. An unknown article slug gets a 404.
- `/unsubscribe`, `/sitemap.xml`, the admin panel and everything under `/api` run on each request.

A role appears in Google Jobs once it has `posted` in `src/data/jobs.ts` (and `countries` for a remote role).

## Growth system

Six agents find companies, research each one and prepare a few personal messages a day, sort the replies, write articles
and LinkedIn posts, learn from the results and send a morning report. A schedule in `vercel.json` calls
`/api/growth/tick` every five minutes, and people approve the work in `/admin`. No message to a potential client is sent
before a person has read and approved it, and no setting changes that. A first email or a follow-up is shown together
with the research it rests on. With the shipped settings nothing is published without a person either. The system ships
stopped: the kill switch is on until somebody releases it in Settings. To work, it needs at least `DATABASE_URL`,
`ANTHROPIC_API_KEY`, `CRON_SECRET`, `GROWTH_SECRET`, `OUTREACH_MAILBOXES` and `ADMIN_PASSWORD`. The strategy and the
rules are in [docs/growth/README.md](docs/growth/README.md); setup, going live
and faults are in [docs/growth/runbook.md](docs/growth/runbook.md).

## Layout of the code

```
src/app/(site)          the public pages, with their own root layout and globals.css
src/app/(admin)         the admin panel, with its own root layout and stylesheet (Tailwind)
src/app                 what belongs to neither: API routes, robots, sitemap, the global 404, fonts
src/components/sections one server component per page section (the markup)
src/components/fx       client components that attach motion to that markup; they render nothing
src/components/layout   header (client), footer, PageScope
src/components/careers  roles board, role page sections, apply dialog
src/components/forms    request form, shared field-validation hook
src/components/admin    the panel's own components; src/components/ui holds the shadcn/ui ones as shipped, but for the
                        changes marked in sidebar.tsx
src/lib/server          server code: database, forms, mail, sign-in; src/lib/server/growth is the growth system
src/lib                 framework-free motion code (reveal, appear, scenes, accordion, trail)
src/data                jobs, articles, FAQs, team, globe points, image previews
src/fonts               self-hosted woff2 files
tests                   browser tests; tests/growth holds the growth system's
```

### Server markup, client effects

Sections are server components and ship no JavaScript. Motion (text reveal, scroll appear, the hero slider, the
interface scenes, the globes) is attached after hydration by small client components in `src/components/fx`.
Each one runs a single effect over the server-rendered DOM and cleans up after itself (timers, observers and
listeners via `AbortController`), so client-side navigation and React Strict Mode are safe. A page lists its
effects after `<main>`, with `<PageFx>` last.

Anything driven by data or user input is ordinary React state: the header menu, the roles board, the apply dialog
and the request form. Heavy or late code is loaded on demand: Lenis (smooth scroll) and the globe's land points.

### Stylesheet

`src/app/globals.css` is one stylesheet for the whole site. Rules shared by every page are written plainly. Rules
that belong to some pages only are scoped as `:where(html:has(.sN)) selector`; each page renders
`<PageScope page="…">`, a hidden marker carrying that page's `sN` classes (`src/styles/page-scope.ts`). `:where()`
adds no specificity, so the cascade on each page is exactly the cascade of the original page. When adding a page,
give it a `PageScope` of the page whose base styles it should share.

### Fonts

`src/app/fonts.ts` self-hosts Geist (300–400, variable), JetBrains Mono 400 and a seven-letter subset of Plus
Jakarta Sans 700 for the wordmark through `next/font/local`, with the same files and unicode ranges the design
uses. Only each face's own family name is passed to CSS (`--f-geist`, `--f-jbmono`, `--f-jakarta`); the fallback
chain lives in `globals.css`.

### Images

Pictures are pre-sized WebP and SVG files in `public/`, served as they are with plain `<img>`. The
article covers are there as JPEG too, for the preview of a shared link; a new cover needs both (`site-metadata.ts`).

## Deploying

The project deploys to Vercel with the default Next.js settings. The pages are static; the forms and the admin
panel run on the server. A form message is saved in Postgres first, and the emails (to the team, and a receipt to
the sender) follow; a failed email is tried up to six times. A CV stays in the database and is opened in the panel.
The schema is brought up to date on first use, never during a build: first the website's tables
(`src/lib/server/migrations.ts`), then the growth system's (`src/lib/server/growth/schema.ts`).

| Variable                         | For                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | Postgres connection string (Neon)                                                 |
| `RESEND_API_KEY`                 | Resend key, also for the morning report and warnings; verify the sender's domain  |
| `ADMIN_PASSWORD`                 | The password of `/admin`; changing it signs everyone out                          |
| `ADMIN_TOTP_SECRET`              | Optional: base32 secret; the panel then also asks for an authenticator code       |
| `CRON_SECRET`                    | At least 16 random characters; turns on the daily job and the growth schedule     |
| `ALERT_WEBHOOK_URL`              | Optional: Slack-style webhook for failures; without it they are only logged       |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional, with the next one: Cloudflare Turnstile on the forms; needs a build     |
| `TURNSTILE_SECRET_KEY`           | Optional: set both or neither, or every form message is refused                   |
| `RETENTION_DELETE`               | `1` lets the daily job delete messages past their date; until then it counts      |
| `APPLICATION_RETENTION_DAYS`     | Days to keep an application whose sender did not agree to 12 months               |
| `CONTACT_TO`                     | Optional: comma-separated recipients instead of those in `src/lib/server/mail.ts` |
| `CONTACT_FROM`                   | Optional: sender instead of `Linwerk website <website@linwerk.com>`               |
| `TRUST_PROXY`                    | `1` only behind another proxy that sets `x-forwarded-for`; not needed on Vercel   |

The growth system's own variables are in [docs/growth/runbook.md](docs/growth/runbook.md), section 2.

What to do when something breaks: `docs/runbook.md`.

## Tests

Both kinds of tests need Node 22 or later, like the site.

`npm test` runs the production build in a browser against a local Postgres, with stand-ins for Resend and Turnstile.
Point `TEST_DATABASE_URL` at an empty database (default `postgres://postgres:postgres@127.0.0.1:5432/linwerk_test`),
never at a real one. CI does the same for every pull request.

`npm run test:growth` runs the growth system's tests. They need a database of their own in `TEST_DATABASE_URL`, whose
name has `test` as a word of its own, as in `linwerk_growth_test`, and they empty it completely.

Vercel does not wait for CI: it deploys what is merged into `main` even when a check fails. So require `check` and
`test` in the branch settings.
