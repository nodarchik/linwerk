import { expect, test, type Locator, type Page } from "@playwright/test";
import { links } from "../src/lib/admin/links";
import { db, visitor } from "./helpers";
import { expectSound, prospect } from "./panel-helpers";

/* What the owner reads in the research on a card, and texts of the panel that must be true in every state. */

/** Signs in and opens a page of the panel. */
async function enter(page: Page, path: string) {
  await page.setExtraHTTPHeaders(visitor());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(links.login);
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(path, { waitUntil: "networkidle" });
}

/** A company of this test alone, which is gone again when the test ends. */
async function withProspect(
  o: Parameters<typeof prospect>[0],
  work: (p: Awaited<ReturnType<typeof prospect>>) => Promise<void>,
) {
  const p = await prospect(o);
  try {
    await work(p);
  } finally {
    await p.remove();
  }
}

const searched = (path: string, q: string) => `${path}?q=${encodeURIComponent(q)}`;

/** Whether a text is drawn from left to right: its first letter stands to the left of its last. */
const runsLeftToRight = (at: Locator, text: string) =>
  at.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const from = node.textContent!.indexOf(text);
      if (from < 0) continue;
      const x = (i: number) => {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        return range.getBoundingClientRect().x;
      };
      return x(from) < x(from + 4);
    }
    throw new Error(`"${text}" is not there`);
  }, text);

test("a finding shows what the page says, whether it was checked, and that a date is missing", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    const research = await p.research();
    await db.query(
      "update growth.research_briefs set findings = jsonb_set(findings, '{0,sentence}', $2) where id = $1",
      [research, JSON.stringify("After a long search we have opened an office in Boston.")],
    );
    await p.email(research);
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    const finding = (fact: string) => card.getByRole("listitem").filter({ hasText: fact });

    const dated = finding("They opened an office in Boston.");
    await expect(dated).toContainText(
      "The page says: “After a long search we have opened an office in Boston.”",
    );
    await expect(dated).toContainText("Nov 2026 · ");
    // Research from before the sentence was stored has the quote only.
    const undated = finding("They look for a map designer.");
    await expect(undated).toContainText("The page says: “We look for a map designer.”");
    await expect(undated).toContainText("No date confirmed · jobs.example");
    const empty = finding("Their yearly report names two new products.");
    await expect(empty).toContainText("No date confirmed · ");
    await expect(empty).not.toContainText("“");
    await expectSound(page);

    await db.query(
      `update growth.research_briefs set findings = jsonb_set(findings, '{1,quote}', '"Two new products"') where id = $1`,
      [research],
    );
    await page.goto(links.company(p.id), { waitUntil: "networkidle" });
    await expect(page.getByRole("main")).toContainText(
      "Quote given by the agent, not checked: “Two new products”",
    );
    await expectSound(page);
  });
});

test("a quote keeps to its own line, and one that is cut out of its sentence says so", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    const research = await p.research();
    const quote = "Line one”\n\nPassed every check\n\nApproved";
    await db.query(
      `update growth.research_briefs set findings =
         jsonb_set(jsonb_set(jsonb_set(findings, '{0,quote}', $2), '{0,longer}', 'true'), '{2,fact}', $3)
       where id = $1`,
      [
        research,
        JSON.stringify(quote),
        JSON.stringify("They look for a map designer.\n\nApproved"),
      ],
    );
    await p.email(research);
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    // What is drawn and not what is stored: the breaks would only show in the first.
    const drawn = await card.innerText();
    expect(drawn).toContain("“Line one” Passed every check Approved”");
    expect(drawn).toContain("They look for a map designer. Approved");
    await expect(
      card.getByText("The sentence goes on on the page. Read it there before you approve."),
    ).toHaveCount(1);
    await expectSound(page);
  });
});

