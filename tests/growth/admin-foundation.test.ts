import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { z } from "zod";
import {
  axisTicks,
  count,
  dayLabel,
  duration,
  exactTime,
  localDay,
  percent,
  readingTime,
  relativeTime,
  shiftDay,
  usd,
} from "@/lib/admin/format";
import { afterFailure, mailFailure, modelFailure } from "@/lib/admin/failure";
import { choice, flag, id, many, optionalText, text } from "@/lib/admin/fields";
import { crumbsFor, idFrom, messageOr, safeReturnPath, sectionOf } from "@/lib/admin/links";
import { parseView, viewHref } from "@/lib/admin/view";
import { countryName, policyText, signalDate } from "@/lib/admin/words";
import { resetDatabase } from "./helpers";

before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [name, value] of Object.entries(fields))
    for (const v of [value].flat()) f.append(name, v);
  return f;
};

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers

test("times are written in the given zone, relative within a week and as a date after that", () => {
  const tz = "Asia/Tbilisi";
  const at = "2026-12-23T22:30:00Z";
  assert.equal(exactTime(at, tz), "24 Dec 2026, 02:30");
  assert.equal(localDay(at, tz), "2026-12-24");
  const from = (iso: string) => relativeTime(iso, at, tz);
  assert.equal(from("2026-12-23T22:29:30Z"), "just now");
  assert.equal(from("2026-12-23T22:10:00Z"), "20 min ago");
  assert.equal(from("2026-12-23T19:00:00Z"), "3 h ago");
  assert.equal(from("2026-12-24T01:30:00Z"), "in 3 h");
  assert.equal(from("2026-12-22T21:00:00Z"), "1 day ago");
  assert.equal(from("2026-12-01T21:00:00Z"), "2 Dec");
  assert.equal(from("2025-12-01T10:00:00Z"), "1 Dec 2025");
  assert.equal(
    exactTime(at, "No/Such_Zone"),
    "23 Dec 2026, 22:30",
    "an unknown zone falls back to UTC",
  );
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(dayLabel("2026-12-24", true), "Thu 24 Dec");
});

test("numbers and money", () => {
  assert.equal(count(1234567), "1,234,567");
  assert.equal(usd(1.6), "$1.60");
  assert.equal(usd(1284.4), "$1,284");
  assert.equal(usd(0), "$0.00");
  assert.equal(usd(0.001), "under $0.01");
  assert.equal(usd(-2), "-$2.00");
  assert.equal(percent(1, 0), "–");
  assert.equal(percent(1, 3), "33%");
  assert.equal(duration(125_000), "2 min 5 s");
  assert.equal(duration(3_600_000), "1 h");
});

test("a confirmation stays as long as it takes to read", () => {
  assert.equal(readingTime("Saved"), 4_000);
  assert.equal(readingTime("x".repeat(300)), 18_000);
  assert.equal(readingTime("x".repeat(5_000)), 30_000);
});

test("a mailbox that no server answers for is said in words, with the server", () => {
  assert.equal(
    mailFailure("connect ECONNREFUSED 10.0.0.1:993"),
    "The mail server refused the connection (10.0.0.1:993)",
  );
  assert.equal(
    mailFailure("getaddrinfo ENOTFOUND imap.out.example"),
    "No mail server was found under this name (imap.out.example)",
  );
  assert.equal(mailFailure("read ECONNRESET"), "The mail server broke off the connection");
  for (const own of [
    "535 sign-in failed",
    "451 4.4.1 upstream mx.firm.example: ECONNREFUSED, try again later",
    "550 lookup of firm.example failed (ENOTFOUND)",
  ])
    assert.equal(mailFailure(own), own, "a server's own words stay");
});

test("a list's state is read from the URL, checked, and written back without defaults", () => {
  const spec = {
    filters: { stage: ["new", "won"], country: null },
    sorts: ["name", "fit"],
    defaultSort: "-fit",
    perPage: 10,
  };
  const view = parseView(
    { q: " acme ", stage: "won", country: ["DE", "FR"], sort: "name", page: "3", other: "x" },
    spec,
  );
  assert.deepEqual(view.filters, { stage: "won", country: "DE" });
  assert.deepEqual([view.q, view.sort, view.desc, view.offset], ["acme", "name", false, 20]);
  assert.equal(
    viewHref("/admin/pipeline", view.params, { stage: null }),
    "/admin/pipeline?q=acme&country=DE&sort=name",
    "a change goes back to page 1",
  );
  const odd = parseView({ stage: "drop table", sort: "-password", page: "-4" }, spec);
  assert.deepEqual([odd.filters, odd.sort, odd.desc, odd.page], [{}, "fit", true, 1]);
  assert.equal(viewHref("/admin/pipeline", odd.params), "/admin/pipeline");
});

