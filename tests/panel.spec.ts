import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { links, SECTIONS } from "../src/lib/admin/links";
import { AGENT_LABELS } from "../src/lib/growth/settings";
import { AGENT_IDS } from "../src/lib/growth/types";
import { db, visitor } from "./helpers";

/* Every screen of the panel, on the demo data (demo.setup.ts), at both sizes. */

interface Screen {
  path: string;
  /** The heading of the page. A detail page is named after its row, so any heading but the one for a missing row. */
  heading: string | RegExp;
  status?: number;
}

const FOUND = /^(?!Not found$)./;

/** The page of one row of the demo data. */
const row = (what: string, to: (id: number) => string, query: string) => ({
  title: `one row of ${what}`,
  screen: async (): Promise<Screen> => {
    const { rows } = await db.query<{ id: number }>(query);
    expect(rows, `the demo data holds no ${what}`).toHaveLength(1);
    return { path: to(rows[0].id), heading: FOUND };
  },
});

const fixed = (path: string, heading: string, status?: number) => ({
  title: path,
  screen: async (): Promise<Screen> => ({ path, heading, status }),
});

const menu = SECTIONS.map((s) => fixed(s.href, s.label));

const SCREENS = [
  ...menu,
  fixed(`${links.activity}?view=personal`, "Activity log"),
  fixed("/admin/no-such-page", "Not found", 404),
  ...(["scheduled", "sent", "blocked", "failed", "rejected"] as const).map((v) =>
    fixed(links.outreachView(v), "Outreach"),
  ),
  ...(["replies", "later", "done"] as const).map((v) => fixed(links.inboxView(v), "Inbox")),
  ...(["playbooks", "experiments"] as const).map((v) => fixed(links.learningView(v), "Learning")),
  ...(["agents", "sender", "targeting", "facts", "data", "health"] as const).map((s) =>
    fixed(links.settingsSection(s), "Settings"),
  ),
  ...AGENT_IDS.map((id) => fixed(links.agent(id), AGENT_LABELS[id].name)),
  fixed(`${links.pipeline}/new`, "Add a company"),
  fixed(`${links.pipeline}?view=do-not-contact`, "Pipeline"),
  ...["drafts", "ideas", "approved", "published", "rejected", "archived"].map((v) =>
    fixed(`${links.content}?view=${v}`, "Content"),
  ),
  row("pipeline", links.company, "select id from growth.companies order by id limit 1"),
  row("content", links.contentItem, "select id from growth.content order by id limit 1"),
  row("reports", links.report, "select id from growth.reports order by id limit 1"),
  row("runs", links.run, "select run_id as id from growth.steps order by id limit 1"),
  row(
    "inbox",
    (id) => `${links.inbox}/${id}`,
    "select id from growth.emails where direction = 'in' order by id limit 1",
  ),
];

async function newPage(browser: Browser, options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: visitor() });
  return context.newPage();
}

async function signIn(page: Page) {
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
}

// `page` is the fixture's, so that each project's size and device apply.
for (const { title, screen } of SCREENS)
  test(`${title} is accessible, fits the screen and logs no errors`, async ({ page }) => {
    const { path, heading, status = 200 } = await screen();
    await page.setExtraHTTPHeaders(visitor());
    const problems: string[] = [];
    page.on("console", (m) => {
      // The browser reports a page that answers 404 as a failed resource. For the unknown address that is wanted.
      const wanted = status === 404 && m.location().url.endsWith(path) && m.text().includes("404");
      if (m.type() === "error" && !wanted) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(String(e)));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(links.login);
    await signIn(page);
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const response = await page.goto(path, { waitUntil: "networkidle" });
    expect(response?.status()).toBe(status);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target).slice(0, 3)])).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
  });

test("signed out, every address asks for the password and shows no menu", async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await newPage(browser);
  for (const { screen } of SCREENS) {
    const { path } = await screen();
    await page.goto(path);
    await expect(page.getByLabel("Password"), path).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Sections" }), path).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign out" }), path).toHaveCount(0);
  }
});

test("signing in works without JavaScript and leaves no password in the address", async ({
  browser,
}) => {
  const page = await newPage(browser, { javaScriptEnabled: false });
  const addresses: string[] = [];
  page.on("request", (r) => addresses.push(r.url()));
  await page.goto(links.login);
  await signIn(page);
  await expect(page).toHaveURL(/\/admin$/);
  expect((await page.context().cookies()).length).toBeGreaterThan(0);
  // The sign-in page leads on only with a valid session.
  await page.goto(links.login);
  await expect(page).toHaveURL(/\/admin$/);
  expect(addresses.filter((url) => url.includes("test-password"))).toEqual([]);
});