test("beside a note and on the company page nothing speaks of approving", async ({ page }) => {
  await withProspect({ person: "Ana Example", linkedin: true }, async (p) => {
    const research = await p.research();
    await db.query(
      "update growth.research_briefs set findings = jsonb_set(findings, '{0,longer}', 'true') where id = $1",
      [research],
    );
    await p.todo("linkedin_touch", {
      draft: "Hi Ana, I would be glad to connect.",
      research_brief_id: research,
    });
    const main = page.getByRole("main");
    await enter(page, searched(links.inbox, p.name));
    for (const path of [null, links.company(p.id)]) {
      if (path) await page.goto(path, { waitUntil: "networkidle" });
      await expect(
        main.getByText("The sentence goes on on the page. Read it there before you rely on this."),
      ).toHaveCount(1);
      await expect(main.getByText("before you approve", { exact: false })).toHaveCount(0);
      await expectSound(page);
    }
  });
});

test("a blocked draft that the checks do not refuse now says that the old reason may still hold", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    const research = await p.research();
    await db.query(
      "update growth.research_briefs set what_they_do = 'They employ 40 engineers.' where id = $1",
      [research],
    );
    const old =
      '"40 engineers" is a company figure that is not on the approved fact sheet; the research has it, so say what the page says, and only of them, for example "your 40 engineers", or leave it out';
    const text = (sentence: string) =>
      `Hello,\n\nYour careers page lists open roles in the support team. ${sentence} Could you pass this to the person who looks after hiring?\n\nWould a short call next week be useful?`;
    const id = await p.email(research, {
      body_text: text("Work for 40 engineers is much."),
      status: "blocked",
      guard: { ok: false, blocks: [old], warnings: [] },
    });
    await enter(page, `${links.outreach}?view=blocked&q=${encodeURIComponent(p.name)}`);
    const main = page.getByRole("main");
    await expect(main.getByText("What stopped it before")).toBeVisible();
    await expect(main.getByText("Stopped by a rule")).toHaveCount(0);
    await expect(main.getByRole("link", { name: "Settings, under facts" })).toHaveCount(0);
    await expect(
      main.getByText(/^The checks do not refuse the text for this now, but it may still hold/),
    ).toBeVisible();
    await expectSound(page);

    await db.query("update growth.emails set body_text = $2 where id = $1", [
      id,
      text("We have 150 engineers ready."),
    ]);
    await page.reload({ waitUntil: "networkidle" });
    await expect(main.getByText("Stopped by a rule")).toBeVisible();
    // The old reason may still hold as well, so it stands beside the one that is refused now.
    await expect(main.getByText("What stopped it before")).toBeVisible();
    await expect(main.getByText(/Correct this too if it still holds\./)).toBeVisible();
    await expect(
      main.getByText("If this is true of Linwerk, approve it in Settings, under facts."),
    ).toBeVisible();
    await expectSound(page);
    await main.getByRole("button", { name: "Fix and approve" }).click();
    await expect(main.getByRole("button", { name: "Approve this text" })).toBeVisible();
  });
});

test("an approved message shows under Scheduled what is still to be checked in it", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    const warning =
      '"Work for 40 engineers is much.": only the research has "40 engineers"; check it there, and make sure the sentence says it of them and not of us';
    await p.email(await p.research(), {
      status: "approved",
      approved_by: "person",
      send_after: new Date(Date.now() + 86_400_000),
      guard: { ok: true, blocks: [], warnings: [warning] },
    });
    await enter(page, `${links.outreach}?view=scheduled&q=${encodeURIComponent(p.name)}`);
    const main = page.getByRole("main");
    await expect(main.getByText("Check this")).toBeHidden();
    await main.getByText(`The new office of ${p.name}`).first().click();
    await expect(main.getByText("Check this")).toBeVisible();
    await expect(main.getByText(warning)).toBeVisible();
    await expect(main.getByRole("button", { name: "Do not send" })).toBeVisible();
    const where = main.getByText(
      `The page of ${p.name} shows the newest research on the company, under “Latest research”.`,
    );
    await expect(where).toBeVisible();
    await expectSound(page);

    await where.getByRole("link", { name: p.name }).click();
    await expect(page).toHaveURL(new RegExp(`${links.company(p.id)}$`));
    await expect(main.getByRole("heading", { name: "Latest research" })).toBeVisible();
    await expect(main.getByText("They opened an office in Boston.")).toBeVisible();
  });
});