test("signing in returns only to a page of the panel", () => {
  assert.equal(safeReturnPath("/admin/inbox?view=replies"), "/admin/inbox?view=replies");
  for (const bad of [
    "//evil.example",
    "https://evil.example",
    "/admin\\@evil.example",
    "/administrator",
    "/blog",
    "/admin/login?to=/admin/login",
    undefined,
    ["/admin/inbox"],
  ])
    assert.equal(safeReturnPath(bad), "/admin");
});

test("a run belongs to Agents in the menu and the breadcrumbs", () => {
  assert.equal(sectionOf("/admin/runs/12"), "agents");
  assert.equal(sectionOf("/admin"), "overview");
  assert.deepEqual(
    crumbsFor("/admin/runs/12").map((c) => c.label),
    ["Agents", "Run 12"],
  );
  assert.deepEqual(
    crumbsFor("/admin/pipeline/3", "Acme").map((c) => c.label),
    ["Pipeline", "Acme"],
  );
});

test("the message that ?m= names is a plain number, and is where signing in leads back to", () => {
  assert.equal(idFrom("12"), 12);
  for (const bad of [undefined, "", "-1", "1.5", "1e3", " 1", "1234567890123456", ["1", "2"]])
    assert.equal(idFrom(bad), 0, String(bad));
  assert.equal(messageOr("/admin", { m: "12" }), "/admin/messages?m=12");
  assert.equal(messageOr("/admin", { m: "//evil.example" }), "/admin");
  assert.equal(sectionOf("/admin/activity"), "activity");
});

test("a search for a person never gets into an address, and nothing fetches the export ahead", () => {
  const page = readFileSync("src/app/(admin)/admin/(panel)/messages/page.tsx", "utf8");
  assert.match(page, /q: undefined/);
  assert.match(page, /<form action=\{searchMessages\} role="search"/);
  assert.doesNotMatch(page, /search=|view\.q/);
  const sources = ["src/app/(admin)", "src/components/admin"].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => readFileSync(`${dir}/${f}`, "utf8")),
  );
  const uses = sources.flatMap((s) => s.match(/<\w+\s[^>]*links\.export[^>]*>/g) ?? []);
  assert.deepEqual(uses, ["<a href={links.export} download>"]);
});

test("every page behind the sign-in checks it before anything else", () => {
  const dir = "src/app/(admin)/admin";
  const pages = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
    (f) => /^\((panel|missing)\)\//.test(f) && f.endsWith("page.tsx"),
  );
  assert.ok(pages.length >= 10 && pages.some((p) => p.startsWith("(missing)/")));
  for (const page of pages) {
    const body = readFileSync(`${dir}/${page}`, "utf8").split(/export default async function/)[1];
    const first = body?.match(/\bawait\s+(\w+)/)?.[1];
    assert.equal(first, "requireAdmin", `${page} must await requireAdmin() first`);
  }
});

// `next build` prerenders every page that never touches the request. A sign-in check that answers "no password is set"
// before it reads the cookie does exactly that on a build machine, and its answer ends up in static HTML.

test("the sign-in check reads the request before anything else, also when no password is set", async () => {
  // next/navigation needs a full React, which these tests do not run with; nothing here gets as far as a redirect.
  const require = createRequire(`${process.cwd()}/package.json`);
  const path = require.resolve("next/navigation");
  const stub = { id: path, filename: path, loaded: true, exports: { redirect: assert.fail } };
  require.cache[path] = stub as unknown as NodeJS.Module;
  const { currentSession, isSignedIn, requireAdmin } = await import("@/lib/server/admin-auth");
  const set = process.env.ADMIN_PASSWORD;
  try {
    for (const password of [undefined, "a password"]) {
      if (password) process.env.ADMIN_PASSWORD = password;
      else delete process.env.ADMIN_PASSWORD;
      // There is no request here, as there is none in a build: cookies() throws, and nothing may answer before it.
      for (const check of [isSignedIn, requireAdmin, currentSession])
        await assert.rejects(async () => check(), /outside a request scope/, check.name);
    }
  } finally {
    if (set === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = set;
    delete require.cache[path];
  }
});

test("the frame, the sign-in page and every title ask the sign-in check first", () => {
  const dir = "src/app/(admin)/admin";
  const read = (file: string) => readFileSync(`${dir}/${file}`, "utf8");
  const firstAwait = (body: string | undefined) => body?.match(/\bawait\s+(\w+)/)?.[1];
  const layout = read("(panel)/layout.tsx").split("export default async function")[1];
  assert.equal(firstAwait(layout), "isSignedIn");
  // The sign-in page reads its address, which belongs to the request too, and then the cookie.
  const login = read("login/page.tsx").split("export default async function")[1];
  assert.match(login, /await searchParams[\s\S]*await isSignedIn\(\)[\s\S]*hasPassword\(\)/);

  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) =>
    /\.tsx?$/.test(f),
  );
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /generateStaticParams|force-static|export const revalidate/, file);
    const title = source.split("export async function generateMetadata")[1]?.split("\n}\n")[0];
    if (title)
      assert.match(title, /return detailTitle\(/, `${file}: a title is read without a check`);
  }
  const helper = readFileSync("src/lib/server/growth/admin/title.ts", "utf8");
  assert.equal(firstAwait(helper), "isSignedIn");
});

