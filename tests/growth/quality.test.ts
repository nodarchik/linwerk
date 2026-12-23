import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimProblems,
  lintBlog,
  lintEmail,
  lintLinkedIn,
  type BlogDraft,
  type EmailDraft,
} from "@/lib/growth/quality";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";

const sheet = DEFAULT_SETTINGS.facts;

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}x`).join(" ");

const draft = (over: Partial<EmailDraft> = {}): EmailDraft => ({
  subject: "Your open platform roles",
  body: `Hi Test,\n\n${words(60)}\n\nWould a short call next week be useful?`,
  step: 0,
  firstName: "Test",
  senderName: "Nika Sender",
  context: "",
  ...over,
});

const blocks = (over: Partial<EmailDraft>) => lintEmail(draft(over), sheet).blocks.join(" | ");
const body = (sentence: string) => `Hi Test,\n\n${words(40)}\n\n${sentence}`;

test("a clean first email passes", () => {
  assert.deepEqual(lintEmail(draft(), sheet), { blocks: [], warnings: [] });
});

test("word limits depend on which email it is", () => {
  assert.match(blocks({ body: words(151) }), /at most 150/);
  assert.equal(blocks({ body: words(150) }), "");
  assert.match(lintEmail(draft({ body: words(130) }), sheet).warnings.join(), /under 120/);
  assert.match(blocks({ body: words(20) }), /too short/);
  assert.match(blocks({ body: words(111), step: 1 }), /follow-up is at most 110/);
  assert.equal(blocks({ body: words(10), step: 2 }), "");
  assert.equal(blocks({ body: words(300), step: null }), "");
  assert.match(
    lintEmail(draft({ body: words(300), step: null }), sheet).warnings.join(),
    /rarely read/,
  );
});

test("deceptive and spammy subjects are blocked", () => {
  assert.match(blocks({ subject: "Re: your roles" }), /pretend to be a reply/);
  assert.match(blocks({ subject: "Fwd: your roles" }), /pretend/);
  assert.equal(blocks({ subject: "Re: your roles", step: 1 }), "");
  for (const subject of [
    "100% senior engineers",
    "Free audit!!",
    "Act now",
    "Last chance to hire",
  ]) {
    assert.match(blocks({ subject }), /spam/, subject);
  }
  assert.match(blocks({ subject: "YOUR OPEN ROLES" }), /capitals/);
});

test("HTML, placeholders, extra links, shorteners and tracking are blocked", () => {
  assert.match(blocks({ body: body("See <b>this</b>.") }), /HTML/);
  for (const hole of [
    "{{first_name}}",
    "[Company]",
    "[Your Name]",
    "{first_name}",
    "{company}",
    "TODO",
    "[signal]",
  ]) {
    assert.match(blocks({ body: body(`About ${hole}.`) }), /placeholder/, hole);
  }
  // Ordinary words that only look like a writer's notes.
  assert.equal(blocks({ body: body("We could insert a person into your todo app team.") }), "");
  assert.match(blocks({ body: body("https://a.example and www.b.example") }), /2 links/);
  assert.equal(blocks({ body: body("Details: https://www.a.example/audit") }), "");
  assert.match(blocks({ body: body("https://bit.ly/abc") }), /shortener/);
  assert.match(blocks({ body: body("https://a.example/?utm_source=mail") }), /Tracking/);
  assert.match(blocks({ body: body("https://a.example/?x=1&fbclid=abc") }), /Tracking/);
});

test("the greeting has to name the person on record", () => {
  const greet = (line: string, firstName: string | null = "Test") =>
    blocks({ body: `${line}\n\n${words(40)}`, firstName });
  assert.match(greet("Hi Other,"), /first name is "Test"/);
  assert.match(greet("Dear Other,"), /Greets "Other"/);
  assert.match(greet("Hi, Other,"), /Greets "Other"/);
  assert.match(greet("Hi Test,", null), /shared mailbox/);
  for (const ok of [
    "Hi Test,",
    "Hello Test",
    "Hi, Test,",
    "Hi there,",
    "Hi, noticed you are hiring.",
  ]) {
    assert.equal(greet(ok), "", ok);
  }
  assert.equal(greet("Hi Jean Pierre,", "Jean Pierre"), "");
  assert.equal(greet("Hello Example team,", null), "");
  // A contact's own name is not the client of the same name.
  assert.equal(greet("Hi Tiffany,", "Tiffany"), "");
  assert.match(blocks({ body: body("We built this for Tiffany.") }), /client name/);
});

test("claims that are not on the approved list are flagged", () => {
  const unapproved = [
    "We have 150 engineers.",
    "We have 150+ specialists.",
    "Our 40 senior software engineers can help.",
    "A 150-person team stands behind it.",
    "We are a team of 90.",
    "We have 10 years of experience.",
    "We bring 12+ years of engineering experience.",
    "Founded in 2015.",
    "Building software since 2012.",
    "We are ISO 27001 certified.",
    "We hold SOC 2 Type II.",
    "We did this for Sephora.",
    "95% of clients stay.",
    "95 percent of clients stay.",
    "We are an AWS Advanced Tier partner.",
    "We are a Microsoft Gold Partner.",
    "We are #1 in the region.",
    "An award-winning agency.",
  ];
  for (const sentence of unapproved)
    assert.notDeepEqual(claimProblems(sentence, sheet), [], sentence);
});

test("approved statements pass, and only as whole figures", () => {
  for (const claim of sheet.approvedClaims)
    assert.deepEqual(claimProblems(claim, sheet), [], claim);
  const with150 = { ...sheet, approvedClaims: ["We have 150 engineers and keep 95% of clients."] };
  assert.deepEqual(claimProblems("We have 150 engineers.", with150), []);
  assert.notDeepEqual(claimProblems("We have 50 engineers.", with150), []);
  assert.notDeepEqual(claimProblems("We keep 5% of clients.", with150), []);
});

test("the recipient's own figures are theirs, but their record does not excuse our claims", () => {
  const context = JSON.stringify({
    summary: "Raised 40M, has 12 engineers and grew revenue 30%.",
    signals: [
      { detail: "6 engineering roles open", date: "2026-11-15", url: "https://acme.example/p/99" },
    ],
  });
  assert.deepEqual(
    claimProblems("With 12 engineers and 30% growth, the next hires matter.", sheet, context),
    [],
  );
  // Digits inside a date, a link or another number are not figures of theirs.
  for (const sentence of [
    "We have 20 engineers.",
    "We have 11 clients.",
    "We have 99 developers.",
  ]) {
    assert.notDeepEqual(claimProblems(sentence, sheet, context), [], sentence);
  }
  // Their count of roles is not a percentage.
  assert.notDeepEqual(claimProblems("We cut costs by 6%.", sheet, context), []);
  // Badges and names are never figures.
  assert.notDeepEqual(claimProblems("We are SOC 2 certified.", sheet, context + " 2 SOC 2"), []);
  assert.notDeepEqual(
    claimProblems("We are ISO 27001 certified.", sheet, "They require ISO 27001."),
    [],
  );
});

test("forbidden words are caught with their plurals and hyphens", () => {
  for (const s of [
    "We guarantee it.",
    "Our guarantees.",
    "A best-in-class team.",
    "World-class people.",
    "Ninjas.",
  ]) {
    assert.match(claimProblems(s, sheet).join(), /not to use/, s);
  }
  assert.deepEqual(claimProblems("The ninjaesque style.", sheet), []);
});

const article = (over: Partial<BlogDraft> = {}): BlogDraft => ({
  title: "What a trial period should prove",
  slug: "what-a-trial-should-prove",
  summary:
    "How to use the first two weeks with a new engineer to learn whether the arrangement will work.",
  body: [{ h: "The first week" }, words(400), { list: [words(100), words(120)] }],
  sources: [
    { title: "One", url: "https://one.example/a" },
    { title: "Two", url: "https://two.example/b" },
  ],
  ...over,
});

test("a sound article passes and its limits are enforced", () => {
  assert.deepEqual(lintBlog(article(), sheet), { blocks: [], warnings: [] });
  const bad = lintBlog(
    article({
      title: "x".repeat(81),
      slug: "Not A Slug",
      summary: "Short [Company].",
      body: [words(100)],
      sources: [{ title: "Old", url: "http://one.example" }],
    }),
    sheet,
  ).blocks.join(" | ");
  for (const what of [
    /under 80/,
    /slug/,
    /summary is/,
    /at least 600/,
    /No headings/,
    /https link/,
    /placeholder/,
  ]) {
    assert.match(bad, what);
  }
});

test("an article may quote market figures but not claim unconfirmed ones about us", () => {
  const of = (sentence: string) =>
    lintBlog(article({ body: [{ h: "H" }, words(600), sentence] }), sheet).blocks;
  assert.deepEqual(of("A survey found 40% of teams of 10 engineers miss dates."), []);
  for (const sentence of [
    "We have 300 engineers.",
    "Our 40 engineers have done this.",
    "Linwerk has delivered 120 projects.",
    "Choose a partner with 150+ specialists.",
    "We are ISO 27001 certified.",
    "We hold SOC 2.",
    "We are an AWS partner.",
  ]) {
    assert.notDeepEqual(of(sentence), [], sentence);
  }
});

test("LinkedIn posts have limits and the same claim check", () => {
  const post = (extra: string, n = 40) => lintLinkedIn(`${words(n)}\n\n${extra}`, sheet);
  assert.deepEqual(post("That is the point.").blocks, []);
  assert.match(lintLinkedIn("Too short.", sheet).blocks.join(), /too short/);
  assert.match(post("", 500).blocks.join(), /limit is 3,000/);
  assert.match(post("#one #two #three #four").blocks.join(), /4 hashtags/);
  assert.deepEqual(post("Lesson #2 of #3: #one #two #three").blocks, []);
  assert.match(post("https://a.example https://b.example").blocks.join(), /More than one link/);
  assert.match(post("www.a.example/?utm_source=li").blocks.join(), /Tracking/);
  assert.match(post("Ask [Name].").blocks.join(), /placeholder/);
  for (const claim of ["We have 150 engineers.", "We are SOC 2 certified.", "Founded in 2021."]) {
    assert.notDeepEqual(post(claim).blocks, [], claim);
  }
  assert.deepEqual(post("Teams that review code ship 20% fewer defects.").blocks, []);
});
