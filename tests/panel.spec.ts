import {
  type APIRequestContext,
  type Browser,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { links, type SectionKey, SECTIONS } from "../src/lib/admin/links";
import { AGENT_LABELS } from "../src/lib/growth/settings";
import { AGENT_IDS } from "../src/lib/growth/types";
import { expectSound, prospect } from "./panel-helpers";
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
    parts: ["Needs approval", "Research", "Sending", "Mailboxes", "Results by variant"],
    text: "First emails and follow-ups are researched first. Every message waits here for your decision.",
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
    [
      "Prepare a message",
      "Latest research",
      "On record",
      "Record",
      "Contacts",
      "Conversation",
      "Leave them alone",
    ],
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

/** Signs in and opens a page of the panel. */
async function enter(page: Page, path: string) {
  await page.setExtraHTTPHeaders(visitor());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(links.login);
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(path, { waitUntil: "networkidle" });
}

/** A company of this test alone, which is gone again when the test ends. */
const withProspect = async (
  o: Parameters<typeof prospect>[0],
  work: (p: Awaited<ReturnType<typeof prospect>>) => Promise<void>,
) => {
  const p = await prospect(o);
  try {
    await work(p);
  } finally {
    await p.remove();
  }
};

const searched = (path: string, q: string) => `${path}?q=${encodeURIComponent(q)}`;

/** The texts of the buttons in the order in which they stand. */
const buttonsOf = async (at: Locator) =>
  (await at.getByRole("button").allTextContents()).map((s) => s.trim());

/** Research stands above the message on a phone and to the right of it on a wide screen, and never on top of it. */
async function expectBeside(research: Locator, message: Locator) {
  const [r, m] = [(await research.boundingBox())!, (await message.boundingBox())!];
  if (test.info().project.name === "panel-phone") expect(r.y + r.height).toBeLessThanOrEqual(m.y);
  else expect(m.x + m.width).toBeLessThanOrEqual(r.x);
}

test("a card shows the message with its research, and keeps the research while it is edited", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    await p.email(await p.research());
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    await expect(card).toHaveCount(1);
    const title = card.getByRole("heading", { name: "Research", exact: true });
    const message = card.getByText("Your careers page lists open roles");
    await expectBeside(title, message);
    for (const part of [
      "You asked for this",
      "What they do",
      "What happened lately",
      "Why it fits",
      "The angle",
      "What could not be found out",
      "Pages it opened",
    ])
      await expect(card.getByRole("heading", { name: part })).toBeVisible();
    await expect(card.getByText("Mention the new office")).toBeVisible();
    // Each fact leads to its page, and an address that is none of the web is no link.
    await expect(card.getByText("Nov 2026").getByRole("link")).toHaveAttribute(
      "href",
      /^https:\/\/www\.firm-/,
    );
    await expect(card.locator('a[href^="javascript"]')).toHaveCount(0);
    await expect(card.getByText("This page could not be read by the check.")).toBeVisible();
    await expect(card.getByText("This page does not name the company.")).toBeVisible();
    expect(await buttonsOf(card)).toEqual(["Approve", "Edit", "Ask again", "Reject"]);

    await card.getByRole("button", { name: "Edit" }).click();
    await expect(card.getByLabel("Email", { exact: true })).toBeFocused();
    await expect(title).toBeVisible();
    await expect(card.getByRole("button", { name: "Ask again" })).toHaveCount(0);
    await expectSound(page);
    await card.getByRole("button", { name: "Stop editing" }).click();
    await expect(card.getByRole("button", { name: "Edit" })).toBeFocused();
  });
});

test("a message without research cannot be approved or edited, only asked for again or rejected", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    await p.email(null);
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    await expect(
      card.getByText("No research was done for this message. It cannot be approved."),
    ).toBeVisible();
    expect(await buttonsOf(card)).toEqual(["Research and write it again", "Reject"]);
    await expectSound(page);
    // There is no research to keep, so there is nothing to choose.
    await card.getByRole("button", { name: "Research and write it again" }).click();
    const question = page.getByRole("alertdialog", { name: "Ask for this message again?" });
    await expect(question.getByLabel("What should be different? (optional)")).toBeVisible();
    await expect(question.getByRole("radio")).toHaveCount(0);
  });
});

