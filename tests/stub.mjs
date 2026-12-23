// Plays Resend and Turnstile. Emails to or about an address with "resend-down" fail; the token "good" passes.
import { createServer } from "node:http";

const emails = [];
createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const reply = (status, data) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (req.url === "/siteverify") {
    const token = new URLSearchParams(body).get("response");
    return token === "outage" ? reply(503, {}) : reply(200, { success: token === "good" });
  }
  if (req.method === "GET") return reply(200, emails);
  if (body.includes("resend-down")) return reply(500, {});
  emails.push({ key: req.headers["idempotency-key"], ...JSON.parse(body) });
  reply(200, { id: "x" });
}).listen(3299, "127.0.0.1");
