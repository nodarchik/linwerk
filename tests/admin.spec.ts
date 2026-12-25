import { createHmac } from "node:crypto";
import { type Browser, expect, test } from "@playwright/test";
import { application, contact, db, request as engineers, saved, visitor } from "./helpers";

async function open(browser: Browser, password = "test-password") {
  const context = await browser.newContext({ extraHTTPHeaders: visitor() });
  const page = await context.newPage();
  await page.goto("/admin/messages");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  return { context, page };
}

const logged = async (id: number) =>
  (await db.query("select event from admin_log where message_id = $1", [id])).rows.map(
    (r) => r.event,
  );

test("a copied cookie is worthless after signing out", async ({ browser }) => {
  const { context, page } = await open(browser);
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  const cookies = await context.cookies();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Password")).toBeVisible();
  const thief = await browser.newContext();
  await thief.addCookies(cookies);
  const other = await thief.newPage();
  await other.goto("/admin");
  await expect(other.getByLabel("Password")).toBeVisible();
});

test("guessing stops after five tries, for that visitor only", async ({ browser }) => {
  const { page } = await open(browser, "wrong-1");
  await expect(page.getByText("Wrong password.")).toBeVisible();
  // all at once, from the same visitor
  const pages = await Promise.all(
    Array.from({ length: 7 }, async () => {
      const p = await page.context().newPage();
      await p.goto("/admin");
      await p.getByLabel("Password").fill("wrong");
      return p;
    }),
  );
  await Promise.all(
    pages.map(async (p) => {
      await p.getByRole("button", { name: "Sign in" }).click();
      await p.waitForURL(/wrong|wait/);
    }),
  );
  expect(pages.filter((p) => p.url().includes("wrong"))).toHaveLength(4);
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Too many tries.")).toBeVisible();
  const other = await open(browser);
  await expect(other.page.getByRole("heading", { name: "Messages" })).toBeVisible();
});

test("the panel finds, exports, serves and erases an application", async ({ browser, request }) => {
  const a = application({ note: "<script>alert(1)</script>" });
  await request.post("/api/apply", { multipart: a, headers: visitor() });
  const [{ id }] = await saved(a.email);
  expect((await request.get(`/admin/cv/${id}`)).status()).toBe(404);
  expect((await request.get("/admin/export")).status()).toBe(404);

  const { context, page } = await open(browser);
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.getByLabel("Name or email").fill(a.email);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("1 found")).toBeVisible();
  expect(page.url()).not.toContain("example.com");
  await expect(page.getByText("<script>alert(1)</script>")).toBeVisible();
  const cv = await context.request.get(`/admin/cv/${id}`);
  expect((await cv.body()).toString()).toBe("%PDF-1.4 test");
  expect(await (await context.request.get("/admin/export")).json()).toHaveLength(1);
  await page.getByText("Erase everything from this address").click();
  await page.getByRole("button", { name: "Yes, erase it all for good" }).click();
  await expect.poll(async () => (await saved(a.email)).length).toBe(0);
  expect(page.url()).not.toContain("example.com");
  const { rows } = await db.query("select event from admin_log where message_id = $1", [id]);
  expect(rows).toContainEqual({ event: "opened a CV" });
  expect(problems).toEqual([]);
});

test("deleting one message asks first", async ({ browser, request }) => {
  const c = contact();
  await request.post("/api/contact", { data: c, headers: visitor() });
  const { page } = await open(browser);
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  const [{ id }] = await saved(c.email);
  await page.goto(`/admin?m=${id}`);
  const sure = page.getByRole("button", { name: "Yes, delete it for good" });
  await expect(sure).toBeHidden();
  await page.getByText("Delete", { exact: true }).click();
  await sure.click();
  await expect(page.getByText("Nothing found.")).toBeVisible();
  expect(await saved(c.email)).toHaveLength(0);
  expect(await logged(id)).toContain("deleted a message");
});

test("an engineer request shows its answers, and marking it is logged", async ({
  browser,
  request,
}) => {
  const r = engineers({ count: "7", start: "Within a month" });
  await request.post("/api/request", { data: r, headers: visitor() });
  const [{ id }] = await saved(r.email);
  const { page } = await open(browser);
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await page.goto(`/admin/messages?m=${id}`);
  for (const [label, value] of [
    ["Role or stack", r.role],
    ["Engineers", "7"],
    ["Start", "Within a month"],
  ])
    await expect(page.locator(`dt:text-is("${label}") + dd`)).toHaveText(value);
  await page.getByRole("button", { name: "Mark read" }).click();
  await expect(page.getByRole("button", { name: "Mark unread" })).toBeVisible();
  expect(await logged(id)).toContain("marked a message");
});

test("with a second factor, the password alone does not open the panel", async ({ browser }) => {
  // RFC 6238 with the secret the second test server has, worked out here on its own
  const mac = (() => {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    return createHmac("sha1", "12345678901234567890").update(counter).digest();
  })();
  const code = String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
  const attempt = async (given: string) => {
    const page = await (await browser.newContext({ extraHTTPHeaders: visitor() })).newPage();
    await page.goto("http://localhost:3201/admin/messages");
    await page.getByLabel("Password").fill("test-password");
    await page.getByLabel("Code").fill(given);
    await page.getByRole("button", { name: "Sign in" }).click();
    return page;
  };
  await expect((await attempt("000000")).getByText("Wrong password or code.")).toBeVisible();
  const page = await attempt(code);
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  // the same code a second time
  await expect((await attempt(code)).getByText("Wrong password or code.")).toBeVisible();
});
