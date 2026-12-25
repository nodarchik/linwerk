import { defineConfig, devices } from "@playwright/test";

// The tests run against the production build (`npm run build` first) and write to this database: never a real one.
const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/linwerk_test";
const STUB = "http://127.0.0.1:3299";
const env = {
  DATABASE_URL,
  ADMIN_PASSWORD: "test-password",
  RESEND_API_KEY: "test",
  RESEND_API_URL: `${STUB}/emails`,
  TURNSTILE_VERIFY_URL: `${STUB}/siteverify`,
  CRON_SECRET: "test-cron",
  RETENTION_DELETE: "1",
  TRUST_PROXY: "1", // the tests play the proxy: each visitor sets its own x-forwarded-for
};

export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.ts", // the *.test.ts files are the node tests (npm run test:growth)
  fullyParallel: true,
  workers: 3,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL: "http://localhost:3200", trace: "retain-on-failure" },
  projects: [
    { name: "desktop", testIgnore: /panel\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
    { name: "phone", testMatch: /(pages|journeys)\.spec\.ts/, use: { ...devices["Pixel 7"] } },
    // The panel's screens are only worth looking at when they are filled, so the demo data is loaded first. Only the
    // panel projects wait for it: the website's tests neither depend on it nor fall with it.
    { name: "demo", testMatch: /demo\.setup\.ts/, use: { ...devices["Desktop Chrome"] } },
    {
      name: "panel",
      testMatch: /panel\.spec\.ts/,
      dependencies: ["demo"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "panel-phone",
      testMatch: /panel\.spec\.ts/,
      dependencies: ["demo"],
      use: { ...devices["Pixel 7"] },
    },
  ],
  webServer: [
    { command: "node tests/stub.mjs", url: `${STUB}/emails` },
    { command: "npx next start -p 3200", url: "http://localhost:3200/api/health", env },
    {
      // the same site with the bot check and the second factor switched on
      command: "npx next start -p 3201",
      url: "http://localhost:3201/robots.txt",
      env: {
        ...env,
        TURNSTILE_SECRET_KEY: "test",
        // base32 of the key in RFC 6238's examples
        ADMIN_TOTP_SECRET: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      },
    },
  ],
});
