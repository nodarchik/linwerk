import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { links, type SectionKey, SECTIONS } from "../src/lib/admin/links";
import { AGENT_LABELS } from "../src/lib/growth/settings";
import { AGENT_IDS } from "../src/lib/growth/types";
import { expectSound } from "./panel-helpers";
import { address, contact, db, saved, visitor } from "./helpers";

/* Every screen of the panel, on the demo data (demo.setup.ts), at both sizes. */

interface Screen {
  path: string;
  /** The heading of the page. */
  heading: string;
  /**
   * What stands below it: headings, or the names of tables, lists and fields. A list without rows shows a note in its
   * place, so a name found here also says that the page is filled.
   */
  parts: string[];
  /** A sentence of the page, where it has no such names. */
  text?: string;
  /** The chosen tab, on a page with several views. */
  tab?: string;
  status?: number;
}
type Case = { title: string; screen: (request: APIRequestContext) => Promise<Screen> };

const fixed = (
  path: string,
  heading: string,
  parts: string[],
  tab?: string,
  text?: string,
): Case => ({
  title: path,
  screen: async () => ({ path, heading, parts, tab, text }),
});

/** The page of one row of the demo data. The query gives its id and the heading the page must have. */
const row = (what: string, to: (id: number) => string, parts: string[], query: string): Case => ({
  title: `one row of ${what}`,
  screen: async () => {
    const { rows } = await db.query<{ id: number; heading: string }>(query);
    expect(rows, `the demo data holds no ${what}`).toHaveLength(1);
    const [{ id, heading }] = rows;
    return { path: to(id), heading, parts, text: heading };
  },
});

const KEPT = "Entries are kept for one year.";

/** What each page of the menu shows. A new page in the menu needs its line here, or the types fail. */
const MENU: Record<SectionKey, Pick<Screen, "parts" | "text" | "tab">> = {
  overview: {
    parts: [
      "Needs you today",
      "Last 7 days",
      "Companies by stage",
      "Agents",
      "Morning report",
      "Recent activity",
    ],
  },
  outreach: {
    parts: ["Needs approval", "Sending", "Mailboxes", "Results by variant"],
    tab: "Needs approval",
  },
  inbox: { parts: ["Waiting for you", "Fernbank asks to meet"], tab: "To do" },
  content: {
    parts: ["Content"],
    text: "Evaluating an AI feature before users do",
    tab: "Needs approval",
  },
  pipeline: {
    parts: ["Companies", "Results since the start", "Results by segment", "Results by country"],
    tab: "Companies",
  },
  agents: { parts: [...AGENT_IDS.map((id) => AGENT_LABELS[id].name), "Scheduler"] },
  reports: {
    parts: ["Latest morning report", "Ask the chief of staff", "Earlier reports and questions"],
  },
  learning: { parts: [], text: "Say what happens next, with a day.", tab: "Lessons" },
  messages: { parts: ["Name or email"], tab: "All" },
  activity: { parts: ["Activity log"], text: KEPT, tab: "All" },
  settings: {
    parts: ["Kill switch", "Sending", "Model budget and time zone", "Mailboxes", "Sending limits"],
    tab: "Operations",
  },
  guide: { parts: ["Contents", "Using the panel"] },
};

const AGENT_PARTS = ["Setup", "Run now", "Runs", "Playbook", "Active lessons"];

