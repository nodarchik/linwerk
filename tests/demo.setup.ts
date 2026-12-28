import { expect, test as setup } from "@playwright/test";
import { expectSound } from "./panel-helpers";
import { db, visitor } from "./helpers";

// The panel's tests look at filled screens. The demo data is loaded as a person would do it, with the panel's own
// button, and stays for the rest of the run. It never reaches the public site and adds no messages of the forms.
setup("the demo data is loaded", async ({ browser }) => {
  setup.setTimeout(180_000);
  const context = await browser.newContext({ extraHTTPHeaders: visitor() });
  const page = await context.newPage();
  await page.goto("/admin/login");
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goto("/admin/pipeline", { waitUntil: "networkidle" });
  const loaded = page.getByText("Demo data is loaded");
  const load = page.getByRole("button", { name: "Load demo data" });
  await expect(loaded.or(load)).toBeVisible();
  if (await loaded.isVisible()) return; // a second run on the same database

  // The form for a company of one's own is only there while no demo data is loaded, so it is looked at now.
  await page.goto("/admin/pipeline/new", { waitUntil: "networkidle" });
  for (const width of [1280, 412]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ["The company", "How well it fits"])
      await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
    await expectSound(page);
  }

  await page.goto("/admin/pipeline", { waitUntil: "networkidle" });
  await load.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Load demo data" }).click();
  await expect(loaded).toBeVisible({ timeout: 150_000 });

  // LinkedIn notes are only written while named people may be contacted, which the demo data is loaded without.
  await db.query(
    `insert into growth.settings (key, value) values ('main', '{"outreach": {"namedContacts": true}}')
     on conflict (key) do update set value = growth.settings.value ||
       jsonb_build_object('outreach', coalesce(growth.settings.value->'outreach', '{}') || '{"namedContacts": true}')`,
  );
});
