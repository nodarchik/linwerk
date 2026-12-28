import { expect, type Locator, type Page, test } from "@playwright/test";
import { links } from "../src/lib/admin/links";
import { db, visitor } from "./helpers";
import { expectSound, prospect } from "./panel-helpers";

/* What the panel says about answers and about requests under way. The kill switch is on in these tests, so no agent
   runs: each state is put into the database as the system would leave it. */

type Prospect = Awaited<ReturnType<typeof prospect>>;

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

const searched = (path: string, q: string) => `${path}?q=${encodeURIComponent(q)}`;

/** A company of this test alone, with everything about it, which is gone again when the test ends. */
async function withProspect(work: (p: Prospect) => Promise<void>) {
  const p = await prospect();
  try {
    await work(p);
  } finally {
    await db.query(
      `delete from growth.jobs where payload->>'email_id' in
         (select id::text from growth.emails where company_id = $1)`,
      [p.id],
    );
    await p.remove();
  }
}

/** The company's to-do in the Inbox. */
const todoOf = (page: Page, p: Prospect): Locator =>
  page.getByRole("main").getByRole("listitem").filter({ hasText: p.name });

test("an answer shows newer research as the latest, and its own one folded", async ({ page }) => {
  await withProspect(async (p) => {
    const own = await p.research();
    await db.query(
      `update growth.research_briefs set created_at = now() - interval '30 days',
         what_they_do = 'They drew maps of rivers.' where id = $1`,
      [own],
    );
    await p.wrote();
    await p.email(own, { kind: "reply", step: null, in_reply_to: p.messageId });
    await enter(page, searched(links.outreach, p.name));
    const card = page.getByRole("list", { name: "Needs approval" }).locator("> li");
    const latest = card.getByRole("heading", { name: "Latest research on this company" });
    const old = card.getByText("This research is 30 days old.");
    const label = "Research this answer was written with";
    await expect(latest).toBeVisible();
    await expect(old).toBeVisible();
    await expect(card.getByText(label)).toHaveCount(0);

    // What "Research this company" brings appears on this card.
    await p.research();
    await page.reload({ waitUntil: "networkidle" });
    await expect(latest).toBeVisible();
    await expect(card.getByText("They draw maps of harbours")).toBeVisible();
    await expect(
      card.getByText(
        "The answer was written with older research. Ask again to have one written with this.",
      ),
    ).toBeVisible();
    await expect(old).toHaveCount(0);
    await expect(card.getByText("They drew maps of rivers.")).toBeHidden();
    await expectSound(page);
    await card.getByText(label).click();
    await expect(card.getByText("They drew maps of rivers.")).toBeVisible();
    await expect(old, "its age asks for nothing beside newer research").toHaveCount(0);
    await expectSound(page);
  });
});

test("the to-do tells how far another answer is, and offers it again when none came", async ({
  page,
}) => {
  await withProspect(async (p) => {
    const theirs = await p.wrote();
    await p.email(null, {
      kind: "reply",
      step: null,
      in_reply_to: p.messageId,
      status: "rejected",
    });
    const reason =
      "You asked for another answer. None was written. The model service could not be reached.";
    await p.todo("reply_needed", { email_id: theirs });
    const { rows } = await db.query<{ id: number }>(
      `insert into growth.jobs (agent, kind, payload, trigger, run_after)
       values ('inbox', 'answer', $1, 'manual', now() + interval '1 day') returning id`,
      [{ email_id: theirs }],
    );
    const job = (set: string) =>
      db.query(`update growth.jobs set ${set} where id = $1`, [rows[0].id]);
    await enter(page, searched(links.inbox, p.name));
    const todo = todoOf(page, p);
    const again = todo.getByRole("button", { name: /^Ask again: / });
    await expect(
      todo.getByText(
        "You asked for another answer. It has not started yet. It appears here when it is ready.",
      ),
    ).toBeVisible();
    await expect(again).toHaveCount(0);
    await job("attempts = 1");
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      todo.getByText("An earlier try did not work, and it is tried again."),
    ).toBeVisible();
    await job("status = 'running', locked_at = now()");
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      todo.getByText("Another answer is being written. It appears here when it is ready."),
    ).toBeVisible();
    await expect(again).toHaveCount(0);
    await expectSound(page);

    await job("status = 'failed', settled_at = now(), finished_at = now()");
    await db.query("update growth.handoffs set brief = $2 where email_id = $1", [
      theirs,
      `Why now\n\n${reason}`,
    ]);
    await page.reload({ waitUntil: "networkidle" });
    await expect(todo.getByText("Another answer is being written.")).toHaveCount(0);
    await expect(todo.getByText(reason)).toBeVisible();
    await again.click();
    const question = page.getByRole("alertdialog", { name: "Ask for another answer?" });
    await expect(question).toContainText(
      "The new answer waits here for you. If none can be written, a to-do in the Inbox says why.",
    );
    await expect(question).not.toContainText("is rejected");
    const wish = question.getByLabel("What should be different? (optional)");
    await wish.fill("Shorter, please");
    await question.getByRole("button", { name: "Ask again" }).click();
    await expect(question.getByRole("alert")).toContainText("The kill switch is on");
    await expect(wish).toHaveValue("Shorter, please");
    await expectSound(page);
  });
});

