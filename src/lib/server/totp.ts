import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

const STEP = 30;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function fromBase32(text: string): Buffer {
  const bits = [...text.toUpperCase().replace(/[\s=]/g, "")]
    .map((c) => {
      const n = ALPHABET.indexOf(c);
      if (n < 0) throw new Error("ADMIN_TOTP_SECRET is not base32");
      return n.toString(2).padStart(5, "0");
    })
    .join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

/** The six digits an authenticator app shows for time step `step` (RFC 6238). */
function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The time step a code belongs to, or null when it is wrong. One step either way allows for clocks that differ. */
export function matchCode(secret: string, given: string, now = Date.now()): number | null {
  const code = given.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 1000 / STEP);
  for (const s of [step, step - 1, step + 1])
    if (timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(code))) return s;
  return null;
}
