import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";

// An address nobody has asked for yet, so that the first answer is rendered and the second comes from the cache.
const unknown = () => `/blog/no-such-article-${randomBytes(4).toString("hex")}`;

for (const javaScriptEnabled of [false, true])
  test.describe(javaScriptEnabled ? "with JavaScript" : "without JavaScript", () => {
    test.use({ javaScriptEnabled });

    test("an unknown article shows the site's 404 page", async ({ page }) => {
      const path = unknown();
      for (const from of ["rendered", "cached"]) {
        const answer = await page.goto(path);
        expect(answer?.status(), from).toBe(404);
        await expect(page).toHaveTitle("Page not found · Linwerk");
        await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
          "content",
          "noindex",
        );
        await expect(page.getByRole("banner")).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
        await expect(page.getByRole("contentinfo")).toBeVisible();
      }
      await page.getByRole("link", { name: "Back to home" }).click();
      await expect(page).toHaveURL("/");
    });
  });

test("the 404 of an unknown article is in the HTML and is sent like that of any other page", async ({
  request,
}) => {
  const article = await request.get(unknown());
  const career = await request.get("/careers/no-such-role");
  expect([article.status(), career.status()]).toEqual([404, 404]);
  const main = /<main>[^]*?<\/main>/;
  const shown = main.exec(await article.text())?.[0];
  expect(shown).toContain("Page not found");
  expect(shown).toBe(main.exec(await career.text())?.[0]);
  const policy = "content-security-policy";
  expect(article.headers()[policy]).toBe(career.headers()[policy]);
});