test("a download checks the session before anything else, and is written to the log before it is sent", () => {
  const dir = "src/app/(admin)/admin";
  const routes = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) =>
    f.endsWith("route.ts"),
  );
  assert.deepEqual(routes.sort(), ["cv/[id]/route.ts", "export/route.ts"]);
  for (const route of routes) {
    const body = readFileSync(`${dir}/${route}`, "utf8").split("export async function GET")[1];
    assert.equal(body.match(/\bawait\s+(\w+)/)?.[1], "currentSession", route);
    assert.match(body, /await record\([\s\S]*return new Response\((?!"Not found")/, route);
  }
});

test("no loading.tsx stands above the catch-all, so that an unknown address can answer 404", () => {
  const admin = "src/app/(admin)/admin";
  const catchAll = readdirSync(admin, { recursive: true, encoding: "utf8" }).filter((f) =>
    f.endsWith("[...missing]/page.tsx"),
  );
  assert.deepEqual(catchAll, ["(missing)/[...missing]/page.tsx"]);
  // A loading.tsx anywhere from there up would start the answer, with status 200, before notFound() is reached.
  for (const dir of ["(missing)/[...missing]", "(missing)", ".", ".."])
    assert.ok(!readdirSync(`${admin}/${dir}`).includes("loading.tsx"), dir);
  // It wears the panel's own frame and its own "not found".
  for (const file of ["layout", "not-found"])
    assert.match(
      readFileSync(`${admin}/(missing)/${file}.tsx`, "utf8"),
      new RegExp(`export \\{ default \\} from "\\.\\./\\(panel\\)/${file}";`),
    );
});

test("a refused field is not left under the bar that stays at the top of the panel", () => {
  const css = readFileSync("src/app/(admin)/admin.css", "utf8");
  const bar = readFileSync("src/app/(admin)/admin/(panel)/layout.tsx", "utf8");
  assert.match(bar, /<header className="sticky top-0 [^"]*\bh-14\b/);
  // The bar is h-14, 3.5rem: the margin has to be more, with room for the label above the field.
  const margin = css.match(/\[aria-invalid="true"\] \{\s*scroll-margin-top: ([\d.]+)rem;/);
  assert.ok(margin && Number(margin[1]) >= 5);
});

test("whatever reads the query in the browser has a Suspense boundary above it", () => {
  const dir = "src/components/admin";
  const users = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".tsx") && readFileSync(`${dir}/${f}`, "utf8").includes("useSearchParams("),
  );
  // The filters are used inside pages, which loading.tsx wraps. The way to the sign-in stands in the frame, above it.
  // Anything new needs a boundary of its own, or a place on this list.
  assert.deepEqual(users.sort(), ["filter-bar.tsx", "shell/to-sign-in.tsx"]);
  const panel = "src/app/(admin)/admin/(panel)";
  assert.ok(readdirSync(panel).includes("loading.tsx"));
  assert.match(
    readFileSync(`${panel}/layout.tsx`, "utf8"),
    /<Suspense fallback=\{[^\n]+\}>\s*<ToSignIn \/>\s*<\/Suspense>/,
  );
});

