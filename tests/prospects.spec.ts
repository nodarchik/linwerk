import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

// The people who open this page come from an email, often on a phone, and the breadcrumb is the first line they see.
test("the breadcrumb of the notice for business contacts fits a phone", async ({ page }) => {
  await page.goto("/privacy/prospects");
  const trail = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(trail.locator('[aria-current="page"]')).toHaveText("Business contacts");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "How we handle business contact details",
  );
  expect(
    await trail.locator("ol").evaluate((line) => line.scrollWidth - line.clientWidth),
  ).toBeLessThanOrEqual(0);
});

test("the notice says that we look at a company before we write", async ({ page }) => {
  await page.goto("/privacy/prospects");
  await expect(
    page.getByText(
      "Before we decide whether to write to you, we may look at your company’s website",
    ),
  ).toBeVisible();
  await expect(page.getByText("Dates that matter for when we write")).toBeVisible();
});
