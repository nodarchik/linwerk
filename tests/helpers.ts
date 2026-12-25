import { randomBytes, randomInt } from "node:crypto";
import { Pool } from "pg";

export const db = new Pool({
  connectionString:
    process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/linwerk_test",
  max: 2,
});

export const visitor = () => ({
  "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`,
});
export const address = (tag = "t") => `${tag}-${randomBytes(6).toString("hex")}@example.com`;

export const contact = (over = {}) => ({
  name: "Test",
  email: address(),
  topic: "project",
  message: "Hello",
  ...over,
});
export const request = (over = {}) => ({
  name: "Test",
  email: address(),
  role: "Backend engineer, Go",
  count: "2",
  ...over,
});
export const application = (over = {}) => ({
  role: "senior-backend-engineer",
  first: "Ada",
  last: "Test",
  email: address(),
  cv: { name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") },
  ...over,
});

export const saved = async (email: string) =>
  (await db.query("select * from contact_messages where email = $1 order by id", [email])).rows;

export async function emailsFor(text: string) {
  const all: { key: string; to: string[]; text: string; subject: string }[] = await (
    await fetch("http://127.0.0.1:3299/emails")
  ).json();
  return all.filter((e) => JSON.stringify(e).includes(text));
}