test("a failure of the model service is said in words, with the stored error apart", () => {
  const raw = "The model API answered an error: Connection to 127.0.0.1:9 failed: Error";
  const unreachable = "The model service could not be reached.";
  assert.deepEqual(modelFailure(raw), { before: "", plain: unreachable, raw, after: "" });
  assert.deepEqual(modelFailure(`Scout: "prospect" failed 2 times. ${raw}`), {
    before: 'Scout: "prospect" failed 2 times. ',
    plain: unreachable,
    raw,
    after: "",
  });
  assert.deepEqual(
    modelFailure(`This question could not be answered. ${raw}. You can ask it again.`),
    {
      before: "This question could not be answered. ",
      plain: unreachable,
      raw: `${raw}.`,
      after: " You can ask it again.",
    },
  );
  const plain = (text: string) => modelFailure(text)?.plain;
  assert.match(plain("The model API answered 401: invalid x-api-key")!, /API key/);
  assert.match(plain("The model API answered 529: Overloaded")!, /too busy/);
  assert.match(plain("The model API answered 400: bad")!, /did not accept the request/);
  // Written in words already, or about something else.
  assert.equal(modelFailure("Reached the limit of 24 turns"), null);
  assert.equal(modelFailure("connect ECONNREFUSED 127.0.0.1:5432"), null);

  const next = (status: string, untouched = true, scheduled = false) =>
    afterFailure({ untouched, scheduled, job: { status, attempts: 2 } });
  assert.equal(next("queued"), "Nothing was changed. It is tried again at the next run.");
  assert.match(next("failed"), /tried 2 times\. It is not tried again by itself/);
  assert.match(next("failed", true, true), /next time on the timetable/);
  assert.match(next("queued", false), /^What it had saved before that is kept/);
});

