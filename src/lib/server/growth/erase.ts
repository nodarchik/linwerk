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

/** Names that a text about companies has as words or places, with a capital at the start of a sentence or in a title. */
const ORDINARY = new Set(
  `april august austin bank banks bell berlin best bishop black blue bond brook brooks brown bush case chance charity
   church clay close cook cross dallas dean early english faith field fields ford forest fox french georgia glass gold
   good grace grant gray green grey hall hamburg hand hill holland home hope house houston hunter ireland israel jordan
   july june justice king knight lane little london long love major march mark marks marsh mill mills moon north page
   paris park parks patience pearl pool pope porter post pound power powers price prince reach read reading rich rivers
   rock rose sales sharp short singer small smart snow south spring star steel stone storm street strong summer summers
   sunny swift temple victoria vienna wall ward washington waters wells west white will wise wolf wood woods york young`.split(
    /\s+/,
  ),
);

/** Names that are words as well, but say who is meant when they have a capital: "the bill price", "miles long". */
const EVERYDAY = new Set(
  `art beach bill chase cherry chip cliff crisp dusty ernst fair frank jack lang miles pat peg penny rob rusty sandy
   skip sky stock winter winters`.split(/\s+/),
);

/** A word of a name that cannot be told from another word in a text about more than this person: "Li", "May", "Price". */
const isAmbiguous = (word: string) => letters([word]) < 4 || ORDINARY.has(word.toLowerCase());

const HONORIFIC = /^(?:mr|mrs|ms|mx|dr|prof|ing|dipl|sir)\.?$/i;

/** What is written before a last name on its own, in the languages of the countries we look at. */
const TITLE =
  "(?:Mr|Mrs|Ms|Mx|Miss|Dr|Prof|Professor|Sir|Herrn?|Frau|Monsieur|Madame|Mme|Dhr|Mevr|Sig|Signora?|Sra?|Señora?)";

/** The words of a name, without titles: "Dr. Robin J. Testname" is written "Robin J. Testname" elsewhere. */
const wordsOf = (name: string | null) =>
  (name?.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’‘ʼ`´.\u2010\u2011-]*/gu) ?? [])
    .map((w) => w.replace(/[.'’‘ʼ`´\u2010\u2011-]+$/, ""))
    .filter((w) => w && !HONORIFIC.test(w));

/** Letters that are no letter with an accent, so that taking the accents off leaves them, and how they are typed. */
const OTHER_LETTERS: Record<string, string[]> = {
  ł: ["l"],
  ø: ["o", "oe"],
  æ: ["ae"],
  œ: ["oe"],
  å: ["a", "aa"],
  đ: ["d"],
  ð: ["d"],
  þ: ["th"],
  ı: ["i"],
};

/** A word of a name with such letters typed in the way that has the number `i` for each of them. */
const typed = (word: string, i: number) =>
  word.replace(/[łøæœåđðþı]/gi, (c) => {
    const to = OTHER_LETTERS[c.toLowerCase()] ?? [c];
    const two = to[Math.min(i, to.length - 1)];
    return c === c.toLowerCase() ? two : two[0].toUpperCase() + two.slice(1);
  });

/** The small words of last names, which are written "van der Berg" and "Van Der Berg" for the same person. */
export const PARTICLE =
  /^(?:v[ao]n|de[lnmrs]?|di|da|dos|du|la|le|te[nr]?|zu[mr]?|el|al|bin|ben|af|av)$/i;

/** A word of a name in all its spellings: as it is, without accents, and with the German letters written out. */
function ways(word: string): string[] {
  const nfc = word.normalize("NFC");
  const plain = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss");
  const spelled = nfc.replace(/[äöüß]/gi, (c) => {
    const two = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" }[c.toLowerCase()]!;
    return c === c.toLowerCase() ? two : two[0].toUpperCase() + two[1];
  });
  // Capitals have no "ß", so there it is written out while the dots stay: "MÜLLER-GROSS".
  const sharp = nfc.replace(/ß/g, "ss");
  return [
    ...new Set([
      nfc,
      word.normalize("NFD"),
      sharp,
      sharp.normalize("NFD"),
      plain(nfc),
      plain(spelled),
      plain(typed(spelled, 0)),
      plain(typed(spelled, 1)),
    ]),
  ];
}

// The patterns below are read by two engines. Postgres' \s leaves out the spaces that do not break a line, which web
// pages and models write between the parts of a name, so they are spelled out for it.
const SPACES = "\\s\u00a0\u2007\u202f\ufeff";
const HYPHENS = "\u2010\u2011-";

