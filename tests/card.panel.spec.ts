import { expect, test, type Locator, type Page } from "@playwright/test";
import { links } from "../src/lib/admin/links";
import { db, visitor } from "./helpers";
import { expectSound, prospect } from "./panel-helpers";

/* What the owner reads in the research on a card, and texts of the panel that must be true in every state. */

test.afterAll(() => db.end());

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
    await p.email(research);
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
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
    await main.getByRole("link", { name: "Read it and decide in Outreach" }).click();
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
      main.getByText("Keeps the follow-ups stopped and notes when to come back to them.", {
        exact: false,
      }),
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
