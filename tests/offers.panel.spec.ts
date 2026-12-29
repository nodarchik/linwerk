import { expect, type Page, test } from "@playwright/test";
import { links } from "../src/lib/admin/links";
import { db, visitor } from "./helpers";
import { expectSound, prospect } from "./panel-helpers";

/* What the pages offer, and what stands in the place of a button that would only lead to a refusal. */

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
    await p.remove();
  }
}

test("research is not offered where it would be refused, and the reason stands in its place", async ({
  page,
}) => {
  await withProspect(async (p) => {
    const theirs = await p.wrote();
    await p.email(null, { kind: "reply", step: null, in_reply_to: p.messageId });
    await p.todo("reply_needed", { email_id: theirs });
    await db.query("update growth.companies set outreach_stopped_at = now() where id = $1", [p.id]);
    const main = page.getByRole("main");
    const research = main.getByRole("button", { name: /^Research (this company|again)/ });
    const why = main.getByText(`${p.name} cannot be researched: outreach to it is stopped.`);
    await enter(page, searched(links.outreach, p.name));
    await expect(why).toBeVisible();
    await expect(research).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Approve" })).toBeVisible();
    await expectSound(page);
    await page.goto(searched(links.inbox, p.name), { waitUntil: "networkidle" });
    await expect(why).toBeVisible();
    await expect(research).toHaveCount(0);
    await expectSound(page);

    // Without the stop both are there again.
    await db.query("update growth.companies set outreach_stopped_at = null where id = $1", [p.id]);
    await page.reload({ waitUntil: "networkidle" });
    await expect(research).toHaveCount(1);
    await page.goto(links.company(p.id), { waitUntil: "networkidle" });
    await expect(research).toHaveCount(2);
  });
});

test("old research asks for newer research only where that is offered", async ({ page }) => {
  await withProspect(async (p) => {
    const id = await p.research();
    await db.query(
      "update growth.research_briefs set created_at = now() - interval '30 days' where id = $1",
      [id],
    );
    const theirs = await p.wrote();
    await p.email(id, { kind: "reply", step: null, in_reply_to: p.messageId });
    await p.todo("reply_needed", { email_id: theirs });
    const main = page.getByRole("main");
    const age = "This research is 30 days old.";
    const both = `${age} Have the company researched again if something may have changed.`;
    const pages = [
      searched(links.outreach, p.name),
      searched(links.inbox, p.name),
      links.company(p.id),
    ];
    await enter(page, pages[0]);
    for (const [stop, said] of [
      [null, both],
      ["now()", age],
    ]) {
      await db.query(`update growth.companies set outreach_stopped_at = ${stop} where id = $1`, [
        p.id,
      ]);
      for (const path of pages) {
        await page.goto(path, { waitUntil: "networkidle" });
        await expect(main.getByText(said!, { exact: true })).toBeVisible();
        await expectSound(page);
      }
    }
  });
});

test("a message or a note without research names no way to ask again where there is none", async ({
  page,
}) => {
  await withProspect(async (p) => {
    await p.email(null);
    const ana = await p.colleague("Ana Example", true);
    await p.todo("linkedin_touch", { contact_id: ana, draft: "Hi Ana, glad to connect." });
    const main = page.getByRole("main");
    await enter(page, searched(links.inbox, p.name));
    await expect(
      main.getByText("No research was done for this note. Ask again, or dismiss it."),
    ).toBeVisible();
    // One is under way already, so no other can be asked for.
    await p.job("draft", { contactId: ana });
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      main.getByText(
        "No research was done for this note. It may not be sent, so reject or dismiss it.",
      ),
    ).toBeVisible();
    await expect(main.getByText("A message to them is being prepared already.")).toBeVisible();
    await expect(main.getByRole("button", { name: /^Ask again/ })).toHaveCount(0);
    await expectSound(page);

    await db.query("update growth.companies set outreach_stopped_at = now() where id = $1", [p.id]);
    await page.goto(searched(links.outreach, p.name), { waitUntil: "networkidle" });
    await expect(
      main.getByText("No research was done for this message. It cannot be approved."),
    ).toBeVisible();
    await expect(main.getByText("All you can do is reject it.")).toBeVisible();
    await expect(main.getByText(/Ask for it|written again|No new message can be/)).toHaveCount(0);
    await expectSound(page);
  });
});