test("asking again says what happens when nothing can be written", async ({ page }) => {
  await withProspect(async (p) => {
    await p.wrote();
    await p.email(null, { kind: "reply", step: null, in_reply_to: p.messageId });
    await enter(page, searched(links.outreach, p.name));
    const main = page.getByRole("main");
    const ask = main.getByRole("button", { name: "Ask again", exact: true });
    await ask.click();
    await expect(page.getByRole("alertdialog", { name: "Ask for another answer?" })).toContainText(
      "This one is rejected. The new answer waits here for you. If none can be written, a to-do in the Inbox says why.",
    );
    await expectSound(page);

    await db.query("delete from growth.emails where company_id = $1", [p.id]);
    await p.email(await p.research());
    await page.goto(searched(links.outreach, p.name), { waitUntil: "networkidle" });
    await ask.click();
    await expect(
      page.getByRole("alertdialog", { name: "Ask for this message again?" }),
    ).toContainText(
      "This one is rejected. The new one waits here for you, like every message. If none can be written, a to-do in the Inbox says why.",
    );
  });
});

test("the company's page tells a request that has not started from one that is at work", async ({
  page,
}) => {
  await withProspect(async (p) => {
    const id = await p.job("draft", { contactId: p.contactId });
    const research = await p.job("brief", { companyId: p.id });
    const both = (set: string) =>
      db.query(`update growth.jobs set ${set} where id = any($1)`, [[id, research]]);
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    await expect(
      main.getByText(
        "You asked for a message to the general mailbox. It has not started yet. It appears under Outreach when it is ready.",
      ),
    ).toBeVisible();
    await expect(main.getByText("is being prepared")).toHaveCount(0);
    await both("attempts = 1");
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      main.getByText(
        "You asked for a message to the general mailbox. An earlier try did not work, and it is tried again.",
      ),
    ).toBeVisible();
    await expect(
      main.getByText("Research was asked for. An earlier try did not work, and it is tried again."),
    ).toBeVisible();
    await both("status = 'running', locked_at = now()");
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      main.getByText(
        "A message to the general mailbox is being prepared. It appears under Outreach when it is ready.",
      ),
    ).toBeVisible();
    await expectSound(page);
  });
});

test("whom the timetable is writing to is not offered on the company's page", async ({ page }) => {
  await withProspect(async (p) => {
    const id = await p.job("draft", {});
    await db.query(
      `update growth.jobs set trigger = 'schedule', status = 'running', locked_at = now() where id = $1`,
      [id],
    );
    await db.query(
      `insert into growth.runs (job_id, agent, kind, trigger, model, title, input)
       values ($1, 'outreach', 'draft', 'schedule', 'test', 'Sample run', $2)`,
      [id, { contacts: [p.contactId] }],
    );
    try {
      await enter(page, links.company(p.id));
      const main = page.getByRole("main");
      await expect(
        main.getByText("A message to the general mailbox is being prepared."),
      ).toBeVisible();
      await expect(
        main.getByRole("button", { name: "Prepare a message", exact: true }),
      ).toHaveCount(0);
      await expectSound(page);
    } finally {
      await db.query("delete from growth.runs where job_id = $1", [id]);
      await db.query("delete from growth.jobs where id = $1", [id]);
    }
  });
});