test("Try again on an email without research does not say that it can be approved", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    await p.email(null, { status: "failed", error: "refused by the mail server" });
    await enter(page, `${links.outreach}?view=failed&q=${encodeURIComponent(p.name)}`);
    await page.getByRole("main").getByRole("button", { name: "Try again" }).click();
    const question = page.getByRole("alertdialog", { name: `Try the email to ${p.name} again?` });
    await question.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByText(
        "It waits under Needs approval again, but it may not be sent: No research was done for this message. Its card there says what you can do.",
      ),
    ).toBeVisible();
    await expectSound(page);
    await page.goto(searched(links.outreach, p.name), { waitUntil: "networkidle" });
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    await expect(card.getByText("This may not be sent.")).toBeVisible();
    expect(await buttonsOf(card)).toEqual(["Research and write it again", "Reject"]);
  });
});

test("the box for a question says when the answer takes longer or does not come", async ({
  page,
}) => {
  await enter(page, links.reports);
  await expect(
    page
      .getByRole("main")
      .getByText(
        "The answer usually takes about a minute, and longer while the agents are busy. While today's model budget is used up, you may get no answer before 00:00 UTC.",
      ),
  ).toBeVisible();
  await expectSound(page);
});

const NO_OTHER_ANSWER = /^No other answer can be written: The kill switch is on/;

test("an answer without research can be approved, and offers the research", async ({ page }) => {
  await withProspect({}, async (p) => {
    const theirs = await p.wrote();
    const reply = { kind: "reply", step: null, in_reply_to: p.messageId };
    await p.email(null, reply);
    await p.todo("reply_needed", { email_id: theirs });
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    const none = "No research on this company yet. You can still answer.";
    await expect(card.getByText(none)).toBeVisible();
    // No other answer can be asked for while the kill switch is on, so the reason stands in the place of that button.
    expect(await buttonsOf(card)).toEqual(["Research this company", "Approve", "Edit", "Reject"]);
    await expect(card.getByText(NO_OTHER_ANSWER)).toBeVisible();

    await page.goto(searched(links.inbox, p.name), { waitUntil: "networkidle" });
    const todo = page.getByRole("main").getByRole("listitem").filter({ hasText: p.name });
    await expect(todo.getByText(none)).toBeVisible();
    await expect(todo.getByText(NO_OTHER_ANSWER)).toBeVisible();
    await expect(todo.getByRole("button", { name: /^Ask again: / })).toHaveCount(0);
    await expectSound(page);
    await todo.getByRole("button", { name: /^Research this company: / }).click();
    await expect(page.getByRole("alertdialog", { name: `Research ${p.name} now?` })).toBeVisible();
    await expectSound(page);
  });
});

test("several drafts can be rejected together, and none approved", async ({ page }) => {
  await enter(page, links.outreach);
  const main = page.getByRole("main");
  const cards = main.getByRole("list", { name: "Needs approval" }).locator("> li");
  const approve = /approve/i;
  await main.getByRole("checkbox", { name: "Select all on this page" }).click();
  await expect(main.getByRole("button", { name: "Reject selected" })).toBeEnabled();
  expect(await cards.count()).toBeGreaterThan(1);
  // Every button that approves belongs to one card, and a card has one at most.
  let own = 0;
  for (const card of await cards.all()) {
    const n = await card.getByRole("button", { name: approve }).count();
    expect(n).toBeLessThanOrEqual(1);
    own += n;
  }
  await expect(main.getByRole("button", { name: approve })).toHaveCount(own);
});

test("asking again offers both ways, and a refusal changes nothing", async ({ page }) => {
  await withProspect({}, async (p) => {
    const id = await p.email(await p.research());
    await enter(page, searched(links.outreach, p.name));
    const ask = page.getByRole("main").getByRole("button", { name: "Ask again", exact: true });
    await ask.focus();
    await page.keyboard.press("Enter");
    const question = page.getByRole("alertdialog", { name: "Ask for this message again?" });
    const ways = question.getByRole("radiogroup", { name: "What should be done again?" });
    const [afresh, keep] = [
      "Research again and write a new message",
      "Keep this research and write the message again",
    ].map((name) => ways.getByRole("radio", { name }));
    await expect(afresh).toBeChecked();
    await expectSound(page);
    await afresh.focus();
    // Held as long as a finger holds it: the choice follows the focus only while the key is down.
    await page.keyboard.press("ArrowDown", { delay: 100 });
    await expect(keep).toBeChecked();
    const wish = question.getByLabel("What should be different? (optional)");
    await wish.fill("Shorter, please");
    // The kill switch is on in these tests, so no agent can write another one.
    await question.getByRole("button", { name: "Ask again" }).click();
    await expect(question.getByRole("alert")).toContainText("The kill switch is on");
    await expect(wish).toHaveValue("Shorter, please");
    await expect(keep).toBeChecked();
    await expectSound(page);
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(ask).toBeFocused();
    const { rows } = await db.query("select status from growth.emails where id = $1", [id]);
    expect(rows).toEqual([{ status: "pending_approval" }]);
  });
});

