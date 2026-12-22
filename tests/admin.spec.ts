import { type Browser, expect, test } from "@playwright/test";
import { application, contact, saved, visitor } from "./helpers";

async function open(browser: Browser, password = "test-password") {
  const context = await browser.newContext({ extraHTTPHeaders: visitor() });
  const page = await context.newPage();
  await page.goto("/admin");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  return { context, page };
}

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
  expect((await request.get(`/admin/export?email=${a.email}`)).status()).toBe(404);

  const { context, page } = await open(browser);
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.getByLabel("Name or email").fill(a.email);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("1 found")).toBeVisible();
  await expect(page.getByText("<script>alert(1)</script>")).toBeVisible();
  const cv = await context.request.get(`/admin/cv/${id}`);
  expect((await cv.body()).toString()).toBe("%PDF-1.4 test");
  expect(await (await context.request.get(`/admin/export?email=${a.email}`)).json()).toHaveLength(
    1,
  );
  await page.getByText("Erase everything from this address").click();
  await page.getByRole("button", { name: "Yes, erase it all for good" }).click();
  await expect.poll(async () => (await saved(a.email)).length).toBe(0);
  expect(problems).toEqual([]);
});

test("deleting one message asks first", async ({ browser, request }) => {
  const c = contact();
  await request.post("/api/contact", { data: c, headers: visitor() });
  const { page } = await open(browser);
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await page.goto(`/admin?q=${c.email}`);
  const sure = page.getByRole("button", { name: "Yes, delete it for good" });
  await expect(sure).toBeHidden();
  await page.getByText("Delete", { exact: true }).click();
  await sure.click();
  await expect(page.getByText("Nothing found.")).toBeVisible();
  expect(await saved(c.email)).toHaveLength(0);
});