const CASES: Case[] = [
  ...SECTIONS.map((s) => ({
    title: s.href,
    screen: async () => ({ path: s.href, heading: s.label, ...MENU[s.key] }),
  })),
  fixed(
    `${links.activity}?view=personal`,
    "Activity log",
    ["Activity log"],
    "Sign-ins and personal data",
    KEPT,
  ),
  {
    title: "/admin/no-such-page",
    screen: async () => ({
      path: "/admin/no-such-page",
      heading: "Not found",
      parts: [],
      text: "There is nothing at this address",
      status: 404,
    }),
  },
  ...(
    [
      ["scheduled", "Scheduled"],
      ["sent", "Sent"],
      ["blocked", "Blocked"],
      ["failed", "Failed"],
      ["rejected", "Rejected"],
    ] as const
  ).map(([view, name]) => fixed(links.outreachView(view), "Outreach", [name, "Sending"], name)),
  fixed(links.inboxView("replies"), "Inbox", ["Replies received"], "Replies"),
  fixed(links.inboxView("later"), "Inbox", ["Come back later"], "Come back later", "Saltmarsh"),
  fixed(links.inboxView("done"), "Inbox", ["Closed to-dos"], "Done"),
  fixed(
    links.learningView("playbooks"),
    "Learning",
    ["In force: version 1", "Versions Outreach"],
    "Playbooks",
  ),
  fixed(
    links.learningView("experiments"),
    "Learning",
    ["Demo: how the first email opens", "The coach proposes this experiment"],
    "Experiments",
  ),
  fixed(
    links.settingsSection("agents"),
    "Settings",
    ["Model for all agents", ...AGENT_IDS.map((id) => AGENT_LABELS[id].name)],
    "Agents",
  ),
  fixed(
    links.settingsSection("sender"),
    "Settings",
    ["Who the emails are from", "How an email looks"],
    "Sender",
  ),
  fixed(
    links.settingsSection("targeting"),
    "Settings",
    ["Regions", "Limits", "Segments", "Who may be emailed in which country"],
    "Targeting",
  ),
  fixed(
    links.settingsSection("facts"),
    "Settings",
    ["Approved claims", "Unconfirmed claims", "Words and stack", "Booking link", "Offers"],
    "Facts",
  ),
  fixed(
    links.settingsSection("data"),
    "Settings",
    ["How long people's details are kept", "Morning report", "Content plan", "Content pillars"],
    "Data, report and content",
  ),
  fixed(
    links.settingsSection("health"),
    "Settings",
    ["Required", "Optional", "Scheduler", "Next on the timetable"],
    "Health",
  ),
  ...AGENT_IDS.map((id) => fixed(links.agent(id), AGENT_LABELS[id].name, AGENT_PARTS)),
  {
    // Its form is only there without the demo data: demo.setup.ts looks at it.
    title: `${links.pipeline}/new`,
    screen: async () => ({
      path: `${links.pipeline}/new`,
      heading: "Add a company",
      parts: [],
      text: "Not while demo data is loaded",
    }),
  },
  fixed(
    `${links.pipeline}?view=do-not-contact`,
    "Pipeline",
    ["Do not contact", "Add an address or a domain"],
    "Do not contact",
  ),
  fixed(
    `${links.content}?view=ideas`,
    "Content",
    ["What to ask before you hand over a codebase"],
    "Ideas",
  ),
  ...[
    ["Drafts", "A handover is a feature"],
    ["Approved", "What a trial month should prove"],
    ["Published", "Fixed price or time and materials"],
    ["Rejected", "Agile is dead"],
    ["Archived", "A note we did not need"],
  ].map(([name, piece]) =>
    fixed(`${links.content}?view=${name.toLowerCase()}`, "Content", ["Content"], name, piece),
  ),
  row(
    "pipeline",
    links.company,
    ["Research", "Record", "Contacts", "Conversation", "Leave them alone"],
    "select id, name as heading from growth.companies order by id limit 1",
  ),
  row(
    "ideas",
    links.contentItem,
    ["Idea"],
    "select id, title as heading from growth.content where status = 'idea' order by id limit 1",
  ),
  ...(
    [
      ["blog", "", ["Preview", "Decision", "Details", "Sources"]],
      ["linkedin", "", ["The whole post", "Decision", "Details"]],
      ["blog", "?edit=1", ["Edit"]],
      ["linkedin", "?edit=1", ["Edit"]],
    ] as const
  ).map(([channel, query, parts]) =>
    row(
      `content for ${channel}${query}`,
      (id) => links.contentItem(id) + query,
      [...parts, "Check before approving"],
      `select id, title as heading from growth.content
        where status = 'pending_approval' and channel = '${channel}' order by id limit 1`,
    ),
  ),
  row(
    "reports",
    links.report,
    ["Report", "Yesterday", "About this"],
    "select id, title as heading from growth.reports where kind = 'daily' order by id limit 1",
  ),
  row(
    "runs",
    links.run,
    ["Facts", "Closing summary", "Steps", "What it was given"],
    `select id, title as heading from growth.runs
      where id = (select run_id from growth.steps order by id limit 1)`,
  ),
  row(
    "inbox",
    (id) => `${links.inbox}/${id}`,
    ["Conversation", "About this message", "Correct the reading"],
    `select id, 'Reply from ' || from_addr as heading from growth.emails
      where direction = 'in' order by id limit 1`,
  ),
  {
    title: "one message of the website",
    screen: async (request) => {
      const message = contact({ name: `Visitor ${address("panel")}` });
      await request.post("/api/contact", { data: message, headers: visitor() });
      const [{ id }] = await saved(message.email);
      return { path: links.message(id), heading: "Website messages", parts: [message.name] };
    },
  },
];

/** A heading below the page's own, or anything that carries the name as its label. */
const partOf = (page: Page, name: string) => {
  const main = page.getByRole("main");
  return main
    .getByRole("heading", { name, exact: true })
    .and(main.locator("h2, h3"))
    .or(main.getByLabel(name, { exact: true }).and(main.locator(":not(nav)")))
    .filter({ visible: true })
    .first();
};

async function newPage(browser: Browser, options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: visitor() });
  return context.newPage();
}

async function signIn(page: Page) {
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
}

// `page` is the fixture's, so that each project's size and device apply.
for (const { title, screen } of CASES)
  test(`${title} is accessible, fits the screen and logs no errors`, async ({ page, request }) => {
    const { path, heading, parts, text, tab, status = 200 } = await screen(request);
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
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
    for (const name of parts) await expect(partOf(page, name), name).toBeVisible();
    if (text) await expect(page.getByRole("main").getByText(text).first()).toBeVisible();
    // Next to its name a tab may carry a number, which grows with the data.
    const chosen = page.getByRole("main").locator('[aria-current="page"]');
    if (tab) await expect(chosen).toHaveText(new RegExp(`^${tab}\\d*$`));
    await expectSound(page);
    expect(problems).toEqual([]);
  });

