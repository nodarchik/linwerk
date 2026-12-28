import { expect, type Page, test } from "@playwright/test";
import { links } from "../src/lib/admin/links";
import { db, visitor } from "./helpers";
import { expectSound, prospect } from "./panel-helpers";

/* What the card of a follow-up says about a wait that stands on the person, and what is left of it when it is ended. */

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

async function enter(page: Page, path: string) {
  await page.setExtraHTTPHeaders(visitor());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(links.login);
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto(path, { waitUntil: "networkidle" });
}

test("the card of a follow-up gives the end of a wait that only the person has, with words that fit it", async ({
  page,
}) => {
  const p = await prospect({ person: "Sample Person" });
  const until = inDays(40);
  try {
    const research = await p.research();
    await p.email(research, { status: "sent", sent_at: inDays(-10) });
    // Its own date is earlier than the wait, as for one that a note did not move.
    await p.email(research, { step: 1, send_after: inDays(2) });
    await db.query(
      `update growth.contacts set status = 'in_sequence', sequence_step = 1, last_contacted_at = $2,
         next_step_at = $3, hold_until = $3 where id = $1`,
      [p.contactId, inDays(-10), until],
    );
    const card = `${links.outreach}?q=${encodeURIComponent(p.name)}`;
    await enter(page, card);
    const main = page.getByRole("main");
    const why = main.getByText(
      /^\d+ \w+ \d{4}, \d\d:\d\d\. Until then the days between two emails/,
    );
    await expect(why).toHaveText(
      /Until then the days between two emails are not over, they are away, or an email to them came back\.$/,
    );
    await expect(why.locator("time")).toHaveAttribute("datetime", until.toISOString());
    await expectSound(page);

    // The company's page names the same moment, and ending the wait there takes the date off the card.
    await page.goto(links.company(p.id), { waitUntil: "networkidle" });
    await expect(
      main.getByText(/^No follow-up goes to them before /).locator("time"),
    ).toHaveAttribute("datetime", until.toISOString());
    await main.getByRole("button", { name: "They are back: Sample Person" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "They are back" }).click();
    await expect(page.getByText(/^The wait for Sample Person is over\./)).toBeVisible();
    await page.goto(card, { waitUntil: "networkidle" });
    await expect(main.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(main.getByText("Not sent before")).toHaveCount(0);
  } finally {
    await p.remove();
  }
});
