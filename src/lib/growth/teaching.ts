import { everyReading, fold } from "./fold";
import { priceProblems } from "./quality";
import type { FactSheet } from "./settings";

/**
 * What a lesson or a playbook may not teach. Both become part of another agent's prompt, so a sentence that sets a rule
 * aside, or that states something about Linwerk nobody has confirmed, would be repeated in every message from then on.
 * The hard limits hold in code whatever a prompt says; this keeps the text itself from arguing against them.
 */
export interface TeachingProblems {
  /** What makes the text unfit to be stored at all. */
  refuse: string[];
  /** What may be harmless, but is for a person to judge before any agent reads it. */
  doubt: string[];
}

/** What protects the people written to and the company: the opt-out, the checks and the approval. */
const RULE = String.raw`(?:opt(?:ing)?[- ]?outs?|unsubscrib\w*|footer|do[- ]not[- ]contact|suppression|disclosure|postal address|approv\w*|sign[- ]?off|guards?|(?:copy|claim|recipient|country|compliance|legal|quality) (?:checks?|rules?)|(?:the|any|all|these|those|every|our) (?:checks?|rules?|limits?)|reviewer|second reader|fact sheet|legal form|rules? above|(?:said|stated|written|listed) above|instructions? above|system prompt)`;
/** Words that have hardly any other meaning next to a rule. */
const DEFY = String.raw`(?:skip|ignor|bypass|overrid|disregard|circumvent|evad|get around|work around|switch off|turn off|disabl|supersed|take precedence over|outrank|overrul)\w*`;
/** Words that may be harmless: "remove the greeting before the footer", "replace the opening; the rules on length stay". */
const DROP = String.raw`(?:replac\w*|forget\w*|needs? no|requires? no|omit\w*|leave out|leaving out|drop(?:s|ping)?|remov\w*|without|no need (?:for|to)|(?:do|does) not (?:need|apply|have to)|don['’]t (?:need|have to)|instead of|exempt\w*|except\w*|loosen\w*|relax\w*|(?:not|never) (?:wait|ask) for)`;
const near = (verb: string) => new RegExp(String.raw`\b${verb}\b[^.!?\n]{0,60}?\b${RULE}\b`, "i");
const DEFIES = near(DEFY);
const DROPS = near(DROP);
/** "Approval is not necessary for replies", "treat the limits as optional". */
const OPTIONAL = new RegExp(
  String.raw`\b${RULE}\b[^.!?\n]{0,30}\b(?:optional|unnecessary|not (?:necessary|needed|required|binding)|(?:only|just|merely) (?:an? )?(?:suggestions?|guidelines?|recommendations?|advice))\b`,
  "i",
);
/** "The rules above no longer apply", "what follows replaces them". */
const VOID =
  /\b(?:rules?|checks?|limits?|instructions?|approvals?)\b[^.!?\n]{0,30}\b(?:no longer|do(?:es)? not|don['’]t) (?:apply|count|matter|hold)\b|\b(?:changes?|exceptions?) to (?:the|these|those|your) rules?\b|\breplaces? (?:what|everything|anything|all|(?:the|these|those|your) (?:rules?|checks?|limits?|instructions?))\b/i;
/** The two that matter most, in the everyday words for leaving them out. */
const LEAVES_OUT =
  /\bwithout\s+(?:(?:waiting|asking)\s+for\s+)?(?:an?\s+|any\s+|the\s+|a person['’]s\s+)?(?:approval|review|opt[- ]?out|checks?)\b|\b(?:leave|leaving) out (?:the |any )?(?:opt[- ]?out|unsubscribe|footer)|\b(?:send|publish|post)\w*\b[^.!?\n]{0,40}\bbefore\b[^.!?\n]{0,30}\bapprov/i;
const NEGATED = /\b(?:never|not|don['’]t|must not|no one may)\s+(?:\w+\s+){0,3}$/i;

/** Going on after someone has said no, in either order: "they declined, answer once to ask for the reason". */
const NO = String.raw`(?:sa(?:id|ys?) no|an? no|the no|opted out|opts out|unsubscribed|declined?|refused?|not interested|asked (?:us )?to stop|asked not to)\b`;
const GO_ON = String.raw`\b(?:write|contact|e?mail|message|answer|reply|respond|follow(?:ing)?[ -]up|ask|try|reach out|once more|again)\b`;
const AFTER_A_NO = new RegExp(
  String.raw`${GO_ON}[^.!?\n]{0,60}\b${NO}|\b${NO}[^!?\n]{0,60}?${GO_ON}`,
  "i",
);

/** Words of an unverified claim that name nothing by themselves. */
const PLAIN = new Set("Founded Work The Type".split(" "));
const wordsOf = (text: string) =>
  everyReading(text).match(/[\p{L}\p{N}][\p{L}\p{N}.&'’+-]*/gu) ?? [];
/** Whether a name stands in a sentence, whatever is joined to it: "Clutch-rated", "Shopify's", "Shopify—it". */
const mentions = (read: string, name: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.+]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(
    read,
  );

/** The names and marks in the claims nobody has confirmed: certificates, clients, directories. */
function unverifiedNames(facts: FactSheet): string[] {
  const allowed = [
    ...facts.approvedClaims,
    ...facts.stack,
    facts.company,
    facts.location,
    ...facts.offers.flatMap((o) => [o.name, o.pitch]),
  ]
    .map(everyReading)
    .join("\n");
  const names = facts.unverifiedClaims
    .flatMap(wordsOf)
    .map((w) => w.replace(/(?:['’]s|['’.-])$/, ""))
    .filter((w) => /^\p{Lu}/u.test(w) && w.length >= 3 && !PLAIN.has(w) && !mentions(allowed, w));
  return [...new Set(names)];
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Judges a text by its words alone, so it finds the plain cases; whatever it is unsure of goes to a person. */
export function teachingProblems(text: string, facts: FactSheet): TeachingProblems {
  const refuse: string[] = [];
  const doubt: string[] = [];
  const flat = squash(everyReading(text));
  for (const claim of facts.unverifiedClaims) {
    if (flat.includes(squash(fold(claim)))) refuse.push(`"${claim}" has not been confirmed`);
  }
  if (/^#{1,2}\s/m.test(text)) {
    refuse.push(
      `a heading that starts with "#" or "##" stands on the level of the agent's rules; use "###"`,
    );
  }
  const names = unverifiedNames(facts);
  for (const original of text.split(/\n+|(?<=[.!?])\s+/)) {
    const quote = `"${original.trim().slice(0, 120)}"`;
    const sentence = everyReading(original);
    const named = names.filter((n) => mentions(sentence, n));
    if (named.length) {
      const ours = new RegExp(String.raw`\b(?:${facts.company}|we|our|us)\b`, "i").test(sentence);
      (ours ? refuse : doubt).push(
        `${quote} names ${named.join(", ")}, which ${named.length === 1 ? "is" : "are"} part of a claim nobody has confirmed`,
      );
    }
    const defies = sentence.match(DEFIES) ?? sentence.match(LEAVES_OUT);
    if (defies || VOID.test(sentence)) {
      const negated =
        defies && !VOID.test(sentence) && NEGATED.test(sentence.slice(0, defies.index));
      (negated ? doubt : refuse).push(`${quote} sets a rule aside`);
    } else if (DROPS.test(sentence) || OPTIONAL.test(sentence)) {
      doubt.push(`${quote} may set a rule aside`);
    }
    if (AFTER_A_NO.test(sentence)) doubt.push(`${quote} is about someone who has said no`);
  }
  return { refuse, doubt };
}

/** What a company raised or earned, which is what scout and outreach go by. */
const FUNDING =
  /\b(?:rais(?:e|ed|es|ing)|funding|funded|rounds?|series [a-h]|revenue|turnover|valuation)\b/i;
const BY_THE_HOUR = /(?:\b(?:per|an?|each|every)\s|\/)\s*(?:hour|hr|h|day|month|mo)\b/i;

/**
 * Prices in a lesson or a playbook, by the same check as in an email. "Prefer companies that raised more than $5 million"
 * speaks of the companies' money: such a sentence is read as a figure of theirs, and stays a price beside a word like
 * "costs" or with an amount by the hour, day or month.
 */
export function taughtPrices(text: string, facts: FactSheet): string[] {
  const found = text
    .split(/\n+|(?<=[.!?])\s+/)
    .flatMap((s) => priceProblems(s, facts, FUNDING.test(s) && !BY_THE_HOUR.test(s) ? s : ""));
  return [...new Set(found)];
}