test("the company page offers a message to whoever may be written to, and says what is under way", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    await p.colleague("Ana Example");
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    const who = main.getByRole("combobox", { name: "Who should it go to?" });
    const note = main.getByLabel("What do you want to say? (optional)");
    const send = main.getByRole("button", { name: "Prepare a message", exact: true });
    await expect(
      main.getByText("No message has been researched for this company yet."),
    ).toBeVisible();
    await expect(who).toHaveText("General mailbox, email 1 of 3");
    await who.click();
    await page.getByRole("option", { name: "Ana Example, email 1 of 3" }).click();
    await expect(who).toHaveText("Ana Example, email 1 of 3");
    await note.fill("Mention the new office");
    await send.click();
    await expect(main.getByRole("alert")).toContainText("The kill switch is on");
    await expect(note).toHaveValue("Mention the new office");
    await expect(send).toBeFocused();
    await expectSound(page);

    // Asked for: the person leaves the list.
    await p.job("draft", { contactId: p.contactId });
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      main.getByText(
        "You asked for a message to the general mailbox. It has not started yet. It appears under Outreach when it is ready.",
      ),
    ).toBeVisible();
    await expect(who).toHaveText("Ana Example, email 1 of 3");

    // Written: the research is shown, and the link leads to the message.
    await db.query("delete from growth.jobs where payload->>'contactId' = $1", [
      String(p.contactId),
    ]);
    await p.email(await p.research());
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      main.getByText("A message to the general mailbox waits for your decision."),
    ).toBeVisible();
    await expect(
      main.getByText("They draw maps of harbours for shipping companies."),
    ).toBeVisible();
    await expectSound(page);
    await main.getByRole("link", { name: "Read it" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Outreach" })).toBeVisible();
    await expect(main.getByText("Your careers page lists open roles")).toBeVisible();

    // Nobody may be written to: the reason stands in the place of the form.
    await db.query(
      "update growth.companies set outreach_stopped_at = now(), outreach_stopped_reason = 'They asked' where id = $1",
      [p.id],
    );
    await page.goto(links.company(p.id), { waitUntil: "networkidle" });
    await expect(main.getByText("Nobody here can be written to at present.")).toBeVisible();
    await expect(send).toHaveCount(0);
    await expectSound(page);
  });
});

test("a company below the bar can be asked for, and the page says so", async ({ page }) => {
  await withProspect({}, async (p) => {
    await db.query("update growth.companies set fit_score = 12, stage = 'new' where id = $1", [
      p.id,
    ]);
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    await expect(
      main.getByText(/^The fit score is below your bar of \d+\. If you ask, a message is prepared/),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "Prepare a message", exact: true }),
    ).toBeEnabled();
  });
});