test("the menu leads to every section, and the frame says that the system is stopped", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders(visitor());
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByText("The kill switch is on", { exact: true })).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Sections" });
  await page.waitForLoadState("networkidle");
  for (const { label, href } of SECTIONS) {
    // On a phone the menu is behind a button, and closes when it has led somewhere.
    if (!(await menu.isVisible()))
      await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await menu.getByRole("link", { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.getByRole("heading", { level: 1, name: label, exact: true })).toBeVisible();
    if (test.info().project.name === "panel-phone") await expect(menu).toBeHidden();
  }
});

test("a question that is closed gives the focus back to its button", async ({ page }) => {
  await page.setExtraHTTPHeaders(visitor());
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(links.outreach, { waitUntil: "networkidle" });
  const approve = page.getByRole("main").getByRole("button", { name: "Approve", exact: true });
  const question = page.getByRole("alertdialog");
  for (const close of ["Escape", "Enter"]) {
    await approve.first().focus();
    await page.keyboard.press("Enter");
    // It opens with the focus on Cancel, so Enter presses that.
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press(close);
    await expect(question).toHaveCount(0);
    await expect(approve.first(), close).toBeFocused();
  }
});

test("only an approval asks to confirm the figures, not a change of the time", async ({ page }) => {
  await page.setExtraHTTPHeaders(visitor());
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  // While everything is stopped the button does not open its question, but the page already carries the text.
  for (const [status, title, confirms] of [
    ["pending_approval", "Approve", true],
    ["approved", "Change when", false],
  ] as const) {
    const { rows } = await db.query<{ id: number }>(
      `insert into growth.content (channel, status, title, slug, summary, body, guard, scheduled_at)
       values ('blog', $1, 'A trial', $2, 'About trials.', '["It took 12 days."]', $3, now() + interval '9 days')
       returning id`,
      [
        status,
        address("trial").replace(/\W/g, "-"),
        {
          ok: true,
          blocks: [],
          warnings: ['Compare "12 days" with https://source.example/a: "It took 12 days."'],
        },
      ],
    );
    try {
      const response = await page.goto(links.contentItem(rows[0].id));
      const html = await response!.text();
      expect(html).toContain(`${title} \\\\\\"A trial\\\\\\"`);
      expect(html.includes("By approving you confirm"), status).toBe(confirms);
    } finally {
      await db.query("delete from growth.content where id = $1", [rows[0].id]);
    }
  }
});

test("the question of a settings form gives the focus back to its button", async ({ page }) => {
  await page.setExtraHTTPHeaders(visitor());
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(links.settingsSection("agents"), { waitUntil: "networkidle" });
  // Only a choice that carries a risk is asked about. Nothing is saved here.
  await page.getByRole("combobox", { name: "A second model reads every draft" }).click();
  await page.getByRole("option", { name: "Off" }).click();
  const save = page.getByRole("button", { name: "Save second reading" });
  const question = page.getByRole("alertdialog");
  for (const close of ["Escape", "Enter"]) {
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press(close);
    await expect(question).toHaveCount(0);
    await expect(save, close).toBeFocused();
  }
});

test("the focus stays in the page when the button that was confirmed is gone", async ({ page }) => {
  const value = address("focus");
  await db.query(
    "insert into growth.suppressions (kind, value, reason) values ('email', $1, 'manual')",
    [value],
  );
  await page.setExtraHTTPHeaders(visitor());
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(`${links.pipeline}?view=do-not-contact&q=${encodeURIComponent(value)}`, {
    waitUntil: "networkidle",
  });
  const remove = page.getByRole("button", { name: `Remove ${value}` });
  await remove.focus();
  await page.keyboard.press("Enter");
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Remove entry" }).focus();
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();
});

test("on a phone the menu opens on its first link, and one press of Escape closes it", async ({
  page,
}) => {
  test.skip(test.info().project.name !== "panel-phone", "the menu is only a sheet on a phone");
  await page.setExtraHTTPHeaders(visitor());
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const toggle = page.getByRole("button", { name: "Toggle Sidebar" }).first();
  const menu = page.getByRole("dialog");
  for (const press of ["Shift", "Tab", "Shift+Tab"]) {
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("link", { name: "Linwerk admin" })).toBeFocused();
    // Also from a link of the list, and from Sign out, the last thing in the menu.
    await page.keyboard.press(press);
    if (press === "Shift+Tab")
      await expect(menu.getByRole("button", { name: "Sign out" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(toggle).toBeFocused();
  }
});

test("signed out, every address asks for the password, and its answer holds nothing of the page", async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const page = await newPage(browser);
  for (const { screen } of CASES) {
    const { path, heading, parts, text } = await screen(request);
    // The frame alone would hide a page that forgot its own check: what the page says still travels in the answer.
    const answer = await (await page.request.get(path)).text();
    // Only the name of a section may be read: it is the title of the document, and says nothing.
    const kept = [text ?? "Sign out", "Sign out", ...parts.filter((name) => name !== heading)];
    for (const words of kept)
      expect(answer.includes(words), `${path} gives away "${words}"`).toBe(false);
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