test("a company of the demo data offers no research, and says which mailbox a reason is about", async ({
  page,
}) => {
  const { rows } = await db.query<{ id: number }>(
    "select id from growth.companies where is_demo and name = 'Northwind Example Labs'",
  );
  expect(rows).toHaveLength(1);
  await enter(page, links.company(rows[0].id));
  const main = page.getByRole("main");
  await expect(main.getByText("Nobody here can be written to at present.")).toBeVisible();
  await expect(main.getByRole("button", { name: /^Research/ })).toHaveCount(0);
  await expect(
    main
      .getByRole("listitem")
      .filter({ hasText: /^General mailbox \(\w+@.+\): / })
      .first(),
  ).toBeVisible();
  await expect(main.getByText("by itself")).toHaveCount(0);
  await expectSound(page);
});

test("beside those who can be written to, the page says who cannot and why", async ({ page }) => {
  await withProspect(async (p) => {
    const ana = await p.colleague("Ana Example");
    const { rows } = await db.query<{ id: number; email: string }>(
      `insert into growth.contacts (company_id, email, email_kind, email_status, status)
       select company_id, replace(email, 'info@', 'hello@'), 'role', 'valid', 'interested'
       from growth.contacts where id = $1 returning id, email`,
      [p.contactId],
    );
    await db.query("update growth.contacts set status = 'unsubscribed' where id = $1", [ana]);
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    await expect(
      main.getByRole("button", { name: "Prepare a message", exact: true }),
    ).toBeVisible();
    const talking = main.getByText(
      `General mailbox (${rows[0].email}): They are in a conversation with us, so only an answer can be written to them`,
    );
    const no = main.getByText("Ana Example: They asked not to be contacted");
    await expect(no).toBeHidden();
    await main.getByText("Who cannot be written to now (2)").click();
    await expect(no).toBeVisible();
    await expect(talking).toBeVisible();
    await expectSound(page);

    // Whoever is being written to is named above, not among those who cannot be.
    // One is under way already, so no other can be asked for.
    await p.job("draft", { contactId: ana });
    await page.reload({ waitUntil: "networkidle" });
    await expect(main.getByText("Who cannot be written to now (1)")).toBeVisible();

    // Nobody is left: the reasons stand open.
    await db.query("delete from growth.jobs where payload->>'contactId' = $1", [String(ana)]);
    await db.query("update growth.contacts set status = 'interested' where id = $1", [p.contactId]);
    await page.reload({ waitUntil: "networkidle" });
    await expect(main.getByText("Nobody here can be written to at present.")).toBeVisible();
    await expect(main.getByText(/^Who cannot be written to now/)).toHaveCount(0);
    await expect(talking).toBeVisible();
    await expectSound(page);
  });
});

test("a message that cannot be written again says so in place of the button", async ({ page }) => {
  await withProspect(async (p) => {
    await p.email(null);
    await enter(page, searched(links.outreach, p.name));
    const main = page.getByRole("main");
    const again = main.getByRole("button", { name: "Research and write it again" });
    await expect(again).toBeVisible();
    await expect(main.getByText("You can have it written again or reject it.")).toBeVisible();

    // A to-do about the whole company is still to be decided.
    await p.todo("review", { title: `Does this ask us to stop writing to ${p.name}?` });
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      main.getByText(/^No new message can be written: A to-do in the Inbox asks/),
    ).toBeVisible();
    await expect(main.getByText("All you can do is reject it.")).toBeVisible();
    await expect(again).toHaveCount(0);
    await expectSound(page);
  });
});

test("the date before which a follow-up is not sent is explained in words that hold for every cause", async ({
  page,
}) => {
  await withProspect(async (p) => {
    await p.email(await p.research(), { send_after: new Date(Date.now() + 3 * 86_400_000) });
    await enter(page, searched(links.outreach, p.name));
    await expect(
      page
        .getByRole("main")
        .getByText(
          "Until then the days between two emails are not over, they are away, or an email to them came back.",
        ),
    ).toBeVisible();
    await expectSound(page);
  });
});

test("the notice about waiting messages leads to the LinkedIn notes among them", async ({
  page,
}) => {
  await withProspect(async (p) => {
    for (let i = 0; i < 10; i += 1) await p.todo("linkedin_touch", { draft: "Hello" });
    await enter(page, links.outreach);
    const main = page.getByRole("main");
    await expect(main.getByText(/^10 or more messages wait for you, so no new one/)).toBeVisible();
    await expectSound(page);
    await main.getByRole("link", { name: "LinkedIn notes are in the Inbox" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  });
});