test("a LinkedIn note is edited, checked again and rejected with a reason", async ({ page }) => {
  await withProspect({ person: "Ana Example", linkedin: true }, async (p) => {
    const id = await p.todo("linkedin_touch", {
      draft: "Hi Ana, I read about the office in Boston and would be glad to connect.",
      research_brief_id: await p.research(),
    });
    const stored = async () =>
      (
        await db.query("select status, draft, reject_reason from growth.handoffs where id = $1", [
          id,
        ])
      ).rows[0];
    await enter(page, searched(links.inbox, p.name));
    const todo = page.getByRole("main").getByRole("listitem").filter({ hasText: "Note to send" });
    await expect(todo.getByRole("button", { name: "Copy note" })).toBeVisible();
    await expectBeside(
      todo.getByRole("heading", { name: "Research", exact: true }),
      todo.getByText("Hi Ana, I read about"),
    );
    await expectSound(page);

    const edit = todo.getByRole("button", { name: /^Edit note: / });
    await edit.focus();
    await page.keyboard.press("Enter");
    const text = page.getByLabel("Note to send");
    await expect(text).toBeFocused();
    await expect(page.getByRole("button", { name: /^Mark as sent: / })).toHaveCount(0);
    await text.fill("Hi Ana, see https://example.com/maps");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText(/^Not saved\. Change this first: A link/)).toBeVisible();
    await expect(text).toBeFocused();
    await expect(text).toHaveValue("Hi Ana, see https://example.com/maps");
    await expectSound(page);
    await text.fill("Hi Ana, I would be glad to connect.");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByText("Note saved")).toBeVisible();
    await expect(edit).toBeFocused();
    await expect(todo.getByText("Hi Ana, I would be glad to connect.")).toBeVisible();
    expect((await stored()).draft).toBe("Hi Ana, I would be glad to connect.");

    await todo.getByRole("button", { name: /^Ask again: / }).click();
    const again = page.getByRole("alertdialog", { name: "Ask for this message again?" });
    await expect(again.getByRole("radio")).toHaveCount(2);
    await again.getByRole("button", { name: "Cancel" }).click();

    await todo.getByRole("button", { name: /^Reject: / }).click();
    const question = page.getByRole("alertdialog", { name: "Reject the note to Ana Example?" });
    await question.getByRole("button", { name: "Reject" }).click();
    await expect(question, "a reason is needed").toBeVisible();
    await question.getByLabel("Why? The agent and the coach learn from it.").fill("Too early");
    await question.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByText("Note rejected")).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    expect(await stored()).toMatchObject({ status: "dismissed", reject_reason: "Too early" });
  });
});

test("a LinkedIn note is marked as sent only as it was on the screen, and no second one is offered", async ({
  page,
}) => {
  await withProspect({ person: "Ana Example", linkedin: true }, async (p) => {
    const id = await p.todo("linkedin_touch", {
      draft: "Hi Ana, I would be glad to connect.",
      research_brief_id: await p.research(),
    });
    await enter(page, searched(links.inbox, p.name));
    const main = page.getByRole("main");
    // A colleague changes it while the page is open.
    await db.query("update growth.handoffs set draft = 'Hi Ana, we met.' where id = $1", [id]);
    await main.getByRole("button", { name: /^Mark as sent: / }).click();
    const question = page.getByRole("alertdialog", { name: /^Have you sent the note/ });
    await question.getByRole("button", { name: "Mark as sent" }).click();
    await expect(question.getByText(/^Not marked as sent: .* "Hi Ana, we met\."$/)).toBeVisible();
    await expectSound(page);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(main.getByText("Hi Ana, we met.")).toBeVisible();
    await main.getByRole("button", { name: /^Mark as sent: / }).click();
    await question.getByRole("button", { name: "Mark as sent" }).click();
    await expect(page.getByText("Marked as sent", { exact: true })).toBeVisible();

    await page.goto(links.company(p.id), { waitUntil: "networkidle" });
    await expect(main.getByText(/^A LinkedIn note was sent to them on /)).toBeVisible();
    await expect(main.getByRole("button", { name: "Prepare a message", exact: true })).toHaveCount(
      0,
    );
    await main.getByRole("link", { name: "Open it" }).click();
    await expect(main.getByText("Note sent").first()).toBeVisible();
  });
});

test("a LinkedIn note without research cannot be copied or sent, only recorded as sent before", async ({
  page,
}) => {
  await withProspect({ person: "Ana Example", linkedin: true }, async (p) => {
    const id = await p.todo("linkedin_touch", { draft: "Hi Ana, I would be glad to connect." });
    await enter(page, searched(links.inbox, p.name));
    const main = page.getByRole("main");
    await expect(
      main.getByText("No research was done for this note. Ask again, or dismiss it."),
    ).toBeVisible();
    for (const name of [/Copy/, /^Edit note/, /^Mark as sent/])
      await expect(main.getByRole("button", { name })).toHaveCount(0);
    for (const name of [/^Ask again: /, /^Reject: /, /^Dismiss: /])
      await expect(main.getByRole("button", { name })).toBeVisible();
    await expectSound(page);
    await main.getByRole("button", { name: /^I sent it before: / }).click();
    const question = page.getByRole("alertdialog", { name: "Did you send this note already?" });
    await question.getByRole("button", { name: "Yes, I sent it" }).click();
    await expect(page.getByText("Recorded as sent")).toBeVisible();
    const { rows } = await db.query("select status from growth.handoffs where id = $1", [id]);
    expect(rows).toEqual([{ status: "done" }]);
  });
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
