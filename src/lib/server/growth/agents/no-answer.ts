import "server-only";
import type { Company, Contact, Email, Handoff } from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { createHandoff, NOTE_MARK } from "../store/emails";

/* What a to-do says when a person asked for another answer and none was written. */

const ASKED = "You asked for another answer. None was written. ";

/** That text in a brief, up to its end or to what a person noted when they closed the to-do. */
const TOLD = new RegExp(
  `(?:^|\\n\\n)${ASKED.replace(/\./g, "\\.")}[\\s\\S]*?(?=${NOTE_MARK}|$)`,
  "g",
);

/** SQL: the address of the contact `k`, where the company has more than one mailbox without a name. */
const WHICH_MAILBOX = `case when k.full_name is null and (select count(*) from growth.contacts o
  where o.company_id = k.company_id and o.full_name is null and o.purged_at is null) > 1 then k.email end`;

const nameOf = (person: string | null, mailbox: string | null) =>
  person ?? (mailbox ? `the general mailbox (${mailbox})` : "the general mailbox");

/**
 * Says why no other answer was written: in the open to-do about their message, or in a new one when none is open. The
 * same reason twice, or a second one, takes the place of the first. `runId` is the run that ended so.
 */
export async function tellNoAnswer(t: {
  email: Email;
  contact: Contact;
  company: Company | null;
  reason: string;
  runId?: number;
}): Promise<void> {
  const { email, contact, company, reason, runId } = t;
  const text = `${ASKED}${reason}`;
  const told = await tx(async (client) => {
    // The one that shows the suggested answer first. One that is closed at this moment is not found, or not changed.
    const { rows } = await client.query<Handoff>(
      `select * from growth.handoffs where email_id = $1 and status = 'open'
       order by (kind in ('reply_needed', 'meeting')) desc, id limit 1 for update`,
      [email.id],
    );
    if (!rows.length) return false;
    const [task] = rows;
    const brief = [task.brief.replace(TOLD, ""), text].filter(Boolean).join("\n\n");
    await client.query(`update growth.handoffs set brief = $2 where id = $1`, [task.id, brief]);
    // The tick looks for what a run left behind, and this leaves nothing of its own. A job that is tried again after
    // all loses the mark when it starts (claimRunnable).
    if (runId)
      await client.query(
        `update growth.jobs set settled_at = now()
         where id = (select job_id from growth.runs where id = $1)`,
        [runId],
      );
    return true;
  });
  if (told) return;
  const which = await one<{ mailbox: string | null }>(
    `select ${WHICH_MAILBOX} as mailbox from growth.contacts k where k.id = $1`,
    [contact.id],
  );
  await createHandoff({
    kind: "review",
    contact_id: contact.id,
    company_id: company?.id,
    email_id: email.id,
    run_id: runId,
    title: `No new answer was written to ${nameOf(contact.full_name, which?.mailbox ?? null)} at ${company?.name ?? "a company"}`,
    brief: text,
  });
}

/**
 * Takes that text out of the open to-dos about a message, because another answer has been asked for or is there. A
 * to-do that said nothing else becomes the one about their message, which still waits for an answer.
 */
export async function clearNoAnswer(emailId: number): Promise<void> {
  const tasks = await q<
    Handoff & { person: string | null; mailbox: string | null; company: string | null }
  >(
    `select h.*, k.full_name as person, ${WHICH_MAILBOX} as mailbox, c.name as company from growth.handoffs h
     left join growth.contacts k on k.id = h.contact_id
     left join growth.companies c on c.id = h.company_id
     where h.email_id = $1 and h.status = 'open'`,
    [emailId],
  );
  for (const task of tasks) {
    const brief = task.brief.replace(TOLD, "");
    if (brief === task.brief) continue;
    const who = `${nameOf(task.person, task.mailbox)} at ${task.company ?? "a company"}`;
    // Only as it was read: somebody may close it, or the details in it may be erased, at the same moment.
    await q(
      `update growth.handoffs set brief = $2, kind = coalesce($3, kind), title = coalesce($4, title)
       where id = $1 and status = 'open' and brief = $5`,
      [
        task.id,
        brief,
        brief ? null : "reply_needed",
        brief
          ? null
          : `${who.charAt(0).toUpperCase()}${who.slice(1)} waits for an answer`.slice(0, 200),
        task.brief,
      ],
    );
  }
}
