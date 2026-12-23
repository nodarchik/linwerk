# Linwerk

The Linwerk website, built with Next.js (App Router), React 19 and TypeScript. It is a port of the static design
prototype and matches it pixel for pixel.

```bash
npm install
npm run dev
```

Other scripts: `npm run build`, `npm run start`, `npm run lint`, `npm run format`, `npm run types`, `npm test`.

## Routes

| Route             | Notes                                                        |
| ----------------- | ------------------------------------------------------------ |
| `/`               | Home                                                         |
| `/services`       | Services, integrations sphere, FAQ schema                    |
| `/industries`     | Industries, FAQ schema                                       |
| `/about`          | About us, dot globe                                          |
| `/careers`        | Open roles board (filters and search), FAQ schema            |
| `/careers/[slug]` | A role, statically generated from `src/data/jobs.ts`         |
| `/blog`           | All articles                                                 |
| `/blog/[slug]`    | An article, statically generated from `src/data/articles.ts` |
| `/request`        | Request engineers form; posts to `/api/request`              |
| `/contact`        | Contact form; posts to `/api/contact`                        |
| `/thanks`         | After a form sent without JavaScript                         |
| `/api/health`     | For an uptime monitor: 503 when the database is unreachable  |
| `/api/cron`       | The daily job: waiting emails, and deletion past the date    |
| `/admin`          | Admin panel: messages from all forms, behind a password      |

`/pricing`, `/technologies` and `/security-compliance` come from `src/data/info-pages.ts`; `/privacy`, `/terms`,
`/terms-of-use` and `/cookies` from `src/data/legal.ts`. Every page except `/admin` is prerendered.

A role appears in Google Jobs once it has `posted` in `src/data/jobs.ts` (and `countries` for a remote role).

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

Pictures are pre-sized WebP and SVG files in `public/`, served as they are with plain `<img>`.

## Deploying

The project deploys to Vercel with the default Next.js settings. The pages are static; the forms and the admin
panel run on the server. A form message is saved in Postgres first, and the emails (to the team, and a receipt to
the sender) follow; a failed email is tried up to six times. A CV stays in the database and is opened in the panel.
The schema is brought up to date on first use (`src/lib/server/migrations.ts`).

| Variable                         | For                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | Postgres connection string (Neon)                                                 |
| `RESEND_API_KEY`                 | Resend key; the sender's domain must be verified there                            |
| `ADMIN_PASSWORD`                 | The password of `/admin`; changing it signs everyone out                          |
| `ADMIN_TOTP_SECRET`              | Optional: base32 secret; the panel then also asks for an authenticator code       |
| `CRON_SECRET`                    | Any long random string; turns the daily job on                                    |
| `ALERT_WEBHOOK_URL`              | Optional: Slack-style webhook for failures; without it they are only logged       |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional, with the next one: Cloudflare Turnstile on the forms; needs a build     |
| `TURNSTILE_SECRET_KEY`           | Optional: set both or neither, or every form message is refused                   |
| `RETENTION_DELETE`               | `1` lets the daily job delete messages past their date; until then it counts      |
| `APPLICATION_RETENTION_DAYS`     | Days to keep an application whose sender did not agree to 12 months               |
| `CONTACT_TO`                     | Optional: comma-separated recipients instead of those in `src/lib/server/mail.ts` |
| `CONTACT_FROM`                   | Optional: sender instead of `Linwerk website <website@linwerk.com>`               |
| `TRUST_PROXY`                    | `1` only behind another proxy that sets `x-forwarded-for`; not needed on Vercel   |

What to do when something breaks: `docs/runbook.md`.

## Tests

`npm test` runs the production build in a browser against a local Postgres, with stand-ins for Resend and Turnstile.
Point `TEST_DATABASE_URL` at an empty database (default `postgres://postgres:postgres@127.0.0.1:5432/linwerk_test`),
never at a real one. CI does the same for every pull request.
