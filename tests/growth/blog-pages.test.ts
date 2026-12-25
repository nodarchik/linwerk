import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Suspense, type ReactElement, type ReactNode } from "react";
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

/** The articles whose cards a tree shows, in order. */
const cards = async (tree: ReactNode) => {
  const { ArticleCard } = await import("@/components/blog/ArticleCard");
  return elements(tree)
    .filter((el) => el.type === ArticleCard)
    .map((el) => el.props as unknown as Parameters<typeof ArticleCard>[0])
    .map((props) => links(ArticleCard(props))[0][0]);
};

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

const page = () => import("@/app/(site)/blog/[slug]/page");
const props = (slug: string) => ({
  params: Promise.resolve({ slug }),
  searchParams: Promise.resolve({}),
});

async function open(slug: string) {
  const tree = await (await page()).default(props(slug));
  const ArticleView = await view();
  const shown = elements(tree).find((el) => el.type === ArticleView);
  assert.ok(shown, "the page renders the article");
  return ArticleView(shown.props as unknown as Parameters<typeof ArticleView>[0]);
}

/** An address without an article: notFound() is thrown inside a boundary whose fallback, the 404 page, stays in the HTML. */
async function missing(slug: string) {
  const { NotFoundContent } = await import("@/components/layout/NotFoundContent");
  const [page404] = elements(await (await page()).default(props(slug)));
  const boundary = (page404.type as () => Element)();
  assert.equal(boundary.type, Suspense);
  assert.equal((boundary.props.fallback as Element).type, NotFoundContent);
  const [inside] = elements(boundary.props.children);
  assert.throws(inside.type as () => never, /NOT_FOUND/);
}

test("the footer, the home page's Blog section and the breadcrumb lead to /blog", async () => {
  const { SiteFooter } = await import("@/components/layout/SiteFooter");
  const { Blog } = await import("@/components/sections/home/Blog");
  const ArticleView = await view();
  assert.ok(links(SiteFooter()).some(([href, label]) => href === "/blog" && label === "Blog"));
  const section = await Blog();
  assert.deepEqual(links(section), [["/blog", "All articles"]]);
  assert.deepEqual(await cards(section), [
    "/blog/why-going-digital-is-hard",
    "/blog/agency-launch",
  ]);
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
  await missing("not-there");
  await q("alter table growth.content rename to content_gone");
  try {
    // A 404 here would be cached over a page that exists.
    await assert.rejects(open("there"), /content/);
    assert.deepEqual(outward(await open(ARTICLES[0].slug)), [], "the built-in ones still render");
  } finally {
    await q("alter table growth.content_gone rename to content");
  }
});

test("the home page shows the two newest articles, and opens when the database fails", async (t) => {
  const { Blog } = await import("@/components/sections/home/Blog");
  t.mock.method(console, "warn", () => {});
  await q("delete from growth.content");
  await publish("first-one", []);
  await publish("second-one", []);
  await q("update growth.content set published_at = '2026-12-01' where slug = 'first-one'");
  await q("update growth.content set published_at = '2026-12-08' where slug = 'second-one'");
  assert.deepEqual(await cards(await Blog()), ["/blog/second-one", "/blog/first-one"]);
  await q("alter table growth.content rename to content_gone");
  try {
    assert.equal((await cards(await Blog())).length, 2);
  } finally {
    await q("alter table growth.content_gone rename to content");
  }
  const home = readFileSync("src/app/(site)/page.tsx", "utf8");
  assert.match(home, /^export const revalidate = 3600;$/m, "so that such a page corrects itself");
});

test("a shared article shows its own title, summary, picture and date", async () => {
  const { generateMetadata } = await page();
  await publish("shared", []);
  await q(
    `update growth.content set summary = 'The summary of this one.', img = '/blog/going-digital.webp',
       published_at = '2026-12-01T10:00:00Z' where slug = 'shared'`,
  );
  const { title, description, openGraph, twitter, alternates } = await generateMetadata(
    props("shared"),
  );
  const own = { title: "Synthetic article shared", description: "The summary of this one." };
  assert.deepEqual({ title, description }, own);
  const images = [{ url: "/blog/going-digital.jpg", width: 1200, height: 600, alt: own.title }];
  assert.deepEqual(openGraph, {
    ...own,
    type: "article",
    siteName: "Linwerk",
    url: "/blog/shared",
    images,
    publishedTime: "2026-12-01T10:00:00.000Z",
  });
  assert.deepEqual(twitter, { ...own, card: "summary_large_image", images });
  assert.equal(alternates?.canonical, "/blog/shared");

  const builtIn = await generateMetadata(props(ARTICLES[0].slug));
  assert.equal(builtIn.openGraph?.description, ARTICLES[0].summary);
  assert.equal(
    (builtIn.openGraph as { publishedTime?: string }).publishedTime,
    "2026-11-03T00:00:00.000Z",
  );
});

test("the picture of every cover exists, and no other page announces the general text as its own", async () => {
  const { shareImage, siteMetadata } = await import("@/app/site-metadata");
  for (const { img } of ARTICLES) {
    const { url } = shareImage(img, "");
    assert.match(url, /\.jpg$/);
    assert.ok(existsSync(`public${url}`), url);
  }
  assert.ok(existsSync(`public${shareImage("/blog/unknown.webp", "").url}`));
  // Next fills both in from the description of the page, but only where the site has not set one.
  assert.ok(siteMetadata.description);
  assert.equal(siteMetadata.openGraph?.description, undefined);
  assert.equal(siteMetadata.twitter?.description, undefined);
});

test("an address no article can have is not found without a query, and its tab says so", async () => {
  const { generateMetadata } = await page();
  await q("alter table growth.content rename to content_gone");
  try {
    for (const slug of ["x\0y", "\0", "Capital", "a b", "a--b", "-a", "", "a/b", "a".repeat(71)]) {
      await missing(slug);
      assert.deepEqual(await generateMetadata(props(slug)), { title: "Page not found" });
    }
  } finally {
    await q("alter table growth.content_gone rename to content");
  }
  assert.deepEqual(await generateMetadata(props("well-formed")), { title: "Page not found" });
});
