import "server-only";
import { createHash } from "node:crypto";
import { getArticle } from "@/data/articles";
import { splitWarnings } from "@/lib/growth/article-text";
import { everyReading, fold, holds } from "@/lib/growth/fold";
import { blocksText, claimProblems } from "@/lib/growth/quality";
import type { FactSheet } from "@/lib/growth/settings";
import type { ContentItem } from "@/lib/growth/types";
import { kvGet, kvSet } from "../db";
import { allPublished, articleBySlug, publishedPost } from "../store/content";

/* What an article or a post says about Linwerk, held against the fact sheet: by the panel when a person approves it,
   by the publisher, because a claim may have been withdrawn between the two, and by the panel again for what is out
   already, because it may be withdrawn after. */

const ABOUT_US = /\b(?:[Ll]inwerk|LINWERK|[Ww]e|[Oo]urs?|us)\b/;

/** Claims the fact sheet does not carry. `cited` holds figures that come with a source; none counts about ourselves. */
export function claimsIn(words: string, facts: FactSheet, cited: string): string[] {
  const prose = words.replace(/https?:\/\/\S+/gi, " ");
  // "Since 2018" about the market is history; about Linwerk it is checked sentence by sentence below.
  const out = claimProblems(prose, facts, cited).filter((p) => !p.includes("a founding date"));
  for (const sentence of prose.split(/(?<=[.!?])\s+|\n+/)) {
    if (holds(sentence, ABOUT_US)) out.push(...claimProblems(sentence, facts));
  }
  return out;
}

export const citedFigures = (item: ContentItem) =>
  splitWarnings(item.guard?.warnings ?? [])
    .figures.map((f) => f.figure)
    .join(" ; ");

/** The article a post is built on: its figures were checked when it was written, so the post may repeat them. */
async function sourceArticle(item: ContentItem, stored: typeof publishedPost): Promise<string> {
  for (const source of item.sources) {
    const slug = source.url.match(/\/blog\/([a-z0-9-]+)$/)?.[1];
    if (!slug) continue;
    const article = getArticle(slug) ?? (await stored(slug));
    if (article) return [article.title, article.summary ?? "", blocksText(article.body)].join("\n");
  }
  return "";
}

const cited = async (item: ContentItem, stored: typeof publishedPost) =>
  item.channel === "linkedin"
    ? `${citedFigures(item)}\n${await sourceArticle(item, stored)}`
    : citedFigures(item);

/** Every figure a piece may repeat because it comes with a source. */
export const citedBy = (item: ContentItem) => cited(item, publishedPost);

const wordsOf = (item: ContentItem) =>
  item.channel === "linkedin"
    ? item.body.filter((b) => typeof b === "string").join("\n\n")
    : [item.title, item.summary ?? "", blocksText(item.body)].join("\n");

/** What a piece claims that the fact sheet does not carry now. */
export async function claimsOf(item: ContentItem, facts: FactSheet): Promise<string[]> {
  return [...new Set(claimsIn(wordsOf(item), facts, await citedBy(item)))];
}

// ---------------------------------------------------------------------------------------------------------------------
// Claims that were withdrawn. The check above finds figures, names and superlatives; "There is no recruitment fee" has
// none of them, so a claim that was taken off the list is also searched for by its words.

/** The claims that were taken off the approved list, or reworded, kept so that what still says them can be named. */
export const WITHDRAWN = "claims:withdrawn";
export interface Withdrawn {
  claim: string;
  replacedBy?: string;
  /** A person left the texts the agents read as they are (admin/settings.ts). Published pieces are accepted one by one. */
  settled?: boolean;
}
export const withdrawnList = async () => (await kvGet<Withdrawn[]>(WITHDRAWN)) ?? [];

const NUMBERS = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const STOPWORDS = new Set(
  "a an the and or of to in on at for with within is are be there no not its their that this as by from after before each every it your our we you they has have can will set out which who during under into than more linwerk client".split(
    " ",
  ),
);
/** Words that many different promises share: alone they do not make two sentences say the same. */
const WEAK = new Set("day week month year hour busines".split(" "));

/** Roughly the stem, the same for "delivers" and "delivered", "fees" and "fee". */
function stem(word: string): string {
  const n = NUMBERS.indexOf(word);
  if (n >= 0) return String(n);
  const short = word.replace(/ies$/, "y").replace(/(?:ing|ed|es|s)$/, "");
  return (short.length >= 2 ? short : word).replace(/e$/, "");
}

const wordsIn = (sentence: string) =>
  fold(sentence)
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOPWORDS.has(w))
    .map(stem);

/** Names of places and things, such as Tbilisi: capitalised inside a sentence. */
const names = (sentence: string) =>
  new Set(
    [...fold(sentence).matchAll(/(?<=[^.!?]\s|\()\p{Lu}[\p{L}]+/gu)]
      .map((m) => m[0])
      .filter((w) => w !== "Linwerk"),
  );

/** "90 day", "2 week": a figure with what it counts. */
const figures = (list: string[]) =>
  list.flatMap((w, i) => (/^\d+$/.test(w) && list[i + 1] ? [`${w} ${list[i + 1]}`] : []));

/**
 * Whether a sentence says what a claim says. Generous on purpose: a place named for nothing costs the owner a look,
 * one that is missed leaves a withdrawn promise going out.
 */
export function says(sentence: string, claim: string): boolean {
  const of = wordsIn(claim);
  const own = new Set(of);
  const there = wordsIn(sentence);
  const shared = [...own].filter((w) => there.includes(w));
  const telling = shared.filter((w) => !/^\d+$/.test(w) && !WEAK.has(w));
  if (!telling.length) return false;
  if (figures(of).some((f) => figures(there).includes(f))) return true;
  if (shared.length >= 2 && shared.length * 2 >= own.size) return true;
  const named = names(sentence);
  return [...names(claim)].filter((n) => named.has(n)).length >= 2;
}

const bare = (text: string) =>
  fold(text)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "");

