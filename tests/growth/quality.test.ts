import assert from "node:assert/strict";
import { test } from "node:test";
import { fold } from "@/lib/growth/fold";
import {
  articleWords,
  claimOf,
  claimProblems,
  connectionNoteProblems,
  echoesOf,
  foreignHosts,
  isEchoable,
  isGreeting,
  linkHosts,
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
    "[erased]",
  ]) {
    assert.match(blocks({ body: body(`About ${hole}.`) }), /placeholder/, hole);
  }
  // Ordinary words that only look like a writer's notes.
  assert.equal(blocks({ body: body("We could insert a person into your todo app team.") }), "");
  assert.match(blocks({ body: body("https://a.example and www.b.example") }), /2 links/);
  const sites = ["https://a.example"];
  assert.equal(blocks({ body: body("Details: https://www.a.example/audit"), sites }), "");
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

test("a figure from a page they or anybody else published is no figure of ours", () => {
  const context =
    "A senior engineer costs €5,000 a month. A depot fit-out came to €9,000. They employ 40 engineers. Delivery times fell by 30%. 95% of parcels arrive on time. They raised $20 million in May.";
  for (const ours of [
    "A senior engineer from us is yours for €5,000 a month.",
    "A senior engineer is yours for €5,000 a month.",
    "You can have a senior engineer for €5,000 a month.",
    "Two engineers from us come to €9,000 in total.",
    "The whole audit is yours for €9,000.",
    "We offer the audit for €9,000 in total.",
    "For €9,000 in total, we write the report.",
    "There is a bench of 40 engineers behind this.",
    "There is a bench of 40 engineers behind this offer, and Linwerk picks two of them for you.",
    "40 engineers in Tbilisi stand ready for work like this at Linwerk.",
    "40 engineers from us could join your team.",
    "You could have 40 engineers from us.",
    "We can give you 40 engineers.",
    "40 engineers is what we have.",
    "40 engineers on our side know this work.",
    "Our 40 engineers are ready.",
    "95% of projects done by Linwerk end on time.",
    "Teams that bring in outside engineers ship 30% faster.",
  ])
    assert.notEqual(blocks({ body: body(ours), context }), "", ours);
  for (const theirs of [
    "You raised $20 million in May, and we suppose hiring is next.",
    "We read about the $20 million round you raised.",
    "We read that you raised $20 million.",
    "We read that you employ 40 engineers.",
    "We have read that you employ 40 engineers.",
    "Your 40 engineers would keep the planner, with help from us.",
    "With 40 engineers in Leeds, we imagine that hiring is slow.",
    "With your 40 engineers in Leeds, we suppose that hiring is slow.",
    "Your team of 40 engineers has a new depot to cover.",
    "The depot in Leeds came to €9,000, as I read on your site.",
    "I saw that 95% of parcels arrive on time.",
  ])
    assert.equal(blocks({ body: body(theirs), context }), "", theirs);
});

test("a figure that only research has passes only where it is plainly said of the reader", () => {
  const research =
    "The audit costs EUR 9,000. We are 40 engineers strong. They raised $20 million in May. Delivery times fell by 30%. 20 years of experience. Running since 2018.";
  const context = { record: "Sells route planning.", research };
  const companyName = "Sample Works Ltd";
  const check = (sentence: string) => blocks({ body: body(sentence), context, companyName });
  for (const ours of [
    "An audit of the old planner is EUR 9,000, and your team keeps the report.",
    "Next to that, 40 engineers are ready to join your team.",
    "You would pay EUR 9,000 for the audit.",
    "The audit would come to EUR 9,000.",
    "Your audit is EUR 9,000.",
    "Your investment of EUR 9,000 covers the audit.",
    "An investment of EUR 9,000 gets you the whole report.",
    "If you spent EUR 9,000, you had the whole report.",
    "The audit is EUR 9,000 for Sample Works.",
    "Backed by $20 million in funding, the team can start on your planner.",
    "You could draw on 40 engineers in Tbilisi.",
    "There is a team of 40 engineers here.",
    "You have 40 engineers on call.",
    "You have a bench of 40 engineers.",
    "With us, you have 40 engineers.",
    "You have access to 40 engineers.",
    "Your dedicated team of 40 engineers starts in May.",
    "Meet your 40 engineers.",
    "That means you have 40 engineers.",
    "Your 40 engineers are ready to start.",
    "Your 40 engineers would join from Tbilisi.",
    "We can give you the 40 engineers you have wanted.",
    "40 engineers for Sample Works can start in May.",
    "Your costs would have dropped by 30%.",
    "Teams with outside engineers ship 30% faster.",
    "You are 30% faster with outside engineers.",
    "The people behind this have 20 years of experience.",
    "The bench has worked together since 2018.",
  ])
    assert.notEqual(check(ours), "", ours);
  for (const theirs of [
    "You raised $20 million in May, and we suppose hiring is next.",
    "I read about your $20 million round.",
    "We read about the $20 million round you raised.",
    "I read about the $20 million round in May.",
    "Sample Works raised $20 million in May.",
    "Sample Works Ltd closed a $20 million round in May.",
    "Your 40 engineers would keep the planner.",
    "With your 40 engineers in Leeds, we suppose that hiring is slow.",
    "Your team of 40 engineers has a new depot to cover.",
    "We read that you have 40 engineers.",
    "You employ about 40 engineers.",
    "You now have a team of 40 engineers.",
    "Sample Works has 40 engineers.",
    "The 40 engineers at Sample Works have a new depot to cover.",
    "We can help the 40 engineers you have.",
    "Your site says that you employ 40 engineers.",
    "Your delivery times fell by 30%.",
    "You have run depots since 2018.",
    "Your 20 years of experience show.",
  ])
    assert.equal(check(theirs), "", theirs);
  // Broken into lines by a mail program.
  assert.equal(check("We have read with interest that you raised\n$20 million in May."), "");
  assert.equal(check("We have read with interest that you now have\n40 engineers in Leeds."), "");
  // On the company's own record the older, wider rule goes on.
  const record = { record: research, research: "" };
  assert.equal(
    blocks({ body: body("With 40 engineers in Leeds, hiring is slow."), context: record }),
    "",
  );
  assert.equal(
    blocks({ body: body("We can help the 40 engineers you have."), context: record }),
    "",
  );
  // A note takes no amount but theirs either.
  const note = (text: string) => connectionNoteProblems(text, sheet, context, companyName);
  assert.deepEqual(
    note("Hello Test, I read that Sample Works raised $20 million. I would like to connect."),
    [],
  );
  assert.notDeepEqual(note("Hello Test, an audit is EUR 9,000. I would like to connect."), []);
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
    "We have world class engineers.",
    "Our trial is risk free.",
    "Ninjas.",
  ]) {
    assert.match(claimProblems(s, sheet).join(), /not to use/, s);
  }
  assert.deepEqual(claimProblems("The ninjaesque style.", sheet), []);
});

