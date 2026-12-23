import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownToHtml, parseInline, parseMarkdown } from "@/lib/growth/markdown";

const kinds = (md: string) => parseMarkdown(md).map((b) => b.t);
const hrefs = (md: string) =>
  [...markdownToHtml(md).matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);
const text = (md: string) => markdownToHtml(md).replace(/<[^>]*>/g, "");

test("headings, lists, tables, quotes, code and rules become their blocks", () => {
  const md = [
    "# One",
    "#### Four",
    "",
    "A paragraph",
    "on two lines.",
    "---",
    "- a",
    "  wrapped",
    "- b",
    "1. c",
    "2. d",
    "| Name | Sent |",
    "|------|-----:|",
    "| X | 1 |",
    "> quoted",
    "```",
    "code **raw**",
    "```",
  ].join("\n");
  assert.deepEqual(kinds(md), ["h", "h", "p", "hr", "ul", "ol", "table", "quote", "pre"]);
  const html = markdownToHtml(md);
  assert.match(html, /<h1[^>]*>One<\/h1>\n<h3[^>]*>Four<\/h3>/);
  assert.match(html, /A paragraph on two lines\./);
  assert.match(html, /<li>a wrapped<\/li><li>b<\/li>/);
  assert.match(html, /<th[^>]*>Name<\/th>.*<td[^>]*>X<\/td><td[^>]*>1<\/td>/);
  assert.match(html, /<pre[^>]*>code \*\*raw\*\*<\/pre>/);
});

test("items separated by blank lines stay one list, so numbering goes on", () => {
  const blocks = parseMarkdown("1. first\n\n2. second\n\n3. third\n\nAfter.");
  assert.deepEqual(
    blocks.map((b) => b.t),
    ["ol", "p"],
  );
  assert.equal(blocks[0].t === "ol" && blocks[0].items.length, 3);
});

test("bold, italic, code and links inside a line", () => {
  assert.match(
    markdownToHtml("**b** and *i* and `c<d` and [**l**](https://a.example)"),
    /<strong>b<\/strong> and <em>i<\/em> and <code[^>]*>c&#60;d<\/code> and <a [^>]*><strong>l<\/strong><\/a>/,
  );
  assert.deepEqual(parseInline("2 * 3 * 4"), [{ t: "text", v: "2 * 3 * 4" }]);
});

test("only web, mail and site links survive", () => {
  assert.deepEqual(hrefs("[a](https://a.example) [b](mailto:x@a.example) [c](/admin/emails)"), [
    "https://a.example",
    "mailto:x@a.example",
    "/admin/emails",
  ]);
  assert.deepEqual(hrefs("[w](https://a.example/wiki/X_(y))"), ["https://a.example/wiki/X_(y)"]);
  for (const bad of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,x",
    "//evil.example",
    "/\\evil.example",
    "vbscript:x",
  ]) {
    const md = `see [this](${bad})`;
    assert.deepEqual(hrefs(md), [], bad);
    assert.equal(text(md), "see this", bad);
  }
});

test("everything is escaped: raw HTML comes out as text", () => {
  const attack = `<script>alert(1)</script> <img src=x onerror="y">`;
  for (const md of [
    attack,
    `# ${attack}`,
    `- ${attack}`,
    `> ${attack}`,
    `| ${attack} |\n|---|\n| ${attack} |`,
    "```\n" + attack + "\n```",
    `**${attack}**`,
    `[${attack}](https://a.example)`,
  ]) {
    const html = markdownToHtml(md);
    assert.doesNotMatch(html, /<script|<img/, md);
    assert.match(html, /&#60;script&#62;/, md);
  }
  const quoted = markdownToHtml(`[x](https://a.example/"onmouseover="y)`);
  assert.doesNotMatch(quoted, /"onmouseover="/);
});
