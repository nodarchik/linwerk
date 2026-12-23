import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ReactElement, ReactNode } from "react";
import { ARTICLES } from "@/data/articles";
import { q } from "@/lib/server/growth/db";
import { createContent, markPublished } from "@/lib/server/growth/store/content";
import type { ContentSource } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

/* The article page and the links to the blog, checked on the element tree the components return. next/link and
   next/navigation only load inside a Next server, so each is replaced before the components are imported. */

const Link = () => null;
const stub = (name: string, exports: Record<string, unknown>) => {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports } as unknown as NodeJS.Module;
};
stub("next/link", { __esModule: true, default: Link });
stub("next/navigation", {
  notFound() {
    throw new Error("NOT_FOUND");
  },
});

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

/** Every element in the tree. A component is listed but not called, so what it renders itself is not here. */
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node !== "object" || node === null || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}

const text = (node: ReactNode): string => {
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node && typeof node === "object" && "props" in node
    ? text((node as Element).props.children)
    : "";
};

const links = (tree: ReactNode) =>
  elements(tree)
    .filter((el) => el.type === Link)
    .map((el) => [el.props.href, text(el.props.children).trim()]);

const outward = (tree: ReactNode) =>
  elements(tree)
    .filter((el) => el.type === "a")
    .map((el) => ({
      href: el.props.href,
      text: text(el.props.children),
      target: el.props.target,
      rel: el.props.rel,
    }));

const headings = (tree: ReactNode) =>
  elements(tree)
    .filter((el) => el.type === "h2")
    .map((el) => text(el.props.children));

const external = (href: string, label: string) => ({
  href,
  text: label,
  target: "_blank",
  rel: "noopener noreferrer",
});

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const view = async () => (await import("@/components/blog/ArticleView")).ArticleView;

async function publish(slug: string, sources: ContentSource[]) {
  const item = await createContent({
    channel: "blog",
    status: "approved",
    title: `Synthetic article ${slug}`,
    slug,
    body: ["A synthetic paragraph.", { h: "A heading of its own" }],
    sources,
  });
  await markPublished(item.id);
}

async function open(slug: string) {
  const page = await import("@/app/(site)/blog/[slug]/page");
  const tree = await page.default({
    params: Promise.resolve({ slug }),
    searchParams: Promise.resolve({}),
  });
  const ArticleView = await view();
  const shown = elements(tree).find((el) => el.type === ArticleView);
  assert.ok(shown, "the page renders the article");
  return ArticleView(shown.props as unknown as Parameters<typeof ArticleView>[0]);
}

test("the footer, the home page's Blog section and the breadcrumb lead to /blog", async () => {
  const { SiteFooter } = await import("@/components/layout/SiteFooter");
  const { Blog } = await import("@/components/sections/home/Blog");
  const ArticleView = await view();
  assert.ok(links(SiteFooter()).some(([href, label]) => href === "/blog" && label === "Blog"));
  assert.deepEqual(
    links(Blog()).map(([href]) => href),
    ["/blog", "/blog/agency-launch", "/blog/why-going-digital-is-hard"],
  );
  const crumbs = links(ArticleView({ article: ARTICLES[0], next: ARTICLES[1] }));
  assert.deepEqual(crumbs.slice(0, 2), [
    ["/", "Home"],
    ["/blog", "Blog"],
  ]);
});

test("a built-in article shows no sources", async () => {
  const tree = await open(ARTICLES[0].slug);
  assert.deepEqual(outward(tree), []);
  assert.ok(!headings(tree).includes("Sources"));
});

test("a database article ends with its sources, each web address once", async () => {
  await publish("with-sources", [
    { title: "Survey, Example Institute", url: "https://research.example/survey" },
    { title: "  ", url: " http://plain.example/notes " },
    { title: "The same page again", url: "https://research.example/survey" },
  ]);
  const tree = await open("with-sources");
  assert.ok(headings(tree).includes("Sources"));
  assert.deepEqual(outward(tree), [
    external("https://research.example/survey", "Survey, Example Institute"),
    external("http://plain.example/notes", "http://plain.example/notes"),
  ]);
});

test("an address that is not a web address never becomes a link", async () => {
  await publish("unsafe-sources", [
    { title: "Script", url: "javascript:alert(1)" },
    { title: "Data", url: "data:text/html,hello" },
    { title: "Mail", url: "mailto:someone@research.example" },
    { title: "Relative", url: "/admin" },
    { title: "Protocol-relative", url: "//research.example/x" },
    { title: "No address" } as ContentSource,
  ]);
  const tree = await open("unsafe-sources");
  assert.deepEqual(outward(tree), []);
  assert.ok(!headings(tree).includes("Sources"), "no heading over an empty list");
});

test("sources stored in an unexpected shape do not break the article", async () => {
  await publish("odd-sources", []);
  await q(`update growth.content set sources = '{"url":"https://x.example"}' where slug = $1`, [
    "odd-sources",
  ]);
  assert.deepEqual(outward(await open("odd-sources")), []);
});

test("an article that does not exist is not found, and a failing database is an error instead", async () => {
  await publish("there", []);
  await assert.rejects(open("not-there"), /NOT_FOUND/);
  await q("alter table growth.content rename to content_gone");
  try {
    // A 404 here would be cached over a page that exists.
    await assert.rejects(open("there"), /content/);
    assert.deepEqual(outward(await open(ARTICLES[0].slug)), [], "the built-in ones still render");
  } finally {
    await q("alter table growth.content_gone rename to content");
  }
});