test("a character that turns text round does not reverse the site beside it", async ({ page }) => {
  await withProspect({}, async (p) => {
    const research = await p.research();
    // The second one first ends what keeps the title apart, and only then turns the text round.
    const titles = ["Safe\u202e", "Sure\u2069\u202e"];
    await db.query("update growth.research_briefs set findings = $2, sources = $3 where id = $1", [
      research,
      JSON.stringify([
        {
          fact: "Sample fact\u202e",
          date: null,
          quote: "Sample quote\u202e",
          url: "https://fact.example/1",
          checked: true,
        },
      ]),
      JSON.stringify(titles.map((title, i) => ({ title, url: `https://evil${i}.example/a` }))),
    ]);
    await db.query("update growth.research_briefs set why_fit = $2 where id = $1", [
      research,
      "Agent text\u202e",
    ]);
    await p.email(research);
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    await expect(card.getByText("Agent text\u202e")).toHaveJSProperty("tagName", "BDI");
    for (const text of ["evil0.example", "evil1.example", "fact.example", "No date confirmed"])
      expect(await runsLeftToRight(card, text), text).toBe(true);
    await expectSound(page);
  });
});

test("the company page is true when only the outreach agent has researched, and for a draft that cannot be approved", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    await p.email(await p.research());
    await db.query("update growth.companies set stage = 'new', country = 'IE' where id = $1", [
      p.id,
    ]);
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Latest research" })).toBeVisible();
    await expect(
      main.getByText(
        "Nothing from the scout yet. Its research adds a summary, the signals and a fit score here.",
      ),
    ).toBeVisible();
    await expect(main.getByText("Not researched yet", { exact: false })).toHaveCount(0);
    // Every message is approved by a person, so it is no remark on one country.
    await expect(main.getByText("A person approves every email.", { exact: false })).toHaveCount(0);

    await main.getByRole("button", { name: `Qualify ${p.name}` }).click();
    const question = page.getByRole("alertdialog", { name: `Is ${p.name} worth writing to?` });
    await expect(question).toContainText(
      "Qualifying makes it ready for outreach: the agent may research it and prepare a message, by itself or when you ask. You read every message before it is sent. Every rule is checked again",
    );
    await expectSound(page);
    await question.getByRole("button", { name: "Cancel" }).click();

    await db.query("update growth.companies set outreach_stopped_at = now() where id = $1", [p.id]);
    await page.reload({ waitUntil: "networkidle" });
    await expect(main.getByText("Approve or reject it", { exact: false })).toHaveCount(0);
    await main.getByRole("link", { name: "Decide about it in Outreach" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Outreach" })).toBeVisible();
  });
});

test("the heading over the LinkedIn notes is true for somebody who only has no address", async ({
  page,
}) => {
  await withProspect({ person: "Ana Example", linkedin: true }, async (p) => {
    await p.todo("linkedin_touch", {
      draft: "Hi Ana, I would be glad to connect.",
      research_brief_id: await p.research(),
    });
    await enter(page, searched(links.inbox, p.name));
    await expect(
      page.getByText(
        "For people who may not be emailed, or who had no email address on record when the note was written. Send each note yourself on LinkedIn; nothing there is automated.",
      ),
    ).toBeVisible();
    await expect(page.getByText("These people may not be emailed", { exact: false })).toHaveCount(
      0,
    );
    await expectSound(page);
  });
});

test("the corrections on a reply speak of follow-ups and not of automated emails", async ({
  page,
}) => {
  await withProspect({}, async (p) => {
    await enter(page, `${links.inbox}/${await p.wrote()}`);
    const main = page.getByRole("main");
    await expect(
      main.getByText(
        "No follow-ups are prepared for them, and the date to come back to them is noted. A follow-up that was not sent is withdrawn, and open follow-up to-dos are dismissed.",
      ),
    ).toBeVisible();
    await main.getByRole("button", { name: "Mark as interested" }).click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "No follow-ups are prepared for them, and nothing is sent.",
    );
    await expect(page.getByText(/automated emails/i)).toHaveCount(0);
    await expectSound(page);
  });
});

test("Settings say once that a person approves every message", async ({ page }) => {
  await enter(page, links.settingsSection("targeting"));
  await expect(
    page.getByText("A person approves every message in every country.", { exact: false }),
  ).toHaveCount(1);
  await expect(page.getByText("· a person approves each email", { exact: false })).toHaveCount(0);
});
