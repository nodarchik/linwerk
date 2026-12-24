import "server-only";
import type { PoolClient } from "pg";

/*
 * Takes a person out of everything the system has stored: their own record, and every text of the agents' work that
 * names them. The rows stay, so that counts, costs and history hold; only what tells who it was is gone. When a person
 * is due is decided in retention.ts.
 */

export const ERASED = "[erased]";

/** Rows read at a time while the texts are searched. */
const PORTION = 200;

export interface Person {
  id: number;
  company_id: number;
  company_name: string;
  full_name: string | null;
  first_name: string | null;
  linkedin_url: string | null;
  email: string | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Finding a person in a text

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const letters = (words: string[]) => words.join("").replace(/[^\p{L}]/gu, "").length;

/** A word of a name that cannot be told from another word in a text about more than this person: "Li", "May", "April". */
const isAmbiguous = (word: string) =>
  letters([word]) < 4 || /^(?:march|april|june|july|august|sunny|will)$/i.test(word);

const HONORIFIC = /^(?:mr|mrs|ms|mx|dr|prof|ing|dipl|sir)\.?$/i;

/** The words of a name, without titles: "Dr. Robin J. Testname" is written "Robin J. Testname" elsewhere. */
const wordsOf = (name: string | null) =>
  (name?.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.-]*/gu) ?? [])
    .map((w) => w.replace(/[.'’-]+$/, ""))
    .filter((w) => w && !HONORIFIC.test(w));

/** A word of a name in all its spellings: as it is, without accents, and with the German letters written out. */
function ways(word: string): string[] {
  const nfc = word.normalize("NFC");
  const plain = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss");
  const spelled = nfc.replace(/[äöüß]/gi, (c) => {
    const two = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" }[c.toLowerCase()]!;
    return c === c.toLowerCase() ? two : two[0].toUpperCase() + two[1];
  });
  return [...new Set([nfc, word.normalize("NFD"), plain(nfc), plain(spelled)])];
}

/**
 * How a person is found. `certain` are the forms that mean this person wherever they stand: the whole name, also as part
 * of an address ("robin-testname"), the email address and the profile. A single word of the name can be anybody's, or an
 * ordinary word, so `parts` count only in a text that is known to be about the person.
 */
interface Traces {
  /** For Postgres, which only has to find the rows: wider than `certain`, never narrower. */
  search: string[];
  certain: RegExp[];
  parts: RegExp[];
  /** Those of the `parts` that say enough in a text that names the person and is about others too. */
  clear: RegExp[];
  /** The last name, for a text about the company: "Ms Testname runs the team". Null when it is ambiguous. */
  surname: RegExp | null;
}

const START = "(?<![\\p{L}\\p{M}\\p{N}])";
const END = "(?![\\p{L}\\p{M}\\p{N}])";

function tracesOf(p: Person): Traces {
  const out: Traces = { search: [], certain: [], parts: [], clear: [], surname: null };

  if (p.email) {
    const address = escape(p.email);
    out.search.push(address);
    out.certain.push(
      new RegExp(`(?<![\\p{L}\\p{N}._+-])${address}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, "giu"),
    );
  }

  const profile = p.linkedin_url
    ?.trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^(?:www|[a-z]{2})\./i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  // Without a path it is the network's own address and names nobody.
  if (profile?.includes("/")) {
    out.search.push(escape(profile));
    out.certain.push(
      new RegExp(
        `(?:https?://)?(?:\\b(?:www|[a-z]{2})\\.)?${escape(profile)}(?![\\p{L}\\p{N}_%-])/?`,
        "giu",
      ),
    );
  }

  const full = wordsOf(p.full_name);
  const first = full[0] ?? wordsOf(p.first_name)[0];
  const last = full.length > 1 ? full[full.length - 1] : undefined;
  if (first && last && letters([first]) > 1 && letters([last]) > 1 && letters([first, last]) >= 4) {
    // A short name is close to ordinary words ("Al Do"), so it counts only as it is written, and in separate words.
    const short = letters([first, last]) < 8;
    const between = (max: string) => `(?:[\\s._+,-]|%20)${max}`;
    const seen = new Set<string>();
    for (const words of [full, [first, last], [last, first]]) {
      if (seen.has(words.join(" "))) continue;
      seen.add(words.join(" "));
      const parts = words.map((w) => `(?:${ways(w).map(escape).join("|")})`);
      // In the text of a JSON value a line break is a backslash and an n.
      out.search.push(parts.join("(?:[\\s._+,-]|%20|\\\\[nrt]){0,3}"));
      out.certain.push(
        new RegExp(
          START + parts.join(between(short ? "{1,3}" : "{0,3}")) + END,
          short ? "gu" : "giu",
        ),
      );
    }
  }

  // A word that is also in the company's name stands for the company.
  const company = new Set(wordsOf(p.company_name).map((w) => w.toLowerCase()));
  const single = new Set([...full, ...wordsOf(p.first_name)]);
  for (const word of single) {
    // "van" and "de" are written small, and initials are everywhere.
    if (letters([word]) < 2 || word[0] !== word[0].toUpperCase()) continue;
    if (company.has(word.toLowerCase())) continue;
    const form = new RegExp(`${START}(?:${ways(word).map(escape).join("|")})${END}`, "gu");
    out.parts.push(form);
    if (isAmbiguous(word)) continue;
    out.clear.push(form);
    if (word === last) out.surname = form;
  }
  return out;
}

type Json = unknown;

const replaceAll = (text: string, forms: RegExp[]) =>
  forms.reduce((out, form) => out.replace(form, ERASED), text);

/** Applies `change` to every text in a JSON value. */
function mapTexts(value: Json, change: (text: string) => string): Json {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((v) => mapTexts(v, change));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTexts(v, change)]));
}

/** What an event says in codes and numbers stays; a sentence about the person goes. */
const isCode = (text: string) => /^[a-z0-9_.:-]{0,40}$/.test(text);

/** The people of one pass, with what finds each of them. */
export class Group {
  readonly people: { person: Person; traces: Traces }[];
  readonly ids: number[];
  readonly companies: number[];
  /** For Postgres' ~*, or null when nothing can be searched for. */
  readonly search: string | null;

  constructor(people: Person[]) {
    this.people = people.map((person) => ({ person, traces: tracesOf(person) }));
    this.ids = people.map((p) => p.id);
    this.companies = [...new Set(people.map((p) => p.company_id))];
    this.search = this.people.flatMap((p) => p.traces.search).join("|") || null;
  }

  /**
   * One row without these people. `about` are the ids of those the row is known to be about. A row that names somebody
   * with certainty may go on with one of their names alone, but may be about others too. In a row about their `company`
   * only the last name counts by itself.
   */
  clean<T extends Record<string, Json>>(row: T, about: number[] = [], company = false): T {
    let out: Json = row;
    for (const { person, traces } of this.people) {
      const before = JSON.stringify(out);
      out = mapTexts(out, (text) => replaceAll(text, traces.certain));
      const known = about.includes(person.id);
      if (!known && JSON.stringify(out) === before) continue;
      const surname = traces.surname ? [traces.surname] : [];
      const parts = company ? surname : known ? traces.parts : traces.clear;
      out = mapTexts(out, (text) => replaceAll(text, parts));
    }
    return out as T;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The tables

interface Table {
  name: string;
  text: string[];
  json: string[];
  /** SQL: the ids of the people a row is about, for a row `t`. Null in it counts as nobody. $3 are the group's ids. */
  about?: string;
  /** Set when the row is about their company rather than about them. */
  company?: true;
  /** Changes a row that is about somebody before the names are looked for. */
  first?: (row: Record<string, Json>) => Record<string, Json>;
}

const CONTACT_OF_EVENT = `case t.ref_type
  when 'contact' then t.ref_id
  when 'email' then (select e.contact_id from growth.emails e where e.id = t.ref_id)
  when 'handoff' then (select h.contact_id from growth.handoffs h where h.id = t.ref_id) end`;

const TABLES: Table[] = [
  {
    name: "events",
    text: ["summary"],
    json: ["data"],
    about: `array[${CONTACT_OF_EVENT}]`,
    first: (row) => ({
      ...row,
      data: Object.fromEntries(
        Object.entries((row.data ?? {}) as Record<string, Json>).filter(([, v]) =>
          v === null || typeof v !== "object" ? typeof v !== "string" || isCode(v) : false,
        ),
      ),
    }),
  },
  { name: "reports", text: ["title", "question", "body_md"], json: ["metrics"] },
  { name: "handoffs", text: ["title", "brief", "draft"], json: [] },
  {
    // What others wrote or were sent. The person's own emails are emptied before.
    name: "emails",
    text: [
      "subject",
      "original_subject",
      "body_text",
      "original_body",
      "approved_body",
      "reject_reason",
      "error",
    ],
    json: ["guard"],
    about: "array[t.contact_id]",
  },
  {
    name: "companies",
    text: [
      "summary",
      "notes",
      "fit_reason",
      "outreach_stopped_reason",
      // A news page or a profile has the name in its address.
      "source_url",
      "country_source",
      "legal_form_source",
    ],
    json: ["signals"],
    about: "array(select k.id from growth.contacts k where k.company_id = t.id and k.id = any($3))",
    company: true,
  },
  {
    // Their colleagues' notes. Their own row is emptied at the end.
    name: "contacts",
    text: ["title", "notes"],
    json: [],
    about:
      "array(select k.id from growth.contacts k where k.company_id = t.company_id and k.id = any($3))",
    company: true,
  },
  { name: "lessons", text: ["lesson", "evidence", "retire_proposed"], json: [] },
  { name: "experiments", text: ["name", "hypothesis", "result", "proposed_result"], json: [] },
  { name: "jobs", text: ["last_error"], json: [] },
  // The address or domain on the list stays; only what somebody noted beside it is searched.
  { name: "suppressions", text: ["note"], json: [] },
];

async function cleanTable(db: PoolClient, group: Group, table: Table) {
  const { name, text, json, about, company, first } = table;
  const columns = [...text, ...json];
  const concerned = about ?? "'{}'::int[]";
  const all = `concat_ws(' ', ${columns.map((c) => `t.${c}::text`).join(", ")})`;
  for (let after = 0; ;) {
    const { rows } = await db.query<{ id: number; about: (number | null)[] }>(
      `select t.id, ${concerned} as about, ${columns.map((c) => `t.${c}`).join(", ")} from growth.${name} t
       where t.id > $1 and (($2::text is not null and ${all} ~* $2) or ${concerned} && $3::int[])
       order by t.id limit ${PORTION}`,
      [after, group.search, group.ids],
    );
    for (const { id, about: ids, ...row } of rows as ({
      id: number;
      about: (number | null)[];
    } & Record<string, Json>)[]) {
      const people = ids.filter((i): i is number => i !== null && group.ids.includes(i));
      const clean = group.clean(people.length && first ? first(row) : row, people, company);
      if (JSON.stringify(clean) === JSON.stringify(row)) continue;
      await db.query(
        `update growth.${name} set ${columns
          .map((c, i) => `${c} = $${i + 2}${json.includes(c) ? "::jsonb" : ""}`)
          .join(", ")} where id = $1`,
        [id, ...columns.map((c) => (json.includes(c) ? jsonParam(clean[c]) : clean[c]))],
      );
    }
    if (rows.length < PORTION) return;
    after = rows[rows.length - 1].id;
  }
}

const jsonParam = (value: Json) =>
  value === null || value === undefined ? null : JSON.stringify(value);

/**
 * The trace of the agents' work. A run that was only about one of these people (the reading of their reply) loses its
 * whole text, and so does a step made for one of them: what is in there is their words, or words about them. In the
 * other steps only the names go.
 */
async function cleanTraces(db: PoolClient, group: Group) {
  // By the emails too: a reply was read under the id of the email. That is why the emails keep their contact.
  const { rows: runs } = await db.query<{ id: number; own: number | null; about: number[] }>(
    `select r.id,
       case when r.input->>'contact_id' = any($2) then (r.input->>'contact_id')::int
         else (select e.contact_id from growth.emails e
               where e.id::text = r.input->>'email_id' and e.contact_id = any($1)) end as own,
       array(select c::int from jsonb_array_elements_text(
         case when jsonb_typeof(r.input->'contacts') = 'array' then r.input->'contacts' else '[]' end) c
         where c = any($2)) as about
     from growth.runs r
     where r.input->>'contact_id' = any($2)
       or r.input->>'email_id' in (select e.id::text from growth.emails e where e.contact_id = any($1))
       or exists (select 1 from jsonb_array_elements_text(
         case when jsonb_typeof(r.input->'contacts') = 'array' then r.input->'contacts' else '[]' end) c
         where c = any($2))`,
    [group.ids, group.ids.map(String)],
  );
  const own = runs.filter((r) => r.own !== null).map((r) => r.id);
  const aboutRun = new Map(runs.map((r) => [r.id, r.own === null ? r.about : [r.own]]));

  await db.query(
    `update growth.steps set input = null, output = null
     where (input is not null or output is not null)
       and (run_id = any($1) or input->>'contact_id' = any($2))`,
    [own, group.ids.map(String)],
  );
  await db.query(`update growth.runs set summary = null, error = null where id = any($1)`, [own]);

  for (let after = 0; ;) {
    const { rows } = await db.query<{
      id: number;
      run_id: number;
      company_id: string | null;
      input: Json;
      output: Json;
    }>(
      `select t.id, t.run_id, t.input->>'company_id' as company_id, t.input, t.output from growth.steps t
       where t.id > $1 and (($2::text is not null and concat_ws(' ', t.input::text, t.output::text) ~* $2)
         -- The first and the last name can be two fields, which no search for the whole name finds.
         or t.input->>'company_id' = any($3) or t.run_id = any($4))
       order by t.id limit ${PORTION}`,
      [after, group.search, group.companies.map(String), [...aboutRun.keys()]],
    );
    for (const { id, run_id, company_id, input, output } of rows) {
      const row = { input, output };
      const about = [
        ...(aboutRun.get(run_id) ?? []),
        ...group.people
          .filter((p) => String(p.person.company_id) === company_id)
          .map((p) => p.person.id),
      ];
      const clean = group.clean(row, about);
      if (JSON.stringify(clean) === JSON.stringify(row)) continue;
      await db.query(
        `update growth.steps set input = $2::jsonb, output = $3::jsonb where id = $1`,
        [id, jsonParam(clean.input), jsonParam(clean.output)],
      );
    }
    if (rows.length < PORTION) break;
    after = rows[rows.length - 1].id;
  }

  for (let after = 0; ;) {
    const { rows } = await db.query<{ id: number } & Record<"title" | "summary" | "error", string>>(
      `select t.id, t.title, t.summary, t.error from growth.runs t
       where t.id > $1 and (t.id = any($3)
         or ($2::text is not null and concat_ws(' ', t.title, t.summary, t.error) ~* $2))
       order by t.id limit ${PORTION}`,
      [after, group.search, [...aboutRun.keys()]],
    );
    for (const { id, ...row } of rows) {
      const clean = group.clean(row, aboutRun.get(id));
      if (JSON.stringify(clean) === JSON.stringify(row)) continue;
      await db.query(`update growth.runs set title = $2, summary = $3, error = $4 where id = $1`, [
        id,
        clean.title,
        clean.summary,
        clean.error,
      ]);
    }
    if (rows.length < PORTION) return;
    after = rows[rows.length - 1].id;
  }
}

const UNSENT = `('draft', 'blocked', 'pending_approval', 'approved')`;

/**
 * Erases these people. The caller holds the locks on their contacts and emails and has made sure that no email to one
 * of them is on its way. All of it happens in the caller's transaction, because the names that are searched for are
 * themselves erased at the end.
 *
 * The do-not-contact list is left alone, and whoever asked to be left alone is put on it if they are not: it is what
 * keeps a person from being written to again.
 */
export async function erasePeople(db: PoolClient, people: Person[], now: Date): Promise<void> {
  if (!people.length) return;
  const group = new Group(people);
  const ids = [group.ids];

  await db.query(
    `insert into growth.suppressions (kind, value, reason)
     select 'email', lower(btrim(k.email)), case k.status when 'unsubscribed' then 'unsubscribed' else 'manual' end
     from growth.contacts k
     where k.id = any($1) and k.email is not null and k.status in ('unsubscribed', 'do_not_contact')
     on conflict (kind, value) do nothing`,
    ids,
  );

  // Nothing that waits may still go out, and no text is kept, whether it was sent, received or never left.
  await db.query(
    `update growth.emails set
       reject_reason = case when status in ${UNSENT} then 'The details of this person were erased' else reject_reason end,
       status = case when status in ${UNSENT} then 'cancelled' else status end,
       -- A mail server's refusal quotes the address.
       error = regexp_replace(error, '[^[:space:]<>"]+@[^[:space:]<>"]+', '${ERASED}', 'g'),
       -- Nothing is left to look at or to send again.
       settled_at = case when status = 'failed' then coalesce(settled_at, now()) else settled_at end,
       -- Nobody is to be asked to read an answer that is not there any more.
       classification = case when kind = 'inbound' then coalesce(classification, 'other') else classification end,
       subject = '', original_subject = null, body_text = '', original_body = null, approved_body = null, guard = null,
       to_addr = case when direction = 'out' then null else to_addr end,
       from_addr = case when direction = 'in' then null else from_addr end,
       updated_at = now()
     where contact_id = any($1)
       -- Their answer could not be tied to them, for example because they wrote from another conversation.
       or (contact_id is null and direction = 'in' and lower(btrim(from_addr)) = any($2))`,
    [group.ids, people.flatMap((p) => (p.email ? [p.email.trim().toLowerCase()] : []))],
  );
  // A task about somebody who is no longer known cannot be done.
  await db.query(
    `update growth.handoffs set brief = '${ERASED}', draft = null,
       closed_at = case when status = 'open' then now() else closed_at end,
       status = case when status = 'open' then 'dismissed' else status end
     where contact_id = any($1)`,
    ids,
  );
  const { rows: titles } = await db.query<{ id: number; contact_id: number; title: string }>(
    `select id, contact_id, title from growth.handoffs where contact_id = any($1)`,
    ids,
  );
  for (const { id, contact_id, title } of titles)
    await db.query(`update growth.handoffs set title = $2 where id = $1`, [
      id,
      group.clean({ title }, [contact_id]).title,
    ]);

  await db.query(`delete from growth.kv where key = any($1)`, [
    group.ids.map((id) => `outreach:aside:${id}`),
  ]);
  await cleanTraces(db, group);
  for (const table of TABLES) await cleanTable(db, group, table);
  // An email to somebody else that named them has a hole in it now, and may have been approved before.
  await db.query(
    `update growth.emails set status = 'blocked', approved_by = null, approved_body = null, updated_at = now(),
       guard = coalesce(guard, '{"warnings": []}') || jsonb_build_object('ok', false, 'blocks', jsonb_build_array($1::text))
     where direction = 'out' and status in ('draft', 'pending_approval', 'approved')
       and strpos(concat_ws(' ', subject, body_text), $2) > 0`,
    [
      `It named a person whose details were erased. Rewrite the sentence with ${ERASED} in it`,
      ERASED,
    ],
  );

  await db.query(
    `update growth.contacts set full_name = null, first_name = null, title = null, email = null,
       email_source = null, linkedin_url = null, notes = null, next_step_at = null,
       status = case when status in ('new', 'queued', 'in_sequence', 'replied', 'interested') then 'finished'
                     else status end,
       purged_at = $2, updated_at = now()
     where id = any($1)`,
    [group.ids, now],
  );
}
