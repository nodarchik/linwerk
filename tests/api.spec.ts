import { expect, test } from "@playwright/test";
import {
  address,
  application,
  contact,
  db,
  emailsFor,
  request as wanted,
  saved,
  visitor,
} from "./helpers";

const cron = { authorization: "Bearer test-cron" };

test("each form saves a valid message and emails the team and the sender", async ({ request }) => {
  const c = contact();
  const r = wanted({ seniority: "Senior", start: "Later" });
  const a = application({ note: "Hi" });
  expect((await request.post("/api/contact", { data: c, headers: visitor() })).status()).toBe(200);
  expect((await request.post("/api/request", { data: r, headers: visitor() })).status()).toBe(200);
  expect((await request.post("/api/apply", { multipart: a, headers: visitor() })).status()).toBe(
    200,
  );
  for (const { email } of [c, r, a]) {
    await expect.poll(async () => (await saved(email))[0]?.emailed).toBe(true);
    await expect.poll(async () => (await emailsFor(email)).length).toBe(2);
  }
  expect((await saved(r.email))[0].details).toContainEqual(["Engineers", "2"]);
  const receipt = (await emailsFor(c.email)).find((e) => e.to.includes(c.email));
  expect(JSON.stringify(receipt)).not.toContain(c.message);
  const notice = (await emailsFor(a.email)).find((e) => !e.to.includes(a.email));
  expect(notice).not.toHaveProperty("attachments");
});

test("bad input is refused, never a server error", async ({ request }) => {
  const send = async (path: string, data: string | object) =>
    (
      await request.post(path, {
        data: typeof data === "string" ? Buffer.from(data) : data,
        headers: { ...visitor(), "content-type": "application/json" },
      })
    ).status();
  for (const path of ["/api/contact", "/api/request"])
    for (const body of ["null", "[]", "1", "{", ""]) expect(await send(path, body)).toBe(400);
  for (const topic of ["toString", "constructor", "request"])
    expect(await send("/api/contact", contact({ topic }))).toBe(400);
  for (const count of ["0", "-1", "1.5", "x", ""])
    expect(await send("/api/request", wanted({ count }))).toBe(400);
  expect(await send("/api/request", wanted({ seniority: "King" }))).toBe(400);
  expect(await send("/api/contact", contact({ message: "x".repeat(100_000) }))).toBe(413);
  for (const email of ["a,b@x.co", '"x"<a@b.co>', "a@b", "a@b.co\nbcc:c@d.co"])
    expect(await send("/api/contact", contact({ email }))).toBe(400);
  const nul = contact({ message: "a\0b" });
  expect(await send("/api/contact", nul)).toBe(200);
  expect((await saved(nul.email))[0].message).toBe("ab");
});

