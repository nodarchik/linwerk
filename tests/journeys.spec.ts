import { expect, test } from "@playwright/test";
import { address, saved, visitor } from "./helpers";

test.beforeEach(async ({ context }) => context.setExtraHTTPHeaders(visitor()));

test("request engineers, with a mistake first", async ({ page }) => {
  const email = address();
  await page.goto("/request");
  const send = page.locator("form").getByRole("button", { name: "Request engineers" });
  await send.click();
  await expect(page.getByText("Enter your name.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: false }).first()).toBeFocused();
  await page.getByLabel("Name").first().fill("Ada");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role or stack").fill("Data engineer");
  await page.getByLabel("How many engineers").fill("3");
  await send.click();
  await expect(page.getByRole("dialog")).toContainText("Request sent");
  expect((await saved(email))[0].details).toContainEqual(["Engineers", "3"]);
});

test("contact, with the topic taken from the link", async ({ page }) => {
  const email = address();
  await page.goto("/contact?type=consultation");
  await expect(page.getByLabel("Topic")).toHaveValue("consultation");
  await page.getByLabel("Name").fill("Ada");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("textbox", { name: "Message" }).fill("Hello");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("dialog")).toContainText("Message sent");
  expect((await saved(email))[0].topic).toBe("consultation");
});

test("apply for a role; keeping the CV is the applicant's choice", async ({ page }) => {
  const email = address();
  await page.goto("/careers/senior-backend-engineer");
  await page.getByRole("button", { name: "Apply for this role" }).click();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Last name").fill("Test");
  await page.getByLabel("Email").fill(email);
  await page.locator("input[type=file]").setInputFiles({
    name: "Ada CV.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4"),
  });
  await page.getByRole("button", { name: "Send application" }).click();
  await expect(page.getByText("Your application is in.")).toBeVisible();
  const [row] = await saved(email);
  expect([row.cv_name, row.consent_at]).toEqual(["Ada CV.pdf", null]);
});

test("the strip and the slides can be stopped", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Pause slides" }).click();
  await expect(page.getByRole("button", { name: "Play slides" })).toBeVisible();
  await page.getByRole("button", { name: "Pause animation" }).click();
  await expect(page.locator(".hiring-track")).toHaveCSS("animation-play-state", "paused");
});

test("Escape closes the phone menu", async ({ page, isMobile }) => {
  test.skip(!isMobile, "the menu is only on small screens");
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Menu" })).toBeFocused();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the contact form still sends, and explains a refusal", async ({ page }) => {
    const email = address();
    await page.goto("/contact");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("heading", { name: "Not sent" })).toBeVisible();
    await page.goto("/contact");
    await page.getByLabel("Name").fill("Ada");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Topic").selectOption("project");
    await page.getByRole("textbox", { name: "Message" }).fill("Hello");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("heading", { name: "Message sent" })).toBeVisible();
    expect(await saved(email)).toHaveLength(1);
  });
});
