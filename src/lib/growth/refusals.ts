/*
 * What a mail server's refusal is about. A mailbox sends through its own provider, whose server answers for two sides at
 * once: "this address does not exist" and "your account may not send any more" arrive at the same point and mostly with
 * the same three digits. Taking the second for the first puts people on the do-not-contact list for our own limit.
 */

/**
 * address: the recipient's address does not exist or takes no mail. account: our own mailbox, which would be refused for
 * every other email as well. other: anything else, such as a policy or a full mailbox, or words that say neither.
 */
export type RefusalCause = "address" | "account" | "other";

/** An enhanced status code (RFC 3463), and not a part of an IP address or of a version. */
const CODE = /(?<![\d.])([245])\.(\d{1,3})\.(\d{1,3})(?!\.?\d)/g;

/** 5.1.7 and 5.1.8: our address as the sender. 5.1.90, x.4.5 and 5.4.6: a limit. 5.7.5xx and 5.7.7xx: the tenant. */
const ACCOUNT_CODE = /^(5\.1\.(7|8|90)|[45]\.4\.5|5\.4\.6|5\.7\.[57]\d\d)$/;
const ADDRESS_CODE = /^5\.(1\.([0-3]|6|10)|2\.1)$/;

/** The limit is on what the recipient receives, which is no trouble of ours and no fault of the address. */
const RECEIVES_TOO_MUCH = /\breceiv(es|ing) (e?-?mail|messages) (at a rate|too)\b/i;

/** The size of one message, which has a limit too. */
const SIZE = /\bsize\b|\btoo (large|big|long)\b/i;

const LIMIT = [
  /\b(sending|send|outgoing|outbound|recipients?|messages?|e-?mails?|daily|hourly|submission)\b(\W+\w+){0,3}?\W+(limits?|quota)\b/i,
  /\b(limits?|quota)\b(\W+\w+){0,2}?\W+(sending|outgoing|outbound|recipients|messages|e-?mails)\b/i,
];

/**
 * Our own address as the one that is refused, in the ways servers name it. Such an answer often gives the reason in the
 * same words, and with the same code, as one about a recipient: "5.1.1 Sender address rejected: User unknown".
 */
const OUR_ADDRESS = new RegExp(
  [
    String.raw`(?<![\w.-])(?:(?:sender|sending|from|envelope[- ](?:from|sender))(?: e-?mail)? address`,
    String.raw`|(?:return[- ]path|envelope[- ]sender)(?: address)?)`,
    String.raw`:?(?: <?[^\s<>]{1,100}@[^\s<>]{1,100}>?:?)?(?: (?:is|was|has been))? `,
    String.raw`(?:(?:(?:could|can|may|must|does|will) )?(?:not|cannot|can['’]t|couldn['’]t)(?: be)? (?:an? )?`,
    String.raw`(?:allowed|accepted|permitted|valid|verified|exist|found|known)`,
    String.raw`|rejected|refused|denied|invalid|unknown|unverified|doesn['’]t exist)\b`,
  ].join(""),
  "i",
);

const ACCOUNT = [
  /\brate[- ]?limit|\bsending rate\b|\bthrottl/i,
  /\bper (second|minute|hour|day)\b/i,
  /\btoo many (e-?mails|messages|recipients|connections|sessions|requests|log-?ins)\b/i,
  /\b(account|tenant|subscription|outgoing|outbound|sending)\b[^.;\n]{0,50}\b(suspended|blocked|locked|restricted|banned)\b/i,
  /\b(suspended|blocked|locked|restricted|banned)\b[^.;\n]{0,20}\b(account|from sending)\b/i,
  // Not as part of a host's name, which servers like to quote.
  /(?<![\w.-])relay(ing|ed)?(?![\w-]*\.\w)\b/i,
  /authenticat|\bsmtp auth\b/i,
  // The address that is unknown or refused may be ours, which some servers say only once the recipient was named.
  /\bsender( address)? (is )?(rejected|refused|denied|invalid|unknown|unavailable|not (found|known|valid)|does not exist)\b/i,
  /\b(invalid|unknown|non-?existent) sender\b/i,
  OUR_ADDRESS,
  /\b(sender verif|permissions? to send as|not (allowed|authori[sz]ed|permitted) to send\b)/i,
];

const PERSON = "(user|recipient|mailbox|address|addressee|account|local part)";
const ADDRESS = [
  new RegExp(`\\bno such (\\w+ )?${PERSON}\\b`, "i"),
  new RegExp(`\\b(unknown|invalid|non-?existent) (\\w+ )?${PERSON}\\b`, "i"),
  new RegExp(
    `\\b${PERSON}\\b[^.;\\n]{0,80}\\b(unknown|invalid|not found|unavailable|no longer exists?|(does not|doesn't|do not|don't|not) exist)\\b`,
    "i",
  ),
  new RegExp(`\\bnot a (valid|known) ${PERSON}\\b`, "i"),
];
/** The same in words that leave no doubt, whatever code stands beside them. */
const NOBODY =
  /\bno such (user|recipient|mailbox)\b|\b(unknown (user|recipient|mailbox)|(user|recipient|mailbox)( is)? (unknown|unavailable|not found|(does not|doesn't) exist))\b/i;
/**
 * A list, a filter or the address of a server: what is refused is the email or where it comes from. Not in the name or
 * in the bracketed address of the server that answered, which a notice quotes: "host mx.firm.example[192.0.2.1] said".
 */
const FILTERED =
  /(?<![\w.-])(block-?list|black-?list|deny-?list|rbl|dnsbl|pbl|spamhaus|reputation|spam|filter(s|ed|ing)?|policy|blocked|IP)\b(?![\w-]*\.\w)|(?<![\d.[(])\b\d{1,3}(\.\d{1,3}){3}(?![\d.])/i;

/**
 * What a refusal is about, from the server's words including the enhanced code. In doubt it is "other": a person is
 * suppressed for "address" and a mailbox rests for "account".
 */
export function causeOfRefusal(text: string): RefusalCause {
  const codes = Array.from(text.matchAll(CODE), ([code]) => code);
  if (codes.some((c) => ACCOUNT_CODE.test(c))) return "account";
  if (RECEIVES_TOO_MUCH.test(text)) return "other";
  const account =
    ACCOUNT.some((w) => w.test(text)) || (!SIZE.test(text) && LIMIT.some((w) => w.test(text)));
  if (codes.some((c) => ADDRESS_CODE.test(c))) {
    // 5.1.0 only says "something about an address", which may be ours. The others are certain, unless the words name
    // the sender's.
    const vague = codes.every((c) => !ADDRESS_CODE.test(c) || c === "5.1.0");
    if (OUR_ADDRESS.test(text) || (vague && account)) return "account";
    return vague && FILTERED.test(text) ? "other" : "address";
  }
  // The state of the recipient's mailbox: a "quota" or a "limit" in these words is theirs.
  if (codes.some((c) => /^[45]\.2\./.test(c))) return "other";
  if (account) return "account";
  // Microsoft 365 refuses an address it does not know with 5.4.1, and others give a code for policy or for a protocol
  // error to the plainest words.
  if (
    codes.includes("5.4.1") &&
    /\brecipient address rejected\b/i.test(text) &&
    !FILTERED.test(text)
  )
    return "address";
  if (
    codes.some((c) => c === "5.5.0" || c === "5.7.1") &&
    NOBODY.test(text) &&
    !FILTERED.test(text)
  )
    return "address";
  // x.0.0 is what a server says that has no code to give.
  const none = codes.every((c) => c.endsWith(".0.0"));
  return none && ADDRESS.some((w) => w.test(text)) ? "address" : "other";
}