/** Whether a sentence for the public says a claim of ours. Most are about the market, so shared words alone are not it. */
function statesClaim(sentence: string, claim: string): boolean {
  if (bare(sentence).includes(bare(claim))) return true;
  if (!says(sentence, claim)) return false;
  if (ABOUT_US.test(sentence)) return true;
  const own = [...new Set(wordsIn(claim))];
  const there = wordsIn(sentence);
  return (
    figures(wordsIn(claim)).some((f) => figures(there).includes(f)) &&
    own.filter((w) => there.includes(w)).length * 2 >= own.length
  );
}

/** The withdrawn claims that a text still states, in words for the owner. */
function withdrawnIn(text: string, facts: FactSheet, withdrawn: Withdrawn[]): string[] {
  const approved = new Set(facts.approvedClaims.map(bare));
  const gone = withdrawn.filter((w) => !approved.has(bare(w.claim)));
  // A claim may have been reworded more than once: what counts is the wording that is in force.
  const inForce = withdrawn.flatMap((w) =>
    w.replacedBy && approved.has(bare(w.replacedBy)) ? [w.replacedBy] : [],
  );
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(everyReading);
  const stated = ({ claim, replacedBy }: Withdrawn) =>
    sentences.some((sentence) => {
      if (!statesClaim(sentence, claim)) return false;
      if (!replacedBy) return true;
      const old = figures(wordsIn(claim));
      const said = figures(wordsIn(sentence)).filter((f) => old.includes(f));
      return !inForce.some(
        (c) => says(sentence, c) && said.every((f) => figures(wordsIn(c)).includes(f)),
      );
    });
  return gone
    .filter(stated)
    .map(({ claim }) => `It says what is no longer on the approved list: “${claim}”`);
}

// ---------------------------------------------------------------------------------------------------------------------
// What is out already. Nothing is taken down by itself: a person edits it, takes it down or accepts it as it is.

/** A published piece that says something the fact sheet does not carry, and that nobody has accepted as it is. */
export interface StatedClaims {
  id: number;
  channel: ContentItem["channel"];
  title: string;
  claims: string[];
  /** Stands for the words and the claims that were shown: an acceptance holds for these and no others. */
  mark: string;
}

const acceptedKey = (id: number) => `content:${id}:claims_accepted`;

const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 16);

/** The check reads a whole text with many patterns, and Overview asks about everything published at each visit. */
const checked = new Map<string, string[]>();

function rememberedClaims(
  words: string,
  facts: FactSheet,
  sourced: string,
  withdrawn: Withdrawn[],
): string[] {
  const key = fingerprint([words, facts, sourced, withdrawn]);
  let claims = checked.get(key);
  if (!claims) {
    const found = [...claimsIn(words, facts, sourced), ...withdrawnIn(words, facts, withdrawn)];
    claims = [...new Set(found)].sort();
    if (checked.size >= 2000) checked.clear();
    checked.set(key, claims);
  }
  return claims;
}

export async function statedBy(
  item: ContentItem,
  facts: FactSheet,
  article: typeof publishedPost = articleBySlug,
  withdrawn?: Withdrawn[],
): Promise<StatedClaims | null> {
  const words = wordsOf(item);
  // A post's figures stay sourced when its article is taken off the website: that withdraws no claim.
  const claims = rememberedClaims(
    words,
    facts,
    await cited(item, article),
    withdrawn ?? (await withdrawnList()),
  );
  if (!claims.length) return null;
  const mark = fingerprint([words, claims]);
  const accepted = await kvGet<{ mark: string }>(acceptedKey(item.id));
  if (accepted?.mark === mark) return null;
  return { id: item.id, channel: item.channel, title: item.title, claims, mark };
}

/** Read from the texts as they are now, so a piece leaves the list when it is edited, taken down or accepted. */
export async function publishedStating(facts: FactSheet): Promise<StatedClaims[]> {
  const out: StatedClaims[] = [];
  const withdrawn = await withdrawnList();
  // Several posts are made from one article, which is read once.
  const articles = new Map<string, ReturnType<typeof articleBySlug>>();
  const article = (slug: string) => {
    const found = articles.get(slug) ?? articleBySlug(slug);
    articles.set(slug, found);
    return found;
  };
  // One after the other: each may read the database, and the pool is small.
  for (const item of await allPublished()) {
    const stated = await statedBy(item, facts, article, withdrawn);
    if (stated) out.push(stated);
  }
  return out;
}

export const acceptStated = ({ id, mark }: StatedClaims) =>
  kvSet(acceptedKey(id), { mark, at: new Date().toISOString() });