test("a CV must be what its name says", async ({ request }) => {
  const cv = { name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ not a pdf") };
  const post = async (over: object) =>
    (
      await request.post("/api/apply", { multipart: application(over), headers: visitor() })
    ).status();
  expect(await post({ cv })).toBe(400);
  expect(await post({ cv: { ...cv, name: "cv.exe" } })).toBe(400);
  expect(await post({ cv: { ...cv, buffer: Buffer.alloc(5 * 1024 * 1024) } })).toBe(413);
  expect(await post({ role: "nobody" })).toBe(400);
  const docx = (content: string) => ({
    name: "cv.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(`PK\x03\x04${content}`),
  });
  expect(await post({ cv: docx("anything") })).toBe(400);
  expect(await post({ cv: docx("word/document.xml word/vbaProject.bin") })).toBe(400);
  expect(await post({ cv: docx("word/document.xml") })).toBe(200);
});

test("a form posted from another site is refused", async ({ request }) => {
  for (const origin of ["https://evil.example", "null"]) {
    const res = await request.post("/api/contact", {
      data: contact(),
      headers: { ...visitor(), origin },
    });
    expect(res.status()).toBe(403);
  }
});

test("one visitor's flood stops that visitor only", async ({ request }) => {
  const headers = visitor();
  const all = await Promise.all(
    Array.from({ length: 20 }, () => request.post("/api/contact", { data: contact(), headers })),
  );
  expect(all.filter((r) => r.status() === 200)).toHaveLength(5);
  expect(all.filter((r) => r.status() === 429)).toHaveLength(15);
  // the same visitor may still use another form, and others may use this one
  expect((await request.post("/api/request", { data: wanted(), headers })).status()).toBe(200);
  expect(
    (await request.post("/api/contact", { data: contact(), headers: visitor() })).status(),
  ).toBe(200);
});

test("addresses in one IPv6 network count as one visitor", async ({ request }) => {
  const net = Math.floor(Math.random() * 0xffff).toString(16);
  const codes = [];
  for (let i = 1; i <= 6; i++) {
    const headers = { "x-forwarded-for": `2001:db8:${net}:1::${i}` };
    codes.push((await request.post("/api/contact", { data: contact(), headers })).status());
  }
  expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
});

test("the bot check refuses bad tokens and lets leads through when it is down", async ({
  request,
}) => {
  const post = async (token?: string) =>
    (
      await request.post("http://localhost:3201/api/contact", {
        data: contact({ "cf-turnstile-response": token }),
        headers: visitor(),
      })
    ).status();
  expect(await post()).toBe(403);
  expect(await post("forged")).toBe(403);
  expect(await post("good")).toBe(200);
  expect(await post("outage")).toBe(200);
});

// one after the other: both run the daily job, which works on every message
test.describe.serial("the daily job", () => {
  test("a failed email is kept, planned again and given up on after six tries", async ({
    request,
  }) => {
    const email = address("resend-down");
    await request.post("/api/contact", { data: contact({ email }), headers: visitor() });
    await expect.poll(async () => (await saved(email))[0].last_error).toContain("500");
    let [row] = await saved(email);
    expect(row.emailed).toBe(false);
    expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now());
    await db.query(
      "update contact_messages set email_attempts = 5, next_attempt_at = now() where id = $1",
      [row.id],
    );
    await request.get("/api/cron", { headers: cron });
    await expect.poll(async () => (await saved(email))[0].next_attempt_at).toBeNull();
    // and one that is due again is sent once it can be
    await db.query(
      "update contact_messages set email = 'back-' || id || '@example.com', email_attempts = 1, next_attempt_at = now() where id = $1",
      [row.id],
    );
    await request.get("/api/cron", { headers: cron });
    await expect
      .poll(async () => (await saved(`back-${row.id}@example.com`))[0].emailed)
      .toBe(true);
    [row] = await saved(`back-${row.id}@example.com`);
    expect(row.next_attempt_at).toBeNull();
  });

  test("deletion dates follow the policy and the daily job keeps to them", async ({ request }) => {
    const yes = application({ keep: "on" });
    const no = application();
    const c = contact();
    await request.post("/api/apply", { multipart: yes, headers: visitor() });
    await request.post("/api/apply", { multipart: no, headers: visitor() });
    await request.post("/api/contact", { data: c, headers: visitor() });
    const days = (row: { delete_after: Date }) =>
      Math.round((row.delete_after.getTime() - Date.now()) / 86_400_000);
    const [agreed] = await saved(yes.email);
    expect(days(agreed)).toBe(365);
    expect(agreed.consent_text).toContain("12 months");
    const [refused] = await saved(no.email);
    expect([refused.delete_after, refused.consent_at]).toEqual([null, null]);
    expect(days((await saved(c.email))[0])).toBe(730);

    await db.query("update contact_messages set delete_after = now() where id = $1", [agreed.id]);
    expect((await request.get("/api/cron")).status()).toBe(404);
    expect(await saved(yes.email)).toHaveLength(1);
    expect((await request.get("/api/cron", { headers: cron })).status()).toBe(200);
    expect(await saved(yes.email)).toHaveLength(0);
    expect(await saved(c.email)).toHaveLength(1);
  });
});

test("the form cannot be used to fill a stranger's inbox", async ({ request }) => {
  const email = address();
  for (let i = 0; i < 3; i++)
    await request.post("/api/contact", { data: contact({ email }), headers: visitor() });
  await expect.poll(async () => (await saved(email)).filter((m) => m.emailed).length).toBe(3);
  // three notices to the team; the receipts follow them
  await expect.poll(async () => (await emailsFor(email)).length).toBe(4);
  await new Promise((r) => setTimeout(r, 500));
  expect((await emailsFor(email)).filter((e) => e.to.includes(email))).toHaveLength(1);
});