test("the scale of a chart has round steps and reaches the largest value", () => {
  assert.deepEqual(axisTicks(2.13, false), [0, 1, 2, 3]);
  assert.deepEqual(axisTicks(1.6, false), [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(axisTicks(0.55, false), [0, 0.2, 0.4, 0.6]);
  assert.deepEqual(axisTicks(40, true), [0, 10, 20, 30, 40]);
  assert.deepEqual(axisTicks(3, true), [0, 1, 2, 3]);
  assert.deepEqual(axisTicks(0, true), [0, 1]);
  assert.deepEqual(axisTicks(0, false), [0, 0.5]);
  for (let max = 1; max < 500; max += 7) {
    const ticks = axisTicks(max, true);
    assert.ok(ticks.at(-1)! >= max && ticks.length <= 6, String(max));
  }
});

test("codes are shown as words, and what is no code stays as it is", () => {
  assert.equal(countryName("de"), "Germany");
  assert.equal(countryName("none"), null);
  assert.equal(countryName("Somewhere"), "Somewhere");
  assert.equal(signalDate("2026-12-17"), "17 Dec 2026");
  assert.equal(signalDate("2026-12"), "Dec 2026");
  assert.equal(signalDate("last week"), "last week");
  assert.equal(
    policyText("AE: role only (Federal Decree-Law 45/2021 (PDPL))"),
    "United Arab Emirates: the rule there allows email to a general mailbox only (Federal Decree-Law 45/2021 (PDPL))",
  );
  assert.equal(policyText("Reply to a message they sent"), "Reply to a message they sent");
});

test("every server action of the panel is made with adminAction, and names what the log says", () => {
  const dir = "src/app/(admin)/admin/(panel)";
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) =>
    /\.tsx?$/.test(f),
  );
  for (const file of files) {
    const source = readFileSync(`${dir}/${file}`, "utf8");
    if (!/["']use server["']/.test(source) || file === "actions.ts") continue; // signing out needs no session
    assert.match(
      source,
      /^\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/.*\s*)*["']use server["']/,
      `${file}: no inline actions`,
    );
    for (const [, name, value] of source.matchAll(
      /^export (?:const|async function) (\w+)(.*)$/gm,
    )) {
      // The one exception: it ends in a redirect. So it has to do itself what adminAction() does.
      if (file === "messages/actions.ts" && name === "searchMessages") {
        const body = source.split("export async function searchMessages")[1].split("\n}\n")[0];
        assert.match(
          body,
          /^[^\n]*\n  const session = await currentSession\(\);\n  if \(!session\) redirect\([^\n]*\);\n  await record\("searched", session\);/,
        );
        continue;
      }
      assert.match(value, /=\s*adminAction\(/, `${file}: ${name} must be made with adminAction()`);
    }
    for (const [call, first] of source.matchAll(/adminAction\(\s*([^\s])[^\n]*/g))
      assert.equal(first, '"', `${file}: ${call} must begin with the event`);
  }
});

test("the growth system prints no error to the log as it came", () => {
  const own = [
    "src/lib/server/growth",
    "src/app/api/growth",
    "src/app/(site)/unsubscribe",
    "src/app/(admin)/admin/(panel)",
  ];
  for (const dir of own)
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }))
      // error.tsx runs in the browser. An error of a service may carry a password: logFailure() takes it out.
      if (/\.tsx?$/.test(file) && file !== "error.tsx")
        assert.doesNotMatch(
          readFileSync(`${dir}/${file}`, "utf8"),
          /console\.\w+\([^)]*,\s*(?:err|error)\b/,
          `${dir}/${file}: use logFailure()`,
        );
});

/** The words of the Activity log, and the actions that are listed under them. */
const LOGGED: Record<string, string> = {
  "approved an email": "approveDraft approveEdited",
  "approved content": "approveContent",
  "asked for a report": "ask writeToday",
  "changed an email":
    "askAgain cancelScheduled rejectDraft rejectSelected reopenFailed setAnswerAddress setAside",
  "changed content":
    "archiveContent changeTime discardIdea markPosted promoteIdea rejectContent restoreContent saveArticle savePost saveResults unpublishArticle",
  "changed the pipeline":
    "addCompany addContact clearDemo correctRecord importStarter loadDemo moveStage",
  "changed the sending mode": "sendingMode",
  "changed the settings":
    "addPillar agent booking budget defaultModel limits marketing namedContacts outreachReview pillar regions removePillar report retention segment segmentSwitch sender sendingLimits",
  "changed what the agents may say":
    "about addClaim confirmClaim editClaim offer removeClaim vocabulary",
  "changed who may be written to":
    "addSuppression blockCompany endHold removeSuppression resumeOutreach stopContact stopOutreach stopWriting",
  "corrected an opt-out": "correctOptOut",
  "decided on what the agents learned":
    "acceptLesson activatePlaybook answerConclusion answerExperiment answerRetire concludeExperiment rejectLesson rejectPlaybook restoreLesson retireLesson rewordLesson",
  "deleted a message": "deleteMessage",
  "emailed a report": "emailReport",
  "erased a contact": "eraseContact",
  "erased a person's data": "eraseMessages",
  "handled a reply": "comeBack interested notInterested",
  "handled a to-do":
    "askForAnother askNoteAgain dismissHandoff editNote finishHandoff markNoteSent raiseComeBack rejectNote reopenHandoff",
  "left a text as it is": "acceptClaims dismissWithdrawn",
  "marked a message": "markMessage",
  "started an agent": "prepareMessage researchAgain researchCompany runNow",
  "used the kill switch": "killSwitch",
  "wrote a playbook": "savePlaybook",
};

test("the activity log calls every action what it is", () => {
  const dir = "src/app/(admin)/admin/(panel)";
  const found: Record<string, string[]> = {};
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith("actions.ts")) continue;
    const source = readFileSync(`${dir}/${file}`, "utf8");
    for (const [, name, event] of source.matchAll(
      /export const (\w+)Action = adminAction\(\s*"([^"]+)"/g,
    ))
      (found[event] ??= []).push(name);
  }
  // A new action needs its place here: read the event as a sentence about what the button does.
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(found).map(([event, names]) => [event, names.sort().join(" ")]),
    ),
    LOGGED,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// Actions

test("form fields: ids, text, switches, lists", () => {
  const schema = z.object({
    id,
    note: text(10, "a note"),
    more: optionalText(5),
    on: flag,
    kind: choice(["a", "b"]),
    ids: many(id),
  });
  const ok = { id: "4", note: " hi ", kind: "a", ids: "7" };
  assert.deepEqual(schema.parse(ok), {
    id: 4,
    note: "hi",
    more: "",
    on: false,
    kind: "a",
    ids: [7],
  });
  assert.equal(schema.parse({ ...ok, on: "on" }).on, true);
  assert.equal(schema.parse({ ...ok, on: "0" }).on, false);
  assert.deepEqual(schema.parse({ ...ok, ids: undefined }).ids, []);
  for (const bad of ["", "0", "-1", "1.5", "abc", undefined])
    assert.equal(schema.safeParse({ ...ok, id: bad }).success, false, `id ${bad}`);
  const { error } = schema.safeParse({ id: "4", kind: "c" });
  assert.deepEqual(
    error!.issues.map((i) => i.message),
    ["Write a note", "Choose one of the options"],
  );
});