/**
 * One word of a name as a pattern, for both engines. An apostrophe is typed in several ways or left out, and so is the
 * hyphen of a double name: "O'Brien", "O’Brien" and "OBrien", "Jean-Pierre" and "Jean Pierre".
 */
const wordPattern = (spellings: string[]) =>
  `(?:${spellings
    .map((w) =>
      escape(w).replace(/['’‘ʼ`´]|[\u2010\u2011-]/g, (c) =>
        /['’‘ʼ`´]/.test(c) ? "['’‘ʼ`´-]?" : `[ \u00a0\u202f${HYPHENS}]?`,
      ),
    )
    .join("|")})`;

/** "J" and "J.-P": what a full stop follows without ending a sentence. */
const isInitial = (word: string) => /(?:^|[^\p{L}\p{M}])\p{L}\p{M}*$/u.test(word);

/**
 * What may stand between two words of a name. A full stop with a space after it ends a sentence, and what follows is
 * another word ("Leave a check mark. Price comes later"), unless it belongs to an initial. With `middle` there may be
 * an initial or a nickname as well: "Robin J. Testname", "Robin (Bob) Testname".
 */
function between(before: string, min: 0 | 1, middle: boolean): string {
  const one = (initial: boolean) => `(?:[\\s_+,${HYPHENS}]|%20|\\.${initial ? "" : "(?!\\s)"})`;
  const next = one(isInitial(before));
  const plain = `${next}{${min},3}`;
  if (!middle) return plain;
  const nickname = `[("'“”„‘’«][\\p{L}\\p{M}-]{1,15}[)"'“”‘’»]`;
  return `(?:${plain}|${next}{1,3}(?:\\p{Lu}${one(true)}{1,3}|${nickname}${one(false)}{1,3}))`;
}

/** The same for Postgres, and wider. In the text of a JSON value a line break is a backslash and an n. */
function betweenWide(middle: boolean): string {
  const one = `(?:[${SPACES}._+,${HYPHENS}]|%20|\\\\[nrt])`;
  return middle ? `(?:${one}{0,3}|${one}{1,3}\\S+${one}{1,3})` : `${one}{0,3}`;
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
  /** Forms of a short or ordinary name that can be other words ("mark-price"): for a text about them or their company. */
  own: RegExp[];
  parts: RegExp[];
  /** Those of the `parts` that say enough in a text that names the person and is about others too. */
  clear: RegExp[];
  /** The last name after a title, for a text about the company or one that names the person: "Ms Price runs the team". */
  titled: RegExp[];
  /** The last name alone, for a text about the company that names the person. Not when it is ambiguous. */
  surname: RegExp[];
}

const START = "(?<![\\p{L}\\p{M}\\p{N}])";
const END = "(?![\\p{L}\\p{M}\\p{N}])";

function tracesOf(p: Person): Traces {
  const out: Traces = {
    search: [],
    certain: [],
    own: [],
    parts: [],
    clear: [],
    titled: [],
    surname: [],
  };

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
    // A short name is close to ordinary words ("Al Do"), and one made of them is no different ("Mark Price"). They
    // count only as they are written, or in capitals, and in separate words.
    const ordinary = full.every(isAmbiguous);
    const strict = ordinary || letters([first, last]) < 8;
    const exact = (w: string) => {
      const small = PARTICLE.test(w)
        ? [w.toLowerCase(), w[0].toUpperCase() + w.slice(1).toLowerCase()]
        : [];
      return wordPattern([...new Set([...ways(w), ...ways(w.toUpperCase()), ...small])]);
    };
    // Two words that both stand in ordinary texts, though not in this order with capitals.
    const everyday = full.every((w) => isAmbiguous(w) || EVERYDAY.has(w.toLowerCase()));
    const seen = new Set<string>();
    for (const words of [full, [first, last], [last, first]]) {
      if (seen.has(words.join(" "))) continue;
      seen.add(words.join(" "));
      const middle = words.length === 2 && words[0] === first;
      // The other way round, one ordinary word is enough: "Anna Smith will join" is not about Will Smith.
      const asWritten = strict || everyday || (words[0] === last && full.some(isAmbiguous));
      const pattern = asWritten ? exact : (w: string) => wordPattern(ways(w));
      out.search.push(words.map((w) => wordPattern(ways(w))).join(betweenWide(middle)));
      const name = words
        .map((w, i) => (i ? between(words[i - 1], asWritten ? 1 : 0, middle) : "") + pattern(w))
        .join("");
      const form = new RegExp(START + name + END, asWritten ? "gu" : "giu");
      // "In May, Will and Ann left" is not about Will May.
      (ordinary && words[0] === last ? out.own : out.certain).push(form);
    }
    // In a list the role follows in brackets, which no sentence with these words has: "Price, Mark (CTO)".
    if (ordinary)
      out.certain.push(
        new RegExp(`${START}${exact(last)}, ${exact(first)}${END}(?=\\s?\\()`, "gu"),
      );
    // As part of an address: "mark-price", "testname.will".
    const joined = (a: string, b: string) =>
      new RegExp(`${START}${exact(a)}(?:[._+-]|%20)${exact(b)}${END}`, "giu");
    // Two words of the language are joined by a hyphen in other texts too ("penny-stock"), but not by a full stop.
    if (ordinary) out.own.push(joined(first, last));
    else if (strict) out.certain.push(joined(first, last));
    else if (everyday) {
      out.own.push(joined(first, last));
      out.certain.push(
        new RegExp(`${START}${exact(first)}(?:[._]|%20)${exact(last)}${END}`, "giu"),
      );
    } else if (full.some(isAmbiguous)) out.own.push(joined(last, first));

    if (full.length > 2 && !ordinary)
      out.certain.push(new RegExp(START + full.map(exact).join("[._+-]") + END, "giu"));

    // A last name of several words says who is meant with the initial alone: "J. van der Berg", "J. Müller-Groß".
    const family = full.slice(1);
    if (family.length > 1 || /\p{L}[\u2010\u2011-]\p{L}/u.test(last)) {
      const rest = family
        .map((w, i) => (i ? between(family[i - 1], 1, false) : "") + exact(w))
        .join("");
      if (!family.some((w) => letters([w]) < 2)) {
        const wide = family.map((w) => wordPattern(ways(w))).join(betweenWide(false));
        const initial = first[0].toUpperCase();
        out.search.push(`${initial}\\.${betweenWide(false)}${wide}`);
        out.certain.push(new RegExp(`${START}${initial}\\.\\s?${rest}${END}`, "gu"));
      }
    }
    // The small words of a name are shortened: "Jan v.d. Berg", "Jan v. d. Berg".
    if (full.length === 4 && /^v[ao]n$/i.test(full[1]) && /^de[rnm]?$/i.test(full[2])) {
      const small = "v\\.? ?d\\.?";
      out.search.push(
        `${wordPattern(ways(first))}${betweenWide(false)}${small}${betweenWide(false)}${wordPattern(ways(last))}`,
      );
      out.certain.push(
        new RegExp(`${START}${exact(first)}\\s${small}\\s?${exact(last)}${END}`, "giu"),
      );
    }
    out.titled.push(new RegExp(`(?<=${START}${TITLE}\\.?\\s{1,2})${exact(last)}${END}`, "gu"));
  }

  // A word that is also in the company's name stands for the company.
  const bare = (w: string) =>
    w
      .normalize("NFD")
      .replace(/[^\p{L}\p{N}]|ʼ/gu, "")
      .toLowerCase();
  const company = new Set(wordsOf(p.company_name).map(bare));
  const single = new Set([...full, ...wordsOf(p.first_name)]);
  for (const word of single) {
    // "van" and "de" are written small, and initials are everywhere.
    if (letters([word]) < 2 || word[0] !== word[0].toUpperCase()) continue;
    if (company.has(bare(word))) continue;
    const form = new RegExp(START + wordPattern(ways(word)) + END, "gu");
    out.parts.push(form);
    if (isAmbiguous(word)) continue;
    out.clear.push(form);
    if (word === last) out.surname.push(form);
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
   * only the last name counts by itself, and only after a title or when the row names them as well: "Price engine in
   * Java" is about the product.
   */
  clean<T extends Record<string, Json>>(row: T, about: number[] = [], company = false): T {
    let out: Json = row;
    for (const { person, traces } of this.people) {
      const before = JSON.stringify(out);
      const known = about.includes(person.id);
      const whole = known ? [...traces.certain, ...traces.own] : traces.certain;
      out = mapTexts(out, (text) => replaceAll(text, whole));
      const named = JSON.stringify(out) !== before;
      if (!known && !named) continue;
      const inCompany = named ? [...traces.titled, ...traces.surname] : traces.titled;
      const elsewhere = [...traces.clear, ...traces.titled];
      const parts = company ? inCompany : known ? traces.parts : elsewhere;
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
  /** SQL: which rows `t` are searched, when not all of them. */
  where?: string;
  /** SQL run on the rows that were changed, whose ids are $1. $2 is the mark that stands for a name now. */
  then?: string;
}

const CONTACT_OF_EVENT = `case t.ref_type
  when 'contact' then t.ref_id
  when 'email' then (select e.contact_id from growth.emails e where e.id = t.ref_id)
  when 'handoff' then (select h.contact_id from growth.handoffs h where h.id = t.ref_id) end`;

/**
 * An id in the payload of a job, as a number. The queue takes any payload, so what is no number counts as none.
 */
export const idInPayload = (table: string, key: string) =>
  `case when ${table}.payload->>'${key}' ~ '^[0-9]{1,9}$' then (${table}.payload->>'${key}')::int end`;

const COMPANY_OF_JOB = `coalesce(${idInPayload("t", "companyId")},
  (select o.company_id from growth.contacts o where o.id = ${idInPayload("t", "contactId")}),
  (select e.company_id from growth.emails e where e.id = ${idInPayload("t", "email_id")}))`;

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
  { name: "handoffs", text: ["title", "brief", "draft", "reject_reason"], json: [] },
  {
    // Research on their company or on a colleague. What was found out for a message to them is deleted before.
    name: "research_briefs",
    text: ["what_they_do", "why_fit", "angle", "reason_to_write", "owner_note"],
    json: ["findings", "person", "not_found", "sources"],
    about:
      "array(select k.id from growth.contacts k where k.company_id = t.company_id and k.id = any($3))",
    company: true,
  },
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
  {
    name: "lessons",
    text: ["lesson", "evidence", "retire_proposed"],
    json: [],
    // A rule with a hole in it may say something else now. A person decides whether it still holds.
    then: `update growth.lessons set status = 'proposed', retire_proposed = null, updated_at = now()
      where id = any($1) and status = 'active' and strpos(lesson, $2) > 0`,
  },
  // Every version is kept, and the one in force is part of each prompt of its agent. It stays in force: without one
  // the agent would work by none.
  { name: "playbooks", text: ["body", "change_note"], json: [] },
  {
    name: "content",
    text: ["title", "summary", "reject_reason"],
    json: ["body", "original_body", "guard"],
    // What is online is changed by a person, who sees the sentence around the name.
    where: "t.status <> 'published'",
    then: `update growth.content set status = 'pending_approval', updated_at = now(),
        reject_reason = 'It named a person whose details were erased. Rewrite the sentence with ' || $2 || ' in it'
      where id = any($1) and status = 'approved' and strpos(concat_ws(' ', title, summary, body::text), $2) > 0`,
  },
  { name: "experiments", text: ["name", "hypothesis", "result", "proposed_result"], json: [] },
  {
    // What a person wrote with a request can name a colleague of whom it is about. That job stays in the queue.
    name: "jobs",
    text: ["last_error"],
    json: ["payload"],
    about: `array(select k.id from growth.contacts k where k.id = any($3) and k.company_id = ${COMPANY_OF_JOB})`,
    company: true,
  },
  // The address or domain on the list stays; only what somebody noted beside it is searched.
  { name: "suppressions", text: ["note"], json: [] },
];

async function cleanTable(db: PoolClient, group: Group, table: Table) {
  const { name, text, json, about, company, first, where, then } = table;
  const columns = [...text, ...json];
  const concerned = about ?? "'{}'::int[]";
  const all = `concat_ws(' ', ${columns.map((c) => `t.${c}::text`).join(", ")})`;
  const changed: number[] = [];
  for (let after = 0; ;) {
    const { rows } = await db.query<{ id: number; about: (number | null)[] }>(
      `select t.id, ${concerned} as about, ${columns.map((c) => `t.${c}`).join(", ")} from growth.${name} t
       where t.id > $1 and (($2::text is not null and ${all} ~* $2) or ${concerned} && $3::int[])
         and ${where ?? "true"}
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
      changed.push(id);
    }
    if (rows.length < PORTION) break;
    after = rows[rows.length - 1].id;
  }
  if (then && changed.length) await db.query(then, [changed, ERASED]);
}

const jsonParam = (value: Json) =>
  value === null || value === undefined ? null : JSON.stringify(value);

/**
 * SQL: the id of the one person that a run `table` was about, or null. The reading of a reply has it in its input, or the
 * id of the email; the writing of a message has it as the only entry of "contacts". Several there are nobody's run.
 */
export const personOfRun = (table: string) => {
  const input = `${table}.input`;
  const id = "'^[0-9]{1,9}$'";
  return `case when ${input}->>'contact_id' ~ ${id} then (${input}->>'contact_id')::int
    when ${input}->>'email_id' ~ ${id}
      then (select e.contact_id from growth.emails e where e.id = (${input}->>'email_id')::int)
    when ${input}->'contacts'->1 is null and ${input}->'contacts'->>0 ~ ${id}
      then (${input}->'contacts'->>0)::int end`;
};

/**
 * The trace of the agents' work. A run that was only about one of these people (the reading of their reply, the research
 * and the writing of a message to them) loses its whole text, and so does a step made for one of them: what is in there
 * is their words, or words about them. In the other steps only the names go.
 */
async function cleanTraces(db: PoolClient, group: Group) {
  // By the emails too: a reply was read under the id of the email. That is why the emails keep their contact.
  const { rows: runs } = await db.query<{ id: number; own: number | null; about: number[] }>(
    `select r.id,
       (select k from unnest($1::int[]) k where k = ${personOfRun("r")}) as own,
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

/** SQL: what matches an address in a text. One of which only the provider is shown ("***@") says nothing. */
export const ADDRESS = `[^[:space:]<>"*]+@[^[:space:]<>"]+`;

/**
 * SQL: what an update of growth.emails sets to empty a message. Nothing that waits may still go out, and no text is
 * kept, whether it was sent, received or never left.
 */
export const EMPTY_EMAIL = `
  -- What a person wrote when they turned it down or asked for another one goes with the message.
  reject_reason = case when status in ${UNSENT} then 'The details of this person were erased' end,
  status = case when status in ${UNSENT} then 'cancelled' else status end,
  -- A mail server's refusal quotes the address.
  error = regexp_replace(error, '${ADDRESS}', '${ERASED}', 'g'),
  -- Nothing is left to look at or to send again.
  settled_at = case when status = 'failed' then coalesce(settled_at, now()) else settled_at end,
  -- Nobody is to be asked to read an answer that is not there any more.
  classification = case when kind = 'inbound' then coalesce(classification, 'other') else classification end,
  subject = '', original_subject = null, body_text = '', original_body = null, approved_body = null, guard = null,
  to_addr = case when direction = 'out' then null else to_addr end,
  from_addr = case when direction = 'in' then null else from_addr end,
  -- The coach reads what changed lately: a draft that was turned down long ago is not a new objection.
  updated_at = case when status in ${UNSENT} then now() else updated_at end`;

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

  const { rows: emptied } = await db.query<{ id: number }>(
    `update growth.emails set ${EMPTY_EMAIL}
     where contact_id = any($1)
       -- Their answer could not be tied to them, for example because they wrote from another conversation.
       or (contact_id is null and direction = 'in' and lower(btrim(from_addr)) = any($2))
     returning id`,
    [group.ids, people.flatMap((p) => (p.email ? [p.email.trim().toLowerCase()] : []))],
  );
  // Where they asked for answers can be an address that is on record nowhere else.
  await db.query(
    `update growth.events set data = data - 'reply_to'
     where type = 'email.reply' and ref_type = 'email' and ref_id = any($1) and data ? 'reply_to'`,
    [emptied.map((e) => e.id)],
  );
  // A task about somebody who is no longer known cannot be done.
  await db.query(
    `update growth.handoffs set brief = '${ERASED}', draft = null, reject_reason = null,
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

  // What was found out in order to write to them. An email or a note that points to it does so no more.
  await db.query(`delete from growth.research_briefs where contact_id = any($1)`, ids);
  // Nobody can be written to for whom a message was asked, and what was to be said to them goes, whatever became of it.
  // The mark tells the tick that nothing is left to say about the request.
  await db.query(
    `update growth.jobs j set payload = payload - 'note',
       last_error = case when status = 'queued' then 'The details of this person were erased' end,
       settled_at = coalesce(settled_at, now()),
       finished_at = case when status = 'queued' then now() else finished_at end,
       status = case when status = 'queued' then 'cancelled' else status end
     where ${idInPayload("j", "contactId")} = any($1) or ${idInPayload("j", "email_id")} = any($2)`,
    [group.ids, emptied.map((e) => e.id)],
  );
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
       email_source = null, linkedin_url = null, notes = null, next_step_at = null, hold_until = null,
       status = case when status in ('new', 'queued', 'in_sequence', 'replied', 'interested') then 'finished'
                     else status end,
       purged_at = $2, updated_at = now()
     where id = any($1)`,
    [group.ids, now],
  );
}
