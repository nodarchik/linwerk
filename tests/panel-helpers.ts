import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { address, db } from "./helpers";

/** The page as it stands now is accessible and not wider than the screen. */
export async function expectSound(page: Page) {
  // The title travels after the page itself, and is replaced when an action refreshes the page.
  await expect(page).toHaveTitle(/\S/);
  // A dialog fades in, and half way there its text has too little contrast. What turns for ever, such as the sign of
  // something at work, is not waited for.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== "running" || a.effect?.getComputedTiming().endTime === Infinity,
      ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target).slice(0, 3)])).toEqual([]);
  // Not window.innerWidth: a phone zooms out to fit a page that is too wide, and that number grows with it.
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

const insert = async (table: string, row: Record<string, unknown>): Promise<number> => {
  const names = Object.keys(row);
  const { rows } = await db.query<{ id: number }>(
    `insert into growth.${table} (${names.join()}) values (${names.map((_, i) => `$${i + 1}`).join()}) returning id`,
    Object.values(row),
  );
  return rows[0].id;
};

/**
 * A made-up company that is no demo data, so the rules treat it like a real one, with one person or, without a name,
 * its general mailbox. What is added hangs on it, and `remove` takes all of it away again.
 */
export async function prospect(o: { person?: string; linkedin?: boolean } = {}) {
  const domain = address("firm").replace(/^(.*)@.*$/, "$1.example");
  // In letters, because a figure in a name would be read as a claim.
  const letters = domain.slice(5, 11).replace(/\d/g, (d) => "ghijklmnop"[Number(d)]);
  const name = `Cartograph ${letters}`;
  const company_id = await insert("companies", {
    name,
    domain,
    country: "US",
    fit_score: 90,
    stage: "qualified",
  });
  const colleague = (person: string | null, linkedin = false) =>
    insert("contacts", {
      company_id,
      full_name: person,
      first_name: person?.split(" ")[0] ?? null,
      email: linkedin ? null : `${person ? person.split(" ")[0].toLowerCase() : "info"}@${domain}`,
      email_kind: linkedin ? null : person ? "named" : "role",
      email_status: "valid",
      linkedin_url: linkedin ? `https://www.linkedin.com/in/example-${domain.slice(5, 17)}` : null,
    });
  const contact_id = await colleague(o.person ?? null, o.linkedin);
  const about = { company_id, contact_id };
  return {
    name,
    id: company_id,
    contactId: contact_id,
    colleague,
    research: () =>
      insert("research_briefs", {
        ...about,
        what_they_do: "They draw maps of harbours for shipping companies.",
        findings: JSON.stringify([
          {
            fact: "They opened an office in Boston.",
            date: "2026-11",
            quote: "We have opened an office in Boston.",
            url: `https://www.${domain}/news/${"a-long-address-".repeat(8)}`,
            checked: true,
          },
          {
            fact: "Their yearly report names two new products.",
            date: null,
            quote: "",
            url: "javascript:alert(1)",
            checked: false,
          },
          {
            fact: "They look for a map designer.",
            date: null,
            quote: "We look for a map designer.",
            url: "https://jobs.example/7",
            checked: true,
            unnamed: true,
          },
        ]),
        why_fit: "They look for engineers who know maps.",
        angle: "Ask who looks after the new office.",
        not_found: JSON.stringify(["Who decides about outside help"]),
        sources: JSON.stringify([{ title: "News", url: `https://www.${domain}/news` }]),
        owner_note: "Mention the new office",
      }),
    email: (research: number | null, over: Record<string, unknown> = {}) =>
      insert("emails", {
        ...about,
        direction: "out",
        kind: "sequence",
        step: 0,
        subject: `The new office of ${name}`,
        body_text:
          "Hello,\n\nYour careers page lists open roles in the support team. Linwerk is a software engineering company in Tbilisi, and its senior engineers join teams like yours. Could you pass this to the person who looks after hiring?\n\nWould a short call next week be useful?",
        to_addr: `info@${domain}`,
        status: "pending_approval",
        guard: { ok: true, blocks: [], warnings: [] },
        research_brief_id: research,
        ...over,
      }),
    /** Something they wrote to us. */
    wrote: () =>
      insert("emails", {
        ...about,
        direction: "in",
        kind: "inbound",
        subject: "Re: The new office",
        body_text: "Tell us more, please.",
        from_addr: `info@${domain}`,
        status: "received",
        classification: "question",
        message_id: `<theirs@${domain}>`,
        received_at: new Date(),
      }),
    messageId: `<theirs@${domain}>`,
    todo: (kind: string, over: Record<string, unknown> = {}) =>
      insert("handoffs", { ...about, kind, title: `About ${name}`, brief: "Why now", ...over }),
    job: (kind: string, payload: Record<string, unknown>) =>
      insert("jobs", { agent: "outreach", kind, payload, trigger: "manual" }),
    remove: async () => {
      await db.query(
        "delete from growth.jobs where payload->>'companyId' = $1 or payload->>'contactId' in (select id::text from growth.contacts where company_id = $2)",
        [String(company_id), company_id],
      );
      await db.query("delete from growth.emails where company_id = $1", [company_id]);
      await db.query("delete from growth.companies where id = $1", [company_id]);
    },
  };
}
