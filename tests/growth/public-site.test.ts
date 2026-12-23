import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/growth/unsubscribe/route";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { q } from "@/lib/server/growth/db";
import { unsubscribeToken } from "@/lib/server/growth/mail/unsubscribe";
import { createContent, markPublished } from "@/lib/server/growth/store/content";
import * as crm from "@/lib/server/growth/store/crm";
import { resetDatabase } from "./helpers";

/* The public site's side of the growth system: the unsubscribe endpoint and the sitemap. The pages themselves need
   a running Next server and are checked by hand. */

const EMAIL = "test.person@prospect.example";

before(resetDatabase);
beforeEach(async () => {
  process.env.GROWTH_SECRET = "test-secret-that-is-long-enough";
  await q(`truncate growth.companies, growth.contacts, growth.suppressions, growth.events, growth.content
    restart identity cascade`);
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

async function person() {
  const { company } = await crm.upsertCompany({
    name: "Prospect",
    domain: "prospect.example",
    source: "test",
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    email: EMAIL,
  });
  return { id: contact.id, token: unsubscribeToken(contact.id, EMAIL) };
}

const request = (query: Record<string, string>, init?: { method: string; body?: string }) =>
  new NextRequest(
    `https://linwerk.example/api/growth/unsubscribe?${new URLSearchParams(query)}`,
    init && {
      ...init,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    },
  );
/** What a mail client sends (RFC 8058). */
const oneClick = (query: Record<string, string>) =>
  POST(request(query, { method: "POST", body: "List-Unsubscribe=One-Click" }));

const suppressed = async () => (await crm.listSuppressions()).map((s) => [s.value, s.reason]);

test("one click from a mail client unsubscribes the person, and a second one changes nothing", async () => {
  const { id, token } = await person();
  for (let i = 0; i < 2; i++) {
    const res = await oneClick({ t: token });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "");
  }
  assert.deepEqual(await suppressed(), [[EMAIL, "unsubscribed"]]);
  assert.equal((await crm.getContact(id))?.status, "unsubscribed");
});

test("a forged token, an unknown person and no token at all get the same empty 400", async () => {
  const { id, token } = await person();
  const signature = token.split(".")[1];
  for (const t of [
    `${id}.${"A".repeat(signature.length)}`,
    `${id + 1}.${signature}`,
    "nonsense",
    "",
  ]) {
    const res = await oneClick({ t });
    assert.equal(res.status, 400, `token ${t}`);
    assert.equal(await res.text(), "");
  }
  assert.deepEqual(await suppressed(), []);
  assert.equal((await crm.getContact(id))?.status, "new");
});

test("GET, which mail scanners send, only leads to the page", async () => {
  const { id, token } = await person();
  const res = GET(request({ t: token }));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("location"), `/unsubscribe?t=${token}`);
  assert.deepEqual(await suppressed(), []);
  assert.equal((await crm.getContact(id))?.status, "new");
});

test("the page's form unsubscribes and is sent back to the page", async () => {
  const { token } = await person();
  const res = await POST(request({ t: token, from: "page" }, { method: "POST" }));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `/unsubscribe?t=${token}`);
  assert.deepEqual(await suppressed(), [[EMAIL, "unsubscribed"]]);
});

test("without GROWTH_SECRET a genuine token is not called invalid", async (t) => {
  const { token } = await person();
  t.mock.method(console, "error", () => {});
  delete process.env.GROWTH_SECRET;
  assert.equal((await oneClick({ t: token })).status, 503);
  const res = await POST(request({ t: token, from: "page" }, { method: "POST" }));
  assert.equal(res.headers.get("location"), `/unsubscribe?t=${token}&failed=1`);
  assert.deepEqual(await suppressed(), []);
});

test("the sitemap lists a post once it is published, and nothing that robots.txt closes", async () => {
  const post = await createContent({
    channel: "blog",
    status: "approved",
    title: "Test post",
    slug: "test-post",
    body: ["Test text."],
  });
  const address = "https://linwerk.com/blog/test-post";
  const urls = async () => (await sitemap()).map((entry) => entry.url);
  assert.ok(!(await urls()).includes(address));
  await markPublished(post.id);
  const listed = await urls();
  assert.ok(listed.includes(address));
  assert.ok(listed.includes("https://linwerk.com/blog/agency-launch"));
  assert.ok(listed.includes("https://linwerk.com/"));
  assert.equal(new Set(listed).size, listed.length);

  const { rules } = robots();
  const closed = Array.isArray(rules) ? [] : [rules.disallow ?? []].flat();
  assert.deepEqual(closed, ["/admin", "/api", "/unsubscribe"]);
  for (const url of listed) {
    assert.ok(!closed.some((path) => new URL(url).pathname.startsWith(path)), url);
  }
});