test("an action returns words, never a library's error or a secret", async (t) => {
  const { performAction, Refusal } = await import("@/lib/server/growth/admin/perform");
  const { NotNow } = await import("@/lib/server/growth/orchestrator/api");
  t.mock.method(console, "error", () => {});
  const input = z.object({ id, body: text(100, "a text") });
  const run = (work: () => Promise<string>) =>
    performAction({ input, run: work }, form({ id: "1", body: "x" }));
  const fails = (err: unknown) => run(() => Promise.reject(err));

  let seen: unknown;
  const done = await performAction(
    { input, run: async (i) => ((seen = i), "Saved") },
    form({ id: "3", body: "one\r\ntwo", extra: "dropped" }),
  );
  assert.deepEqual(done, { status: "ok", message: "Saved" });
  assert.deepEqual(seen, { id: 3, body: "one\ntwo" });

  const invalid = await performAction({ input, run: async () => "no" }, form({ id: "3" }));
  assert.equal(invalid.status, "error");
  assert.deepEqual(invalid.fields, { body: "Write a text" });

  assert.equal((await fails(new Refusal("Already sent."))).message, "Already sent.");
  assert.equal((await fails(new NotNow("The kill switch is on"))).message, "The kill switch is on");
  assert.equal(
    (await fails(new Error("There are real companies"))).message,
    "There are real companies",
  );
  const vague = /server log/;
  assert.match((await fails(new TypeError("x is undefined"))).message, vague);
  assert.match(
    (await fails(Object.assign(new Error("relation y"), { code: "42P01" }))).message,
    vague,
  );
  assert.match((await fails("a string")).message, vague);
  assert.match(
    (await fails(Object.assign(new Error("connect 10.0.0.1"), { code: "ECONNREFUSED" }))).message,
    /database did not answer/,
  );

  process.env.TEST_API_KEY = "sk-very-secret";
  assert.equal(
    (await fails(new Error("Bad key sk-very-secret\n    at file.ts"))).message,
    "Bad key [hidden]",
  );
  delete process.env.TEST_API_KEY;

  // redirect() throws, and must get through
  const redirect = new Error("NEXT_REDIRECT");
  const through = performAction(
    { input, run: () => Promise.reject(redirect) },
    form({ id: "1", body: "x" }),
    (err) => {
      if (err === redirect) throw err;
    },
  );
  await assert.rejects(through, /NEXT_REDIRECT/);
});

test("work is refused while the kill switch is on", async () => {
  const { refuseWhileStopped } = await import("@/lib/server/growth/admin/perform");
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  await refuseWhileStopped();
  await saveSettings({ killSwitch: true });
  await assert.rejects(refuseWhileStopped(), /kill switch is on/);
  await saveSettings({ killSwitch: false });
});

// ---------------------------------------------------------------------------------------------------------------------
// Website messages

