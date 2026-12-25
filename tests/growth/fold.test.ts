import assert from "node:assert/strict";
import { test } from "node:test";
import { fold, phrasesIn, readings } from "@/lib/growth/fold";

test("the forms a character is written in are one, and what means something else stays", () => {
  for (const [written, compared] of [
    [
      "risk\u2011free, risk\u2010free, risk\u2013free, risk\ufe63free",
      "risk-free, risk-free, risk-free, risk-free",
    ],
    ["guar\u00adan\u200btee\u2060 it", "guarantee it"],
    ["the client\u2019s \u201cown\u201d", `the client's "own"`],
    ["\uff57\uff45, \ufb01rst, \u{1d420}\u{1d428}, Moe\u0308t", "we, first, go, Mo\u00ebt"],
    ["best\u00a0in\u202fclass", "best in class"],
  ])
    assert.equal(fold(written), compared);
  // Ranges, a pause between two parts of a sentence, fractions, raised digits, dots and marks.
  for (const same of [
    "10\u201320 engineers, \u20ac40\u201360 an hour, 2019\u20132024, 2019\u201105",
    "good \u2013 and cheap",
    "1\u00bd years\u00b2 \u2026 Example\u2122",
  ])
    assert.equal(fold(same), same);
});

test("what is found is given back as it was written, wherever it stands", () => {
  const text = "\u200bA \u{1f600} \ufb01ne ris\u00adk\u2011free\u200b trial\u2014yes.";
  assert.deepEqual(phrasesIn(text, /risk-free/), ["ris\u00adk\u2011free"]);
  assert.deepEqual(phrasesIn(text, /fine/), ["\ufb01ne"]);
  const [joined] = readings(text);
  assert.equal(joined.written(0, joined.text.length), text.slice(1));
  assert.equal(joined.origin(joined.text.indexOf("trial")), text.indexOf("trial"));
  assert.deepEqual(phrasesIn("plain risk-free", /risk-free/g), ["risk-free"]);
});

test("a run of spaces is one space, and a line break stays unless it is in the middle of a word", () => {
  assert.equal(fold("SOC  2,\tfounded \t in \r\n 2021"), "SOC 2, founded in\n2021");
  assert.equal(fold("one\n \n\ntwo"), "one\n\n\ntwo");
  assert.equal(fold("risk-\nfree, a -\nb, c-\n\nd"), "risk-free, a -\nb, c-\n\nd");
  assert.deepEqual(phrasesIn("We are SOC  2 certified", /SOC 2/), ["SOC  2"]);
  const text = "A  risk-\nfree \t trial";
  const [joined, parted] = readings(text);
  assert.equal(joined.origin(joined.text.indexOf("trial")), text.indexOf("trial"));
  assert.equal(joined.written(2, "risk-free".length), "risk-\nfree");
  // The other way to read it is kept: the hyphen may end the line.
  assert.equal(parted.text, "A risk-\nfree trial");
});
