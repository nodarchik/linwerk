import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimProblems,
  connectionNoteProblems,
  lintBlog,
  lintEmail,
  lintLinkedIn,
  priceProblems,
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

test("a figure is excused only by the same whole figure of the same kind", () => {
  const context =
    "Raised $20M in 2026 and 20 million users since. Grew 20% to 120 staff on 20 November 2026 and November 20, 2026. Runs 24/7 on K20 nodes, 1,200 customers.";
  for (const sentence of [
    "We are 20 engineers.",
    "We have 24 engineers.",
    "We serve 20k customers.",
  ]) {
    assert.notDeepEqual(claimProblems(sentence, sheet, context), [], sentence);
  }
  // "junior" and "markets" are not months.
  assert.deepEqual(
    claimProblems("Your 12 engineers.", sheet, "It has 12 junior engineers in 9 markets."),
    [],
  );
  for (const sentence of [
    "With 120 engineers and 20% growth, hiring is hard.",
    "Your 1200 customers rely on it.",
    "Your 1.2k customers rely on it.",
  ]) {
    assert.deepEqual(claimProblems(sentence, sheet, context), [], sentence);
  }
});

test("a price or a rate in an email is blocked unless the fact sheet has it", () => {
  for (const price of [
    "It is $40 per hour.",
    "It is 40 an hour.",
    "That is €450 per engineer per day.",
    "From 6,500 EUR/month.",
    "Our day rate is 450.",
    "An audit costs £3,000.",
    "A build starts at USD 20k.",
    "Expect 1,500 dollars.",
  ]) {
    assert.match(blocks({ body: body(price) }), /is a price or an amount/, price);
    assert.match(blocks({ body: body(price), step: null }), /is a price or an amount/, price);
  }
  for (const fine of [
    "We work 8 hours a day.",
    "The warranty runs for 90 days.",
    "CVs arrive in 2 business days.",
    "Support is there 24 hours a day.",
  ]) {
    assert.equal(blocks({ body: body(fine) }), "", fine);
  }
  for (const claim of [...sheet.approvedClaims, ...sheet.offers.map((o) => o.pitch)])
    assert.deepEqual(priceProblems(claim, sheet), [], claim);
  const priced = {
    ...sheet,
    approvedClaims: ["A code audit costs $3,000. Engineers cost $40 per hour."],
  };
  assert.deepEqual(priceProblems("A code audit costs $3,000.", priced), []);
  assert.deepEqual(priceProblems("That is $40 per hour.", priced), []);
  assert.notDeepEqual(priceProblems("That is $40 per day.", priced), []);
  assert.notDeepEqual(priceProblems("That is $3,000 per month.", priced), []);
  assert.notDeepEqual(priceProblems("That is $300.", priced), []);
});

test("an amount from their research may be quoted back, but not as a price of ours", () => {
  const context = "Raised $20M in a Series A. Has 40 engineers.";
  for (const theirs of ["I read that you raised $20M.", "The 20 million dollars you raised."])
    assert.equal(blocks({ body: body(theirs), context }), "", theirs);
  for (const wrong of [
    "I read that you raised $30M.",
    "I read that you raised €20M.",
    "It would be $40.",
    "We charge $20M.",
  ]) {
    assert.match(blocks({ body: body(wrong), context }), /price or an amount/, wrong);
  }
});

test("a LinkedIn note is a request to connect and carries no pitch, price or link", () => {
  const problems = (note: string, context = "") => connectionNoteProblems(note, sheet, context);
  for (const plain of [
    "Hello Test, I read that four backend roles are open during your platform move. I run an engineering company and would like to connect.",
    "Hello Test, I saw the talk on evaluating assistants. I lead a software engineering company in Tbilisi and work on the same questions. It would be good to be connected.",
    "Hello Test, I run a software company and am interested in how teams test assistants. I would like to connect.",
  ]) {
    assert.deepEqual(problems(plain), [], plain);
  }
  assert.deepEqual(problems("I read about your $20M round. Let us connect.", "Raised $20M."), []);
  for (const pitch of [
    "We offer senior engineers.",
    "We can help you ship faster.",
    "Linwerk provides engineers.",
    "Happy to tell you about our services.",
    "Our senior engineers join within weeks.",
    "Each starts with a risk-free trial.",
    "There is no recruitment fee.",
    "Could we have a quick call?",
    "Let us schedule a meeting.",
    "If you need engineers, write to me.",
    "Would extra engineers be welcome?",
    "We do white-label work.",
    "Would you be interested in a second team?",
  ]) {
    assert.match(problems(pitch).join(), /as a pitch/, pitch);
  }
  for (const link of [
    "https://a.example",
    "www.a.example",
    "a.example/x",
    "linwerk.com",
    "me@a.example",
  ])
    assert.match(problems(`I am at ${link}`).join(), /A link or an address/, link);
  // An approved price is still a price.
  const priced = { ...sheet, approvedClaims: ["Engineers at $40 per hour."] };
  assert.match(connectionNoteProblems("At $40 per hour.", priced).join(), /states no price/);
  assert.match(problems("x".repeat(301)).join(), /cuts a note at 300/);
  assert.match(problems(" ").join(), /empty/);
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
  assert.deepEqual(of("The same survey puts a contractor at $90 per hour."), []);
  for (const sentence of [
    "We have 300 engineers.",
    "Our 40 engineers have done this.",
    "Linwerk has delivered 120 projects.",
    "Choose a partner with 150+ specialists.",
    "We are ISO 27001 certified.",
    "We hold SOC 2.",
    "We are an AWS partner.",
    "Our rate is $40 per hour.",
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
