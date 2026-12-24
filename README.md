# Linwerk

The Linwerk website, built with Next.js (App Router), React 19 and TypeScript. It is a port of the static design
prototype and matches it pixel for pixel.

```bash
npm install
npm run dev
```

Other scripts: `npm run build`, `npm run start`, `npm run format`, and the three checks:

```bash
npm run typecheck
npm run lint
TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/linwerk_test npm test
```

The tests need a Postgres database of their own: they wipe its schema `growth`. They call no outside service. All three
run on GitHub on every push and pull request (`.github/workflows/checks.yml`). The build does not wait for them, so a
push to the production branch goes live even when they fail, unless the repository requires the job `checks`.

## Routes

| Route                     | Notes                                                                        |
| ------------------------- | ---------------------------------------------------------------------------- |
| `/`                       | Home, with the two newest articles; refreshed hourly                         |
| `/services`               | Services, integrations sphere, FAQ schema                                    |
| `/industries`             | Industries, FAQ schema                                                       |
| `/technologies`           | What the engineers work with                                                 |
| `/pricing`                | Pricing models, FAQ                                                          |
| `/security-compliance`    | Security and compliance                                                      |
| `/about`                  | About us, dot globe                                                          |
| `/careers`                | Open roles board (filters and search), FAQ schema                            |
| `/careers/[slug]`         | A role, statically generated from `src/data/jobs.ts`                         |
| `/blog`                   | Every article, built-in and published from the database; refreshed hourly    |
| `/blog/[slug]`            | An article: from `src/data/articles.ts`, or from the database with sources   |
| `/request`                | Request engineers form; posts to `/api/request`                              |
| `/contact`                | Contact form; posts to `/api/contact`                                        |
| `/privacy`, `/cookies`    | Privacy policy, cookie policy                                                |
| `/terms`, `/terms-of-use` | Terms and conditions, terms of use                                           |
| `/privacy/prospects`      | The notice for business contacts, linked from outreach email                 |
| `/unsubscribe`            | Confirmation page behind the unsubscribe link in outreach email              |
| `/api/growth/unsubscribe` | POST unsubscribes (one-click and the page's button); GET only shows the page |
| `/api/growth/tick`        | One turn of the growth system; Vercel calls it with `CRON_SECRET`            |
| `/sitemap.xml`            | Public pages, roles and articles, written on each request                    |
| `/robots.txt`             | Keeps crawlers out of `/admin`, `/api` and `/unsubscribe`                    |
| `/admin`                  | Admin panel, behind a password: the overview                                 |
| `/admin/messages`         | Messages from all website forms                                              |
| `/admin/pipeline`         | Companies and contacts                                                       |
| `/admin/outreach`         | Outreach emails and their approval                                           |
| `/admin/inbox`            | Replies                                                                      |
| `/admin/content`          | Articles and LinkedIn posts                                                  |
| `/admin/agents`           | The agents; each run's trace is at `/admin/runs/[id]`                        |
| `/admin/reports`          | Daily reports                                                                |
| `/admin/learning`         | Lessons and playbooks                                                        |
| `/admin/settings`         | Settings of the growth system                                                |
| `/admin/guide`            | How to use the panel: shows `docs/growth/admin-guide.md`                     |

Most pages are prerendered when the site is built. These are not, or not only:

- `/`, `/blog` and the built-in articles are prerendered and then regenerated hourly; publishing an article also
  refreshes `/` and `/blog`. While the database fails, `/blog` and the articles stay as they were.
- An article from the database is rendered on its first request and cached the same way, so publishing needs no
  redeploy. An unknown article slug gets a 404.
- `/unsubscribe`, `/sitemap.xml`, the admin panel and everything under `/api` run on each request.

## Growth system

Six agents find companies, draft outreach emails, sort the replies, write articles and LinkedIn posts, learn from the
results and send a morning report. A schedule in `vercel.json` calls `/api/growth/tick` every five minutes, and people
approve the work in `/admin`; with the shipped settings no email is sent and nothing is published without a person. It
needs at least `DATABASE_URL`, `ANTHROPIC_API_KEY`, `CRON_SECRET`, `GROWTH_SECRET`, `OUTREACH_MAILBOXES` and
`ADMIN_PASSWORD`. The strategy and the rules are in [docs/growth/README.md](docs/growth/README.md); setup, going live
and faults are in [docs/growth/runbook.md](docs/growth/runbook.md).

## Layout of the code

```
src/app                 routes, root layout, fonts, globals.css
src/components/sections one server component per page section (the markup)
src/components/fx       client components that attach motion to that markup; they render nothing
src/components/layout   header (client), footer, PageScope
src/components/careers  roles board, role page sections, apply dialog
src/components/forms    request form, shared field-validation hook
src/lib                 framework-free motion code (reveal, appear, scenes, accordion, trail)
src/data                jobs, articles, FAQs, team, globe points, image previews
src/fonts               self-hosted woff2 files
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

The project deploys to Vercel with the default Next.js settings. The three forms (contact, request engineers, and
the apply dialog on each role page, which posts to `/api/apply`) and the admin panel run on the server and need these
environment variables. All three forms save into the same table and the same inbox; a job application keeps its CV
(PDF or Word, up to 4 MB) in the table and attaches it to the email.

| Variable         | For                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------ |
| `DATABASE_URL`   | Postgres connection string (Neon); the `contact_messages` table is made on first use |
| `RESEND_API_KEY` | Resend key for the notification email; without it messages are saved but not emailed |
| `ADMIN_PASSWORD` | The password of `/admin`, at least 10 characters; without it nobody can sign in      |
| `CONTACT_TO`     | Optional: comma-separated recipients instead of the two in `src/lib/server/mail.ts`  |
| `CONTACT_FROM`   | Optional: sender instead of `Linwerk website <website@linwerk.com>`                  |

The sender's domain must be verified in Resend. A message whose email did not go out is marked in the panel.