test("website messages: none at first, then listed, filtered, read and deleted", async () => {
  const { findMessages, markMessage, removeMessage, MESSAGE_FILTERS } =
    await import("@/lib/server/growth/admin/messages");
  const { addMessage, countUnread, getCv } = await import("@/lib/server/messages");
  const find = (params: Record<string, string> = {}, perPage = 25, q = "", id = 0) =>
    findMessages(parseView(params, { filters: MESSAGE_FILTERS, perPage }), q, id);
  const search = async (q: string) => (await find({}, 25, q)).rows.map((m) => m.id);

  assert.equal(await countUnread(), 0);
  assert.deepEqual(await find(), { rows: [], total: 0, unread: 0, topics: [] });
  await assert.rejects(markMessage(1, true), /deleted already/);

  const a = await addMessage({
    name: "A 100% Sure",
    email: "a@a.example",
    topic: "project",
    details: [["Budget", "Open"]],
    message: "a word that only the text has",
  });
  const b = await addMessage({
    name: "B",
    email: "b@b.example",
    topic: "application",
    details: [],
    message: "hello",
    cv: { name: "cv.pdf", data: Buffer.from("x") },
  });
  const { markEmailed } = await import("@/lib/server/messages");
  await markEmailed(b);
  assert.equal(await countUnread(), 2);
  const all = await find();
  assert.deepEqual(
    all.rows.map((m) => m.id),
    [b, a],
  );
  assert.equal(all.rows[0].cvName, "cv.pdf");
  assert.ok(all.rows[0].createdAt instanceof Date);
  assert.deepEqual([all.total, all.unread], [2, 2]);
  assert.deepEqual(all.rows[1].details, [["Budget", "Open"]], "the answers from the form");
  assert.deepEqual(
    all.rows.map((m) => [m.emailed, m.emailPending]),
    [
      [true, false],
      [false, true],
    ],
  );
  // Two years for a message; an application without consent has no date of its own.
  assert.equal(all.rows[0].deleteAfter, null);
  assert.equal(Math.round((all.rows[1].deleteAfter!.getTime() - Date.now()) / 86_400_000), 730);
  assert.deepEqual(all.topics, ["application", "project"]);

  assert.deepEqual(await search("0%"), [a], "% is a character, not a wildcard");
  assert.deepEqual(await search("_"), []);
  assert.deepEqual(await search("B@B.Ex"), [b], "a part of the address, in any case");
  assert.deepEqual(await search("only the text"), [], "the text is not searched");
  assert.equal((await find({ q: "0%" })).total, 2, "a search in the page's address does nothing");
  const single = await find({}, 25, "0%", b);
  assert.deepEqual([single.rows.map((m) => m.id), single.total], [[b], 1], "the id comes first");
  assert.deepEqual(
    (await find({ topic: "application" })).rows.map((m) => m.id),
    [b],
  );
  const second = await find({ page: "2" }, 1);
  assert.deepEqual([second.rows[0].id, second.total], [a, 2]);
  assert.equal((await find({ topic: "application" }, 25, "0%")).total, 0, "both together");

  await markMessage(a, true);
  assert.deepEqual(
    (await find({ view: "unread" })).rows.map((m) => m.id),
    [b],
  );
  await markMessage(a, false);
  assert.equal(await countUnread(), 2);

  // What the agents and the overview are told: numbers by day and topic, without the job applications.
  const { enquiries } = await import("@/lib/server/growth/store/enquiries");
  const { q } = await import("@/lib/server/growth/db");
  const c = await addMessage({
    name: "C",
    email: "c@c.example",
    topic: "request",
    details: [],
    message: "engineers",
  });
  await q("update contact_messages set created_at = '2026-03-09T21:00:00Z' where id = $1", [a]);
  assert.deepEqual(
    (await enquiries(new Date("2026-03-01"), new Date(Date.now() + 1000), "Asia/Tbilisi")).map(
      (e) => [e.topic, e.n],
    ),
    [
      ["project", 1],
      ["request", 1],
    ],
  );
  assert.deepEqual(
    await enquiries(new Date("2026-03-09"), new Date("2026-03-10"), "Asia/Tbilisi"),
    [{ day: "2026-03-10", topic: "project", n: 1 }],
    "the day is the owners' own",
  );
  await removeMessage(c);

  await removeMessage(b);
  assert.equal(await getCv(b), null);
  await assert.rejects(removeMessage(b), /deleted already/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Overview and the frame

test("the frame's state counts what waits and never throws", async () => {
  const { panelState } = await import("@/lib/server/growth/admin/shell");
  const { q } = await import("@/lib/server/growth/db");
  await q(
    `insert into growth.lessons (agent, scope, lesson, evidence, confidence, status)
     values ('scout', 'x', 'y', 'z', 0.5, 'proposed')`,
  );
  const state = await panelState();
  assert.deepEqual([state.database, state.growth], ["ok", "ok"]);
  assert.equal(state.demo, false);
  assert.equal(state.sendingMode, "off");
  assert.equal(state.waiting.learning, 1);
  assert.equal(state.waiting.messages, 1);

  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  assert.equal((await panelState()).database, "missing");
  process.env.DATABASE_URL = url;
});

test("a proposed experiment waits on Overview and in the menu like a lesson", async () => {
  const { needsFrom } = await import("@/lib/server/growth/admin/overview");
  const { panelState } = await import("@/lib/server/growth/admin/shell");
  const { pending } = await import("@/lib/server/growth/store/metrics");
  const { q } = await import("@/lib/server/growth/db");
  const before = (await panelState()).waiting.learning!;
  await q(
    `insert into growth.experiments (name, hypothesis, status)
     values ('Fact or problem first', 'h', 'proposed')`,
  );
  try {
    assert.equal((await panelState()).waiting.learning, before + 1);
    const none = { ...(await pending()), lessons: 0, playbooks: 0, failedRuns: 0, messages: 0 };
    const learning = (p: Parameters<typeof needsFrom>[0]) =>
      needsFrom(p).find((n) => n.key === "learning")!;
    assert.deepEqual(
      [learning(none).count, learning(none).href],
      [1, "/admin/learning?view=experiments"],
    );
    assert.equal(learning(none).label, "Lessons, playbooks and experiments to decide");
    // The first tab that has something waiting.
    assert.equal(learning({ ...none, playbooks: 1 }).href, "/admin/learning?view=playbooks");
    assert.equal(learning({ ...none, lessons: 1, playbooks: 1 }).count, 3);
    assert.equal(learning({ ...none, lessons: 1 }).href, "/admin/learning");
  } finally {
    await q(`delete from growth.experiments`);
  }
});

test("a mailbox in trouble on both sides is counted once, and the hint names both", async () => {
  const { needsFrom } = await import("@/lib/server/growth/admin/overview");
  const { pending } = await import("@/lib/server/growth/store/metrics");
  const waiting = await pending();
  type Trouble = NonNullable<Parameters<typeof needsFrom>[0]["mailboxes"]>;
  const need = (mailboxes: Trouble) =>
    needsFrom({ ...waiting, failedRuns: 0, messages: 0, mailboxes }).find(
      (n) => n.key === "mailboxes",
    )!;
  const send = { address: "a@out.example", side: "send", reason: "535 sign-in failed." } as const;
  const read = {
    address: "a@out.example",
    side: "read",
    reason: "The connection timed out",
  } as const;
  const other = { address: "b@out.example", side: "read", reason: "No such folder" } as const;

  assert.equal(need([send, read, other]).count, 2);
  // It leads to the page whose banners name them.
  assert.equal(need([send, read, other]).href, "/admin/outreach");
  assert.equal(
    need([send, read, other]).hint,
    "a@out.example cannot send: 535 sign-in failed; cannot be read: The connection timed out",
  );
  assert.equal(need([other]).hint, "b@out.example cannot be read: No such folder");
  // A long reason is cut, and the second is still there.
  const long = need([{ ...send, reason: "x".repeat(400) }, read]).hint;
  assert.ok(long.length < 220, long);
  assert.ok(long.endsWith("…; cannot be read: The connection timed out"), long);
});

test("the period before ends at the same time of day", async () => {
  const { periods } = await import("@/lib/server/growth/admin/overview");
  const p = await periods(7, "Asia/Tbilisi", new Date("2026-12-24T06:00:00Z"));
  assert.equal(
    p.from.toISOString(),
    "2026-12-17T20:00:00.000Z",
    "midnight of 18 December in Tbilisi",
  );
  assert.equal(p.beforeFrom.toISOString(), "2026-12-10T20:00:00.000Z");
  assert.equal(p.beforeTo.toISOString(), "2026-12-17T06:00:00.000Z");
});

test("the overview works on an empty database and counts what happened", async () => {
  const { overview } = await import("@/lib/server/growth/admin/overview");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { q } = await import("@/lib/server/growth/db");
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const settings = await getSettings();
  const empty = await overview(settings, 7);
  assert.deepEqual(
    empty.needs.map((n) => n.key),
    ["scheduler", "messages", "learning"],
    "a scheduler that has never called is not nothing",
  );
  assert.equal(empty.daily.length, 7);
  assert.equal(empty.tickLate, true);
  assert.equal(empty.report, null);
  assert.equal(empty.agents.length, 6);

  const { company } = await upsertCompany({
    name: "Example",
    domain: "example.com",
    country: "US",
  });
  const { contact } = await upsertContact({ company_id: company.id, email: "info@example.com" });
  await q(
    `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, sent_at, transport)
     values ($1, $2, 'out', 'sequence', 's', 'b', 'sent', now(), 'dry_run'),
            ($1, $2, 'out', 'sequence', 's', 'b', 'failed', null, null)`,
    [contact.id, company.id],
  );
  await q(
    `insert into growth.runs (agent, kind, trigger, status, cost_usd) values ('scout', 'prospect', 'manual', 'error', 0.5)`,
  );
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  await logEvent("email.sent", "Email 1", {
    agent: "outreach",
    refType: "contact",
    refId: contact.id,
  });

  const full = await overview(settings, 7);
  assert.deepEqual(
    full.needs.map((n) => n.key),
    ["scheduler", "messages", "learning", "failed", "runs"],
  );
  assert.deepEqual([full.now.sent, full.rehearsed, full.now.companies], [1, 1, 1]);
  assert.equal(full.daily.at(-1)!.sent, 1, "the chart and the tile count the same days");
  assert.equal(full.agents[0].last?.status, "error");
  assert.equal(
    full.activity[0].href,
    `/admin/pipeline/${company.id}`,
    "a person's event leads to the company",
  );
});
