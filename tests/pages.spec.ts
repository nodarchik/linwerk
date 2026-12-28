import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const PAGES = [
  "/",
  "/services",
  "/industries",
  "/about",
  "/careers",
  "/careers/senior-backend-engineer",
  "/blog",
  "/blog/agency-launch",
  "/request",
  "/contact",
  "/technologies",
  "/security-compliance",
  "/privacy",
  "/privacy/prospects",
  "/terms",
  "/terms-of-use",
  "/cookies",
];

for (const path of [...PAGES, "/admin/login", "/thanks"])
  test(`${path} is accessible, fits the screen and logs no errors`, async ({ page }) => {
    const problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(String(e)));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(path, { waitUntil: "networkidle" });
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target).slice(0, 3)])).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
  });

test("every page has its own title, description and canonical address", async ({ request }) => {
  const seen = new Set<string>();
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const path of PAGES) {
    const html = await (await request.get(path)).text();
    const url = `https://linwerk.com${path === "/" ? "" : path}`;
    expect(html).toContain(`<link rel="canonical" href="${url}"/>`);
    expect(sitemap).toContain(`<loc>${url}</loc>`);
    for (const re of [/<title>(.*?)<\/title>/, /<meta name="description" content="(.*?)"/]) {
      const found = re.exec(html)?.[1] ?? "";
      expect(found.length).toBeGreaterThan(5);
      expect(seen, `${path}: ${found}`).not.toContain(found);
      seen.add(found);
    }
  }
});

test("every link inside the site leads somewhere", async ({ request }) => {
  const links = new Set<string>();
  for (const path of PAGES)
    for (const [, href] of (await (await request.get(path)).text()).matchAll(/ href="(\/[^"]*)"/g))
      if (!href.startsWith("/_next")) links.add(href.split("#")[0].replaceAll("&amp;", "&"));
  for (const href of links) expect((await request.get(href)).status(), href).toBe(200);
});

test("security headers", async ({ request }) => {
  const home = (await request.get("/")).headers();
  expect(home["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(home["x-content-type-options"]).toBe("nosniff");
  expect(home["x-powered-by"]).toBeUndefined();
  expect(home["strict-transport-security"]).toContain("max-age=");
  const txt = await (await request.get("/.well-known/security.txt")).text();
  expect(Date.parse(/Expires: (.*)/.exec(txt)![1])).toBeGreaterThan(Date.now());
  const admin = (await request.get("/admin")).headers()["content-security-policy"];
  expect(admin).toContain("'nonce-");
  expect(admin).not.toMatch(/script-src[^;]*'unsafe-inline'/);
});

test("the old pricing address still leads somewhere", async ({ request }) => {
  const res = await request.get("/pricing", { maxRedirects: 0 });
  expect([res.status(), res.headers().location]).toEqual([307, "/services"]);
});
