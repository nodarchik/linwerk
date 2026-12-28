import { expect, type Page, test } from "@playwright/test";
import { links } from "../src/lib/admin/links";
import { db, visitor } from "./helpers";
import { expectSound, prospect } from "./panel-helpers";

/* A person who is away, or whose server sent an email back, on the company's page, and the button that ends the wait. */

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

async function enter(page: Page, path: string) {
  await page.setExtraHTTPHeaders(visitor());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(links.login);
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(path, { waitUntil: "networkidle" });
}

/** A made-up person whose first email left ten days ago and who is held, with a follow-up that waits for approval. */
async function away(until: Date, approved = false) {
  const p = await prospect({ person: "Sample Person" });
  const research = await p.research();
  await p.email(research, { status: "sent", sent_at: inDays(-10) });
  const followUp = await p.email(research, {
    step: 1,
    send_after: until,
    ...(approved && { status: "approved", approved_by: "person" }),
  });
  await db.query(
    `update growth.contacts set status = 'in_sequence', sequence_step = 1, last_contacted_at = $2, next_step_at = $3,
       hold_until = $3 where id = $1`,
    [p.contactId, inDays(-10), until],
  );
  const holdOf = async () =>
    (await db.query("select hold_until from growth.contacts where id = $1", [p.contactId])).rows[0]
      .hold_until as Date | null;
  const sendAfter = async () =>
    (await db.query("select send_after from growth.emails where id = $1", [followUp])).rows[0]
      .send_after as Date | null;
  return { ...p, holdOf, sendAfter };
}

test("the company page says until when somebody is not written to, and They are back ends it", async ({
  page,
}) => {
  const until = inDays(60);
  const p = await away(until);
  try {
    await p.colleague("Other Example");
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    const line = main.getByText(/^No follow-up goes to them before /);
    await expect(line).toHaveCount(1);
    await expect(line).toHaveText(
      /^No follow-up goes to them before \d+ \w+ \d{4}, \d\d:\d\d\. They are away, or an email to them came back\.$/,
    );
    await expect(line.locator("time")).toHaveAttribute("datetime", until.toISOString());
    const back = main.getByRole("button", { name: "They are back: Sample Person" });
    await expect(back).toHaveText("They are back");
    await expectSound(page);

    // Asked first, and nothing happens without an answer.
    await back.click();
    const question = page.getByRole("alertdialog");
    await expect(question.getByRole("heading", { name: "Is Sample Person back?" })).toBeVisible();
    await expect(question).toContainText(
      "ends. A follow-up may then be sent once the days between two emails are over.",
    );
    await expectSound(page);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(back).toBeFocused();
    expect(await p.holdOf()).toEqual(until);

    await back.click();
    await question.getByRole("button", { name: "They are back" }).click();
    await expect(
      page.getByText(
        "The wait for Sample Person is over. A follow-up to them waits for your decision.",
      ),
    ).toBeVisible();
    await expect(question).toHaveCount(0);
    await expect(line).toHaveCount(0);
    await expect(back).toHaveCount(0);
    await expect(
      main.getByText(/are no longer held back: a person in the panel said that they are back/),
    ).toBeVisible();
    expect([await p.holdOf(), await p.sendAfter()]).toEqual([null, null]);
    await expectSound(page);
  } finally {
    await p.remove();
  }
});

test("They are back is refused when a newer note has come in since the page was loaded", async ({
  page,
}) => {
  const until = inDays(90);
  const p = await away(until);
  try {
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "They are back: Sample Person" }).click();
    // With an earlier return, so the date on the screen stays as it is.
    await db.query(
      "update growth.contacts set hold_until = greatest(hold_until, $2), updated_at = now() where id = $1",
      [p.contactId, inDays(20)],
    );
    const question = page.getByRole("alertdialog");
    await question.getByRole("button", { name: "They are back" }).click();
    await expect(question.getByRole("alert")).toContainText(
      "Something about this person has changed since this page was loaded, so the wait was not ended. Look again.",
    );
    expect(await p.holdOf()).toEqual(until);
    await expectSound(page);
  } finally {
    await p.remove();
  }
});

test("a held person's address stays on one line, and the line about the wait has the width of the row", async ({
  page,
}) => {
  const p = await away(inDays(30));
  try {
    // With the id in it, because the phone runs at the same time and an address is on record once.
    const long = `sample.person.${p.id}@tidewater-systems.example`;
    await db.query("update growth.contacts set email = $2 where id = $1", [p.contactId, long]);
    await enter(page, links.company(p.id));
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "They are back: Sample Person" }) });
    const lines = (text: string | RegExp) =>
      row.getByText(text).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = [...range.getClientRects()].map((r) => Math.round(r.top));
        const height = parseFloat(getComputedStyle(el).lineHeight);
        return Math.round((Math.max(...tops) - Math.min(...tops)) / height) + 1;
      });
    expect(await lines(long)).toBe(1);
    const box = async (of: ReturnType<typeof row.getByText>) => (await of.boundingBox())!;
    const [whole, wait, name, back] = [
      await box(row),
      await box(row.getByText(/^No follow-up goes to them before /)),
      await box(row.getByRole("heading", { name: "Sample Person" })),
      await box(row.getByRole("button", { name: "They are back: Sample Person" })),
    ];
    // All but the padding of the row.
    expect(wait.width).toBeGreaterThan(whole.width - 40);
    if (page.viewportSize()!.width >= 1280) {
      expect(await lines(/^No follow-up goes to them before /)).toBe(1);
      expect(back.x).toBeGreaterThan(name.x + name.width);
      expect(back.y).toBeLessThan(name.y + name.height);
    } else {
      // On a phone the buttons stay below everything there is to read.
      expect(back.y).toBeGreaterThan(wait.y + wait.height);
    }
    await expectSound(page);
  } finally {
    await p.remove();
  }
});

test("the conversation says when an approved email goes out, and has words for a time that is over", async ({
  page,
}) => {
  const until = inDays(30);
  const p = await away(until, true);
  try {
    await enter(page, links.company(p.id));
    const main = page.getByRole("main");
    const ahead = main.getByText(/^Goes out no earlier than /);
    await expect(ahead).toHaveText(/^Goes out no earlier than \d+ \w+ \d{4}, \d\d:\d\d\.$/);
    await expect(ahead.locator("time")).toHaveAttribute("datetime", until.toISOString());

    await db.query(
      "update growth.emails set send_after = now() where contact_id = $1 and step = 1",
      [p.contactId],
    );
    await page.reload({ waitUntil: "networkidle" });
    await expect(ahead).toHaveCount(0);
    await expect(main.getByText("The earliest time for it has passed.")).toBeVisible();
    await expect(
      main.getByRole("link", { name: "See in Outreach whether anything holds it back" }),
    ).toHaveAttribute("href", links.outreachView("scheduled"));
    await expectSound(page);
  } finally {
    await p.remove();
  }
});
