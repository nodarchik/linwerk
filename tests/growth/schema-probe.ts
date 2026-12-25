/* Run as a process of its own by migrations.test.ts, as a new instance of the app: db() and ensureSchema() remember a
   success for as long as the process lives. It asks for the growth system's tables, then saves and lists a message of
   the website, and prints "ok" or the error for each. */

import { getPool } from "@/lib/server/db";
import { ensureSchema } from "@/lib/server/growth/db";
import { addMessage, listMessages } from "@/lib/server/messages";

const outcome = (work: Promise<unknown>) =>
  work.then(
    () => "ok",
    (err: Error) => err.message,
  );

async function website() {
  const id = await addMessage({
    name: "New Visitor",
    email: "new@visitor.example",
    topic: "project",
    details: [["Budget", "Open"]],
    message: "Hello",
  });
  const { messages } = await listMessages("", 1, id);
  if (messages[0]?.message !== "Hello") throw new Error("the message was not found again");
}

async function main() {
  const growth = await outcome(ensureSchema());
  process.stdout.write(JSON.stringify({ growth, website: await outcome(website()) }));
  await getPool().end();
}

void main();