test("the withdrawn wording about lock-in is refused, and the verb is not", () => {
  for (const s of ["There is no lock-in.", "No vendor lock-in with us.", "No lock-ins, ever."])
    assert.deepEqual(claimProblems(s, sheet), ['"lock-in" is on the list of words not to use'], s);
  assert.deepEqual(claimProblems("You can lock in the date by Friday.", sheet), []);
});

test("the withdrawn trial wording and either spelling of a client's name are refused in an email", () => {
  const refused = (sentence: string) => blocks({ body: body(sentence), step: null });
  assert.match(
    refused("Each engineer starts with a risk-free trial."),
    /"risk free" is on the list/,
  );
  assert.match(
    refused("We have built shops like the one of Bvlgari."),
    /"bvlgari" is a client name/i,
  );
  assert.match(refused("Bulgari is a name you may know."), /"bulgari" is a client name/i);
  assert.equal(refused("Each engineer starts with a trial period."), "");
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

// ---------------------------------------------------------------------------------------------------------------------
// Claims in other words

const about = (sentence: string) => [
  ...claimProblems(sentence, sheet),
  ...priceProblems(sentence, sheet),
];

test("figures in words, common claims and names are caught when they are said about us", () => {
  const unapproved = `We are ISO-certified.
Certified to ISO standards.
We won a Webby award last year.
We were shortlisted for an award.
We are listed on Awwwards.
The Manifest named us a top company.
We are an award winner on DesignRush.
Our clients include Heineken and Philips.
We have worked with Revolut.
We built the platform for Heineken.
We have forty engineers and a hundred clients.
We are a team of forty engineers.
We employ two hundred people.
We have 150 engineers, a hundred of them senior.
Two Go engineers are free and could start on Monday.
Ninety-five percent of our clients stay.
We have been in business for five years.
We have shipped software for over ten years.
We comply with GDPR and HIPAA.
We are partners of AWS and Google Cloud.
Linwerk is a certified agency.
We have an office in Berlin.
We are based in Berlin.
It costs forty dollars an hour.
Our rate is forty-five dollars an hour.
It is forty euros an hour.
Among our clients are Heineken and Philips.
Heineken is one of our clients.
Clients of ours include Heineken.
Our ISO certificate is available on request.
Our Berlin office is open.
We have been doing this for a decade.
We could offer forty engineers.
We would bring two hundred engineers.
We have two engineers in Kutaisi.`.split("\n");
  for (const sentence of unapproved) {
    assert.notDeepEqual(about(sentence), [], sentence);
    assert.notEqual(blocks({ body: body(sentence), step: null }), "", sentence);
  }
});

test("what is approved, ordinary or said about them is not taken for a claim", () => {
  const fine = `We work with React and Next.js every day.
We work with CTOs who are short of people.
We work with European product teams.
We are based in Tbilisi.
I read that you have two hundred engineers.
We read that you hired forty engineers.
Your GDPR compliance programme was announced.
I saw that you won a Webby award.
A team of two engineers can do this in a month.
We can send matched CVs within two business days.
We work for you, not for an agency.
We built this habit for teams that ship weekly.
We could take on part of the platform move.
Discovery takes one to two weeks.
We write the plan with you in the first two weeks.
We can start in two weeks.
We could place two engineers in the platform team within two weeks.
We would suggest a team of three engineers for this.
We'd start with two senior developers.`.split("\n");
  for (const sentence of fine) assert.deepEqual(about(sentence), [], sentence);
});

test("no default text about Linwerk trips the check: offers, approved claims and angles", () => {
  const own = [
    sheet.oneLiner,
    ...sheet.approvedClaims,
    ...sheet.offers.flatMap((o) => [o.name, o.pitch]),
    ...DEFAULT_SETTINGS.segments.map((s) => s.angle),
    sheet.stack.join(", "),
  ];
  for (const text of own) assert.deepEqual(about(text), [], text);
  // As the one sentence of an answer that gives the facts, with nothing about the reader on record.
  for (const text of [...sheet.approvedClaims, ...sheet.offers.map((o) => o.pitch)])
    assert.equal(blocks({ body: body(text), step: null }), "", text);
});

test("their record excuses a figure said about them, not one said about us", () => {
  const context = "It has forty engineers and 200 clients.";
  assert.deepEqual(claimProblems("You have forty engineers.", sheet, context), []);
  assert.deepEqual(claimProblems("Your 200 clients rely on it.", sheet, context), []);
  assert.notDeepEqual(claimProblems("We have forty engineers.", sheet, context), []);
  assert.notDeepEqual(claimProblems("We have 200 clients.", sheet, context), []);
});

test("an article may give advice with small numbers in words, but no such figure about us", () => {
  const of = (sentence: string) =>
    lintBlog(article({ body: [{ h: "H" }, words(600), sentence] }), sheet).blocks;
  assert.deepEqual(of("A team of six engineers needs one lead and two reviewers."), []);
  assert.deepEqual(of("Expect three projects to slip in the first year."), []);
  assert.notDeepEqual(of("We have forty engineers."), []);
  assert.notDeepEqual(of("Our clients include Heineken."), []);
});

const THEIR_RECORD = `SOC 2 Type II report published in 2026. SOC 2 certified, ISO 13485 certified. AWS Advanced Partner,
Google Cloud partner since 2019. Award-winning agency, trusted by 2,000 schools. Sold at Sephora. Listed on Clutch.
Chain of urgent care clinics with free delivery. Its app is free for patients, with a free trial and a free audit.
Cash handling in 22 branches.`;

test("their own certificate, partnership or award may be told to them, with a warning", () => {
  for (const sentence of [
    "As an ISO 13485 certified company you will want outside engineers to follow your process.",
    "You got your SOC 2 report this year, and I see five open platform roles.",
    "I read that you are SOC 2 certified.",
    "Your SOC 2 audit is over, so the platform work can go on.",
    "Your site says you are an AWS Advanced Partner with a waiting list for migrations.",
    "You have been a Google Cloud partner since 2019, so the people are the problem.",
    "You are an award-winning agency, so clients expect a lot.",
    "Your site says you are trusted by 2,000 schools.",
    "I read that your serum is now sold at Sephora.",
    "Your reviews on Clutch praise the speed of your team.",
  ]) {
    const {
      blocks: refused,
      warnings,
      needsReview,
    } = lintEmail(draft({ body: body(sentence), context: THEIR_RECORD }), sheet);
    assert.deepEqual(refused, [], sentence);
    assert.ok(
      warnings.some(
        (w) =>
          w.includes(sentence) && /check there that they hold it, .*of them and not of us/.test(w),
      ),
      `a person is shown the sentence: ${warnings.join("; ")}`,
    );
    assert.equal(needsReview, true, "no agent sends it unread");
    assert.notEqual(blocks({ body: body(sentence) }), "", `not on their record: ${sentence}`);
  }
  for (const sentence of [
    "We are SOC 2 certified.",
    "Our award-winning team could join yours.",
    "You are SOC 2 certified, and so are we.",
    "Like you, Linwerk is SOC 2 certified.",
    "Your SOC 2 report is out, and our SOC 2 report is as well.",
    "Your team gets SOC 2 certified engineers.",
    "You get an award-winning team.",
    "Meet your award-winning engineering partner.",
    "Your award-winning partner for migrations writes to you.",
    "Your AWS Advanced Partner in Tbilisi has time in January.",
    "You have access to SOC 2 certified engineers.",
    "As a SOC 2 certified company, your data is safe.",
    "As an award-winning agency, you can rely on the result.",
    "Work with an AWS Advanced Partner on your migration.",
    "The engineers are SOC 2 certified, which suits you.",
    "An award-winning team is ready for your project.",
    "You know Sephora, a client of many years.",
    "You will find the team on Clutch.",
    "Your competitors work with a team trusted by 2,000 schools.",
    "You are SOC 2 certified. We are SOC 2 certified.",
    // The same said of us in the next breath, without a word that names us.
    "You are SOC 2 certified. So are we.",
    "You are SOC 2 certified. The engineers are as well.",
    "You are SOC 2 certified. That makes two of us.",
    "You are an AWS Advanced Partner. Same here.",
    "You are an award-winning agency, and the engineers have won the same prize.",
    "You are SOC 2 certified and the engineers from Tbilisi are too.",
    "Your SOC 2 report has a twin in Tbilisi.",
    "The engineers joining you are SOC 2 certified.",
    "The team can send you a SOC 2 report.",
    "Your new supplier is listed on Clutch.",
    "The team holds it too. You are SOC 2 certified.",
  ])
    assert.notEqual(blocks({ body: body(sentence), context: THEIR_RECORD }), "", sentence);
  for (const context of [
    "The company is not SOC 2 certified yet.",
    "No SOC 2 yet; working towards SOC 2 in 2027.",
  ])
    assert.notEqual(
      blocks({ body: body("You are SOC 2 certified."), context }),
      "",
      "the record says the opposite",
    );
  assert.equal(lintEmail(draft({}), sheet).needsReview, undefined, "the ordinary email");
});

test("a word of advertising in the subject is theirs only as their record has it", () => {
  const context = THEIR_RECORD;
  for (const subject of [
    "Booking at your urgent care clinics",
    "Free delivery and your cut-off",
    "Cash handling in 22 branches",
  ]) {
    assert.equal(blocks({ subject, context }), "", subject);
    assert.match(blocks({ subject }), /read as spam/, subject);
  }
  for (const subject of [
    "Urgent: your open roles",
    "Free engineers for your clinics",
    "Urgent care is free this week",
    // Next to a small word, or in front of what we would have to give, it is an offer whatever the record says.
    "Free for your clinics",
    "Free trial for your clinics",
    "Free audit of the booking system",
    "Two weeks for free",
  ])
    assert.match(blocks({ subject, context }), /read as spam/, subject);
});

test("their own web address may stand in the text, but no link to it", () => {
  const at = (sentence: string) =>
    blocks({ body: body(sentence), companyName: "Larkfield", companySite: "larkfield.example" });
  assert.equal(at("The careers page on larkfield.example lists a platform lead."), "");
  assert.match(at("See https://larkfield.example/careers for the role."), /Links to/);
  assert.match(at("See larkfield.example.evil.example for the role."), /Links to/);
  assert.match(at("See other.example for the role."), /Links to/);
});

test("a claim that is refused with their message on record as well is no echo of it", () => {
  const figure = (ending: string) =>
    `"40 engineers" is a company figure that is not on the approved fact sheet${ending}`;
  const researched = figure("; the research has it, so say what the page says");
  const certificate = '"soc 2" is a certification that is not on the approved fact sheet';
  assert.equal(claimOf(researched), figure(""));
  assert.equal(claimOf("The body is empty"), "The body is empty");
  assert.deepEqual(echoesOf([researched, certificate], [figure("")]), {
    echoed: [],
    rest: [researched, certificate],
  });
  assert.deepEqual(echoesOf([researched, certificate], []), {
    echoed: [figure("")],
    rest: [certificate],
  });
});

test("only figures and percentages may be an echo of their own message", () => {
  const [figure] = claimProblems("You have 40 engineers.", sheet);
  const [share] = claimProblems("You grew 40%.", sheet);
  assert.match(figure, /is a company figure that/);
  assert.match(share, /is a percentage that/);
  assert.ok(isEchoable(figure) && isEchoable(share));
  for (const sentence of ["We are SOC 2 certified.", "Our clients include Nike.", "It is $40."])
    for (const block of about(sentence)) assert.ok(!isEchoable(block), block);
  for (const block of lintEmail(draft({ body: "x https://evil.example/a" }), sheet).blocks)
    assert.ok(!isEchoable(block), block);
});

test("an email to somebody who has not answered is marked when it speaks of a meeting", () => {
  const met = "We met at Web Summit last month.";
  const warnings = (step: number | null) =>
    lintEmail(draft({ body: body(met), step }), sheet).warnings.join();
  assert.match(warnings(0), /earlier meeting/);
  assert.match(warnings(1), /earlier meeting/);
  assert.doesNotMatch(warnings(null), /earlier meeting/);
});

test("a certificate, a partnership and an office may be denied by name, and only by a direct denial", () => {
  const denials =
    `No, we are not ISO 27001 certified, and we do not have an office in Dublin. We work from Tbilisi.
We aren't SOC 2 certified.
We are not yet ISO 27001 certified.
We don’t have an office in Berlin.
We are not based in Berlin.
We are not a Microsoft Gold Partner.
We hold no SOC 2 report and have no ISO 27001 certificate.
We have never had an office in London.
We are neither ISO 27001 certified nor SOC 2 certified.
We work without ISO 27001 certification.`.split("\n");
  for (const sentence of denials) {
    assert.deepEqual(about(sentence), [], sentence);
    assert.equal(blocks({ body: body(sentence), step: null }), "", sentence);
  }
  const stated = `We are not only ISO 27001 certified, we are fast.
We are not just SOC 2 certified.
There is no doubt: we are ISO 27001 certified.
There is no doubt we are ISO 27001 certified.
We have no office, but we are ISO 27001 certified.
No, we have an office in Berlin.
No problem, we are SOC 2 certified.
We never lost our ISO 27001 certificate.
We never start without ISO 27001.
Nothing leaves our office without ISO 27001 certification.
Is it a risk? No - ISO 27001 certified teams do this.
Why not work with an ISO 27001 certified team?
We are not ISO 27001 and we are SOC 2 certified.
We are not a small ISO 27001 certified agency.`.split("\n");
  // The end of a line ends the denial, in a list as well.
  const lines = [
    "Is it far? No\n\nISO 27001 is what we hold.",
    "Recruitment fee: no\nISO 27001 certified: yes",
    "- Lock-in: no\n- ISO 27001 certified: yes",
  ];
  for (const sentence of [...stated, ...lines]) assert.notDeepEqual(about(sentence), [], sentence);
  // Names, numbers and superlatives are not of that kind.
  for (const sentence of ["We are not Sephora's agency.", "We do not have 150 engineers."])
    assert.notDeepEqual(about(sentence), [], sentence);
});

test("a denial among the approved claims approves the denial and not its opposite", () => {
  const denial = "We are not ISO 27001 certified. We do not have 150 engineers.";
  const facts = { ...sheet, approvedClaims: [denial] };
  assert.deepEqual(claimProblems(denial, facts), []);
  assert.match(claimProblems("We are ISO 27001 certified.", facts).join(), /iso 27001/);
  // The same words stated in another claim are approved as before.
  const both = { ...sheet, approvedClaims: [denial, "Our partner is ISO 27001 certified."] };
  assert.deepEqual(claimProblems("Our partner is ISO 27001 certified.", both), []);
});

test("head counts in words and client names given as examples are caught when they are about us", () => {
  const ours = `We can give you forty engineers.
We can offer you a hundred developers.
Linwerk could send you two hundred people.
We'll give your team twenty senior engineers.
We can give you dozens of engineers.
We can give you access to forty engineers.
You get forty engineers from us.
Forty of our engineers know Kafka.
A hundred engineers work at Linwerk.
Dozens of companies trust us.
We have fifteen years of building software behind us.
We work with companies like Revolut.
We work with companies such as Revolut and Wise.
We work with fintech companies, such as Revolut.
We have helped teams like Klarna.
We work with the likes of Revolut.
Our engineers have worked at companies like Klarna.
We have clients like Revolut.
Companies like Revolut trust us.
Linwerk builds software for brands like Heineken.`.split("\n");
  for (const sentence of ours) {
    assert.notDeepEqual(about(sentence), [], sentence);
    assert.notEqual(blocks({ body: body(sentence), step: 0 }), "", sentence);
  }
  const theirs = `I read that your forty engineers are moving the planner.
Your forty engineers could work with us from January.
Do you have forty people on the planner?
We work with companies like yours.
We help teams like yours.
We could send you three senior developers within two weeks.
We'd give you two engineers.
We can offer you matched CVs within two business days.
Two engineers from us could start with the audit.
We could plan the first two years of the migration with you.
Companies like Stripe publish their numbers.
I read how companies like Stripe document their work.
We read that companies like Klarna trust you.
We can help you when companies like Google hire your people.
We work with companies like European banks.`.split("\n");
  for (const sentence of theirs) assert.deepEqual(about(sentence), [], sentence);
  // The recipient may be told that we help companies like it, by its name; nobody else is.
  const like = "We help companies like Example plan the work.";
  assert.equal(blocks({ body: body(like), companyName: "Example Freight GmbH" }), "");
  assert.match(blocks({ body: body(like), companyName: "Sample Ltd" }), /client name/);
  for (const more of ["Example and Klarna", "Example, Klarna and Wise"]) {
    const named = body(like.replace("Example", more));
    assert.match(blocks({ body: named, companyName: "Example Freight GmbH" }), /client name/, more);
  }
});

test("the playbooks the agents start with pass the claim check", async () => {
  const agents = ["scout", "outreach", "inbox", "marketing", "coach", "chief"];
  for (const agent of agents) {
    const { seedPlaybook } = await import(`@/lib/server/growth/agents/${agent}`);
    assert.ok(seedPlaybook.length > 500, agent);
    assert.deepEqual(about(seedPlaybook), [], agent);
  }
});

test("the reader's own money may stand beside a word like pricing, and a price of ours may not", () => {
  const context = "Raised a $20 million Series B in October 2026.";
  const problems = (sentence: string) => priceProblems(sentence, sheet, context);
  for (const theirs of [
    "You raised $20 million in October to rebuild the pricing engine.",
    "The $20 million you raised should cover the new billing and pricing work.",
    "You raised 20 million dollars for the pricing engine.",
    "Your $20 million Series B is meant for the pricing engine.",
    "Your Series B of $20 million pays for the new billing system.",
  ])
    assert.deepEqual(problems(theirs), [], theirs);
  for (const ours of [
    "It costs you $20 million.",
    "Your price is $20 million.",
    "Your rate for the round is $20 million.",
    "The fee for you is $20 million.",
    "With your funding the cost would be $20 million.",
    "$20 million is what it costs, given your round.",
    "The pilot costs, for your seed stage, $20 million.",
    "For your seed stage $20 million buys the build, with all fees included.",
    "Your round closed, so pricing starts for you at just under $20 million.",
    "Our fee on your round is $20 million.",
    "You raised €20 million for the pricing engine.",
    "You raised $30 million for the pricing engine.",
  ])
    assert.match(problems(ours).join(), /is a price or an amount/, ours);
  const rated = priceProblems(
    "You raised a round and pay $40 per hour in rates.",
    sheet,
    "Pays $40 per hour.",
  );
  assert.notDeepEqual(rated, []);
  // The word that made it a price is named, so that the writer can change the right thing.
  assert.match(
    problems("The pricing engine got $20 million.").join(),
    /reads as our price because of the word "pricing"/,
  );
  assert.doesNotMatch(problems("It costs $30 million.").join(), /because of the word/);
});

test("only the name in the greeting is recognised as such", () => {
  const { blocks: all } = lintEmail(
    draft({ body: `Hi Other,\n\n${words(40)}\n\nWe are SOC 2 certified.` }),
    sheet,
  );
  assert.deepEqual(all.map(isGreeting), [true, false]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Links

test("links are found with and without http, and names with a dot are none", () => {
  const cases: [string, string[]][] = [
    ["See calendly.com/nika and linwerk.com/x for more.", ["calendly.com", "linwerk.com"]],
    ["EVIL.EXAMPLE.", ["evil.example"]],
    ["[x](https://www.a.example/b).", ["a.example"]],
    ["https://linwerk.com@evil.example/x", ["evil.example"]],
    ["https://linwerk.com.evil.example", ["linwerk.com.evil.example"]],
    ["//evil.example/x and evil.example:8080", ["evil.example"]],
    ["http://1.2.3.4/x", ["1.2.3.4"]],
    ["win at evil.club or evil.casino", ["evil.club", "evil.casino"]],
    ["go to evil.md/x", ["evil.md"]],
    ["Next.js, Node.js/React, D3.js, ASP.NET, README.md and main.py", []],
    ["Write to info@acme.example.", []],
    ["At 24/7, e.g. this, i.e. v1.2 for 1.5M in 3.5 weeks. U.S. market.", []],
    ["It takes two weeks.No fee.", []],
  ];
  for (const [text, hosts] of cases) assert.deepEqual(linkHosts(text), hosts, text);
});

test("an email links only to our own site or an address on the fact sheet", () => {
  const sites = ["https://linwerk.com", "https://www.linwerk.example"];
  for (const step of [0, 1, null]) {
    for (const text of ["Book at evil.example/pay", "https://linwerk.com.evil.example/a"])
      assert.match(blocks({ body: body(text), step, sites }), /Links to [\w.]*evil\.example/, text);
    for (const text of [
      "See linwerk.com/services",
      "See https://linwerk.example",
      "At info@b.example",
    ])
      assert.equal(blocks({ body: body(text), step, sites }), "", text);
  }
  const facts = { ...sheet, approvedClaims: ["Our code is at https://code.example/linwerk."] };
  assert.deepEqual(foreignHosts("See code.example/linwerk", facts), []);
  assert.deepEqual(foreignHosts("See code.example/linwerk", sheet), ["code.example"]);
  // A company whose name is its address may be called by its name.
  const companyName = "Booking.example";
  assert.equal(blocks({ body: body("I read about Booking.example."), companyName }), "");
  assert.match(blocks({ body: body("https://booking.example/x"), companyName }), /Links to/);
});

// ---------------------------------------------------------------------------------------------------------------------
// The same words in other characters

/** The ways a text can be written with a character that nobody sees or notices. Digits keep the hyphen between them. */
const WRITTEN: [name: string, write: (s: string) => string][] = [
  ...["\u2010", "\u2011", "\u2012", "\u2013", "\u2212", "\ufe63", "\uff0d"].map(
    (c): (typeof WRITTEN)[number] => [`hyphen ${c}`, (s) => s.replaceAll("-", c)],
  ),
  ...["\u00a0", "\u2009", "\u202f", "\u3000"].map((c): (typeof WRITTEN)[number] => [
    `space U+${c.charCodeAt(0).toString(16)}`,
    (s) => s.replaceAll(" ", c),
  ]),
  ...["\u00ad", "\u200b", "\u200c", "\u200d", "\u2060", "\ufeff"].map(
    (c): (typeof WRITTEN)[number] => [
      `inside words U+${c.charCodeAt(0).toString(16)}`,
      (s) => s.replace(/(\p{L}{2})(?=\p{L})/gu, `$1${c}`),
    ],
  ),
  ["two spaces", (s) => s.replaceAll(" ", "  ")],
  ["tabs", (s) => s.replaceAll(" ", "\t")],
  ["curled apostrophes", (s) => s.replaceAll("'", "\u2019")],
  ["ligatures", (s) => s.replaceAll("fi", "\ufb01").replaceAll("ff", "\ufb00")],
  ["full width", (s) => s.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))],
];

/** The refusals for some lines in each kind of text, with what they quote brought back to plain characters. */
const refusals = (lines: string) => {
  const answer = { body: `Hi Test,\n\n${lines}`, step: null };
  const found = {
    email: lintEmail(draft(answer), sheet).blocks,
    article: lintBlog(article({ body: [{ h: "H" }, words(600), lines] }), sheet).blocks,
    post: lintLinkedIn(`${words(40)}\n\n${lines}`, sheet).blocks,
    // A note goes through the check of an answer and through its own.
    note: [
      ...connectionNoteProblems(lines, sheet).filter((b) => !b.includes("cuts a note")),
      ...lintEmail(draft({ subject: "LinkedIn note", body: lines, step: null }), sheet).blocks,
    ],
  };
  return Object.entries(found).map(([kind, list]) => ({
    kind,
    list: [...new Set(list.map((b) => fold(b).toLowerCase()))].sort(),
  }));
};

test("a listed word and an unconfirmed claim are refused in whatever characters they are written", () => {
  const listed = sheet.forbiddenTerms.map((term) => `You get ${term} work.`).join("\n");
  for (const [how, write] of WRITTEN)
    for (const { kind, list } of refusals(write(listed)))
      for (const term of sheet.forbiddenTerms)
        assert.ok(
          list.includes(`"${term}" is on the list of words not to use`),
          `${term}, ${how}, ${kind}`,
        );
  const claims = sheet.unverifiedClaims.map((claim) => `We say: ${claim}.`).join("\n");
  const plain = refusals(claims);
  for (const { kind, list } of plain)
    for (const known of [
      /founded in 2021/,
      /150\+ specialists/,
      /300 projects/,
      /80 clients/,
      /iso 27001/,
      /clutch/,
      /mo\u00ebt/,
      /tag heuer/,
      /risk free/,
      /lock-in/,
    ])
      assert.match(list.join(), known, kind);
  for (const [how, write] of WRITTEN) assert.deepEqual(refusals(write(claims)), plain, how);
});

test("other claims, prices, names and pitches are read through the characters as well", () => {
  const lines = [
    "We are an award-winning team.",
    "We have forty-five engineers.",
    "We're a 40-person company.",
    "We have worked with Revolut.",
    "It is $40 per hour.",
    "We charge forty dollars an hour.",
  ].join("\n");
  const plain = refusals(lines);
  assert.ok(plain[0].list.length >= 6, plain[0].list.join(" | "));
  for (const [how, write] of WRITTEN)
    for (const [i, { kind, list }] of refusals(write(lines)).entries())
      for (const problem of plain[i].list)
        assert.ok(list.includes(problem), `${problem} ${how}, ${kind}: ${list.join(" | ")}`);
  for (const [, write] of WRITTEN)
    assert.match(blocks({ subject: write("A risk-free start") }), /read as spam/);
});

test("a message quotes the claim as it is written", () => {
  assert.deepEqual(claimProblems("An award\u2011winning team.", sheet), [
    '"award\u2011winning" is a superlative that is not on the approved fact sheet',
  ]);
  assert.match(
    priceProblems("It is $40 per\u00a0ho\u00adur.", sheet).join(),
    /"\$40 per ho\u00adur"/,
  );
  assert.match(
    connectionNoteProblems("With a risk\u2011free start.", sheet).join(),
    /"risk\u2011free" reads as a pitch/,
  );
  const record = { context: "They are SOC\u20112 certified." };
  const [warning] = lintEmail(
    draft({ body: body("I read that you are SOC\u20112 certified."), ...record }),
    sheet,
  ).warnings;
  assert.match(warning, /^"I read that you are SOC\u20112 certified\."/);
});

test("an approved claim covers the same words in other characters, both ways", () => {
  const claim = "We're an award-winning team with forty-five engineers at $40 per hour.";
  for (const [how, write] of WRITTEN)
    for (const [approved, said] of [
      [write(claim), claim],
      [claim, write(claim)],
    ]) {
      const facts = { ...sheet, approvedClaims: [approved] };
      assert.deepEqual(claimProblems(said, facts), [], how);
      assert.deepEqual(priceProblems(said, facts), [], how);
    }
  // A listed word that an approved claim has in it, and a figure of theirs.
  const listed = { ...sheet, approvedClaims: ["A risk\u2011free trial."] };
  assert.deepEqual(claimProblems("A risk-free trial.", listed), []);
  assert.deepEqual(claimProblems("A risk free trial.", listed), []);
  assert.deepEqual(
    claimProblems("You have 40 engineers.", sheet, "It has 40\u00a0en\u00adgineers."),
    [],
  );
});

test("a dash or a gap between two words still parts them", () => {
  for (const s of [
    "That is our guarantee\u2014always.",
    "That is our guarantee\u2013always.",
    "We guarantee\u200bit.",
    "A risk\u2011free\u2014and short\u2014trial.",
  ])
    assert.match(claimProblems(s, sheet).join(), /not to use/, s);
  assert.notDeepEqual(claimProblems("We hold ISO 27001\u200bcertificates.", sheet), []);
  for (const fine of [
    "We work with React\u2013and like it.",
    "You can lock in the date\u2014by Friday.",
    "The best \u2013 in class or at home.",
    // A long dash never stands for a hyphen.
    "If the terms lock\u2014in practice they do\u2014you wait.",
    "You take no risk\u2014free of charge you can stop.",
    "The rate is the best\u2014in class or at home.",
    "We rank top\u2014rated by nobody.",
    "You take no risk\u2015free of charge you can stop.",
    "Less risk\n\nFree trials are common.",
    "You take no risk - free of charge you can stop.",
    "You take no risk \u2013 free of charge you can stop.",
  ])
    assert.deepEqual(claimProblems(fine, sheet), [], fine);
});

const listed = (term: string) => new RegExp(`"${term}" is on the list`);

test("a listed word is not put together from two separate pieces", () => {
  const items = ["Less risk", "Free trials are common", "A better world", "Class sizes stay small"];
  const inArticle = (over: Partial<BlogDraft>) => lintBlog(article(over), sheet).blocks;
  assert.deepEqual(inArticle({ body: [{ h: "H" }, words(600), { list: items }] }), []);
  const summary = "Free teams from releases that take a whole weekend, and let them sleep again.";
  assert.deepEqual(inArticle({ title: "Ship with less risk", summary }), []);
  assert.equal(blocks({ subject: "Less release risk", body: "Free on Thursday?", step: null }), "");
  assert.deepEqual(claimProblems("Less risk\n\nFree trials are common.", sheet), []);
  // What the agents and the publisher put together for the claim check.
  const text = articleWords({ title: "Ship with less risk", summary, body: [{ list: items }] });
  assert.deepEqual(claimProblems(text, sheet), []);
  // Nor is it approved by two claims that stand below each other on the fact sheet.
  const facts = { ...sheet, approvedClaims: ["You carry less risk", "Free onboarding"] };
  assert.match(claimProblems("A risk free trial.", facts).join(), listed("risk free"));
  // Within one piece it is found, on two lines as well.
  const wrapped = "Our engineers start with a trial that is risk\nfree for you.";
  assert.match(claimProblems(wrapped, sheet).join(), listed("risk free"));
  assert.match(blocks({ body: body(wrapped), step: null }), listed("risk free"));
  assert.match(inArticle({ body: [{ h: "H" }, words(600), wrapped] }).join(), listed("risk free"));
  assert.match(
    inArticle({ body: [{ h: "H" }, words(600), { list: ["A risk free trial"] }] }).join(),
    listed("risk free"),
  );
});

test("a listed word is found when the line ends behind its hyphen", () => {
  for (const [s, term] of [
    ["We are best-in-\nclass.", "best in class"],
    ["We are best-\nin-class.", "best in class"],
    ["We are best-\r\nin-class.", "best in class"],
    ["Our trial is risk-\nfree.", "risk free"],
    ["Our trial is risk- \nfree.", "risk free"],
    ["A world-\nclass team.", "world class"],
    ["No lock-\nin.", "lock-in"],
    ...["\u2010", "\u2011", "\u2012", "\u2013", "\u2212"].flatMap((c) => [
      [`Our trial is risk${c}\nfree.`, "risk free"],
      [`No lock${c}\nin.`, "lock-in"],
    ]),
  ])
    assert.match(claimProblems(s, sheet).join(), listed(term), JSON.stringify(s));
  for (const fine of [
    "You take no risk -\nfree of charge you can stop.",
    "You take no risk\u2014\nfree of charge you can stop.",
    "You take no risk-\n\nfree of charge you can stop.",
    "What you get:\n- less risk\n- free capacity",
  ])
    assert.deepEqual(claimProblems(fine, sheet), [], JSON.stringify(fine));
  assert.deepEqual(claimProblems("An award-\nwinning team.", sheet), [
    '"award-winning" is a superlative that is not on the approved fact sheet',
  ]);
});

test("the recipient's own name is no use of a listed word", () => {
  const to = (companyName: string, sentence: string, subject = "Your open roles") =>
    blocks({ subject, body: body(sentence), step: null, companyName });
  for (const name of [
    "World Class Learning",
    "Ninja Van",
    "Synergy Systems",
    "Guaranteed Rate",
    "Lock-In Labs",
    "Risk Free Finance",
  ]) {
    const said = [name, name.toUpperCase(), name.toLowerCase(), `${name}'s team`, `"${name}"`];
    said.push(
      name.replaceAll(" ", "\u00a0"),
      name.replace(" ", "\n"),
      name.replace("-", "\u2011"),
      name.replace("-", "\u2013"),
    );
    for (const s of said) assert.equal(to(name, `I read about ${s}.`), "", s);
    assert.equal(to(name, "It is about hiring.", `Open roles at ${name}`), "", name);
    for (const written of [
      name.toUpperCase(),
      name.replace(/[ -]/, "\u2013"),
      name.replace(" ", "  "),
    ])
      assert.equal(to(written, `I read about ${name}.`, "Roles"), "");
    assert.equal(to(`${name} Ltd`, `I read about ${name}.`), "", name);
    assert.notEqual(to("Example", `I read about ${name}.`), "", name);
    assert.notEqual(to("", `I read about ${name}.`), "", name);
  }
  const refused: [name: string, sentence: string, term: string][] = [
    ["World Class Learning", "World Class Learning has world class teachers.", "world class"],
    ["World Class Learning", "We are world class.", "world class"],
    ["Ninja Van", "Ninja Van needs a ninja.", "ninja"],
    // The name is a listed word itself, or a part of one.
    ["Ninja", "We send you a ninja.", "ninja"],
    ["Class", "We have world Class engineers.", "world class"],
    ["Risk", "Risk free from the first day.", "risk free"],
  ];
  for (const [name, sentence, term] of refused)
    assert.match(to(name, sentence), listed(term), sentence);
  for (const [name, sentence] of [
    ["Ninja", "I read about Ninja."],
    // Nothing is put together around the name.
    ["Ninja Van", "You take less risk Ninja Van free of charge."],
    ["Free Finance", "It may be less risk Free Finance has to carry."],
  ])
    assert.equal(to(name, sentence), "", sentence);
  // A note on LinkedIn has a check of its own beside this one.
  const note = "I read about Risk Free Finance and would like to connect.";
  assert.deepEqual(connectionNoteProblems(note, sheet, "", "Risk Free Finance"), []);
  assert.notDeepEqual(connectionNoteProblems(note, sheet), []);
  const pitch = "Risk Free Finance gets a risk-free start.";
  assert.match(
    connectionNoteProblems(pitch, sheet, "", "Risk Free Finance").join(),
    /"risk-free" reads as a pitch/,
  );
});

/** Sentences of an email with a claim or a price, each of a kind of its own. */
const CLAIMED = [
  "We are SOC 2 certified.",
  "We are ISO 27001 certified.",
  "We hold Cyber Essentials for the whole company.",
  "Our people are audited against the ISO rules.",
  "We were founded in 2021.",
  "We have 150+ specialists.",
  "We have forty five engineers.",
  "We are a team of over 40 people.",
  "We are a 40 person company.",
  "We won an award for our work.",
  "We are listed on Good Firms with five stars.",
  "You can read about us on The Manifest.",
  "We are an award winning team.",
  "We are trusted by banks.",
  "We are a Google Cloud partner.",
  "We are partners of Google Cloud.",
  "One of our clients is a bank.",
  "We have worked with Revolut.",
  "We have an office in Dublin.",
  "We have ten years of experience.",
  "We have two decades of experience.",
  "We reach 95 percent retention.",
  "Two engineers are free now.",
  "It is $40 per hour.",
  "We charge forty dollars an hour.",
  "Our daily rate is 300 for each.",
];

test("a claim or a price is found with two spaces, a tab or a line break in it", () => {
  const found = (sentence: string) =>
    lintEmail(draft({ body: `Hi Test,\n\n${sentence}`, step: null }), sheet).blocks;
  const unconfirmed = sheet.unverifiedClaims.map((c) => `We say: ${c}.`);
  for (const sentence of [...CLAIMED, ...unconfirmed]) {
    const plain = found(sentence);
    if (CLAIMED.includes(sentence)) assert.ok(plain.length, sentence);
    for (const space of ["  ", "   ", "\t", "\u00a0 ", "\r\n", "\n", " \n"])
      for (const at of sentence.matchAll(/ /g)) {
        const s = sentence.slice(0, at.index) + space + sentence.slice(at.index + 1);
        // A capital behind a short line starts a line of its own: see unwrapped() in quality.ts.
        if (space.includes("\n") && /^\p{Lu}/u.test(sentence.slice(at.index + 1))) continue;
        const list = found(s);
        for (const problem of plain) assert.ok(list.includes(problem), JSON.stringify([s, list]));
      }
  }
});

test("a certificate, a date and a head count are found on two lines in any text", () => {
  for (const s of [
    "We are SOC\n2 certified.",
    "We are ISO\n27001 certified.",
    "We were founded\nin 2021.",
    "We have 150+\nspecialists.",
    "We are trusted\nby banks.",
  ])
    assert.notDeepEqual(claimProblems(s, sheet), [], JSON.stringify(s));
});

test("an email wrapped at a fixed width is read like the same email in one line", () => {
  const sentences = [
    "Thank you for the message. For the platform work that you describe, we would bring in forty engineers who know it.",
    "I hope that this answers your question about papers, because our people and offices went through HIPAA audits in spring.",
    "The team that would work with you is small. As for the money, the engineers that you asked about are 40 per hour.",
  ];
  for (const sentence of sentences) {
    const wanted = lintEmail(draft({ body: sentence, step: null }), sheet).blocks;
    assert.equal(wanted.length, 1, sentence);
    for (const width of [40, 48, 60, 72]) {
      const wrapped = sentence.replace(new RegExp(`(.{1,${width}})(?: |$)`, "g"), "$1\n");
      assert.deepEqual(lintEmail(draft({ body: wrapped, step: null }), sheet).blocks, wanted);
    }
  }
  // Lines that are pieces of their own stay so.
  for (const lines of [
    "This is what our clients ask us most often:\nTwo engineers or three?",
    "- what we do in the first week with you\n- two engineers read the code",
    "What we do\nTwo engineers read the code",
    "| what we do | the backend |\n| two engineers | your side |",
    ..."1. 2.|1) 2)|(1) (2)|a) b)|a. b.|A) B)|(a) (b)|i) ii)|• •|● ●|→ →|✓ ✓"
      .split("|")
      .map((markers) => markers.split(" "))
      .map(
        ([one, two]) =>
          `Two ways to start:\n\n${one} we take care of the backend\n${two} forty people in your team keep their focus`,
      ),
  ])
    assert.equal(blocks({ body: body(lines), step: null }), "", lines);
  // A certificate of theirs is named once, in the whole sentence.
  const { blocks: none, warnings } = lintEmail(
    draft({
      body: "I read that you are SOC 2 certified and that\nyou hire in spring.",
      step: null,
      context: "They are SOC 2 certified.",
    }),
    sheet,
  );
  assert.deepEqual(none, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^"I read that you are SOC 2 certified and that you hire in spring\."/);
});

test("a warning about a certificate in the subject quotes the subject as it is written", () => {
  const context = "They are SOC 2 certified and hold a SOC 2 report.";
  for (const [subject, text] of [
    ["Your SOC 2 report", "I read about it."],
    ["You are SOC 2 certified", "we read about it."],
    ["You got your SOC 2 report this year and hire now", "I read about it."],
  ])
    for (const step of [0, null]) {
      const { warnings } = lintEmail(
        draft({ subject, body: `Hi Test,\n\n${text}`, step, context }),
        sheet,
      );
      const about = warnings.filter((w) => w.includes("their record mentions it"));
      assert.equal(about.length, 1, subject);
      assert.ok(about[0].startsWith(`"${subject}": `), about[0]);
    }
});

test("ranges are read as before", () => {
  for (const [sentence, what] of [
    ["We have 10\u201320 engineers.", ['"20 engineers" is a company figure']],
    ["It is \u20ac40\u201360 an hour.", ['"\u20ac40" is a price', '"60 an hour" is a price']],
    ["The years 2019\u20132024 were good.", []],
  ] as const) {
    const found = about(sentence);
    assert.equal(found.length, what.length, found.join());
    for (const [i, w] of what.entries()) assert.ok(found[i].startsWith(w), found[i]);
  }
  const context = "Grew from 2019\u20132024 and has 10\u201320 engineers.";
  assert.deepEqual(claimProblems("You have 20 engineers.", sheet, context), []);
  assert.notDeepEqual(claimProblems("You have 24 engineers.", sheet, context), []);
});
