import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ExternalLink, isWebAddress } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { dayLabel } from "@/lib/admin/format";
import type { Finding, ResearchBrief } from "@/lib/growth/types";
import { cn } from "@/lib/utils";

/**
 * What the research stands next to. It decides the heading, what is said when there is none, and who asked for it.
 * "older" is the research an answer was written with, folded under the one that is newer.
 */
export type BriefBeside = "message" | "answer" | "older" | "note" | "company";

const NONE: Record<BriefBeside, string> = {
  message: "No research was done for this message. It cannot be approved.",
  note: "No research was done for this note. It may not be sent, so reject or dismiss it.",
  answer: "No research on this company yet. You can still answer.",
  older: "This research has been deleted since.",
  company: "No message has been researched for this company yet.",
};
const NOTE_TO_ASK_AGAIN = "No research was done for this note. Ask again, or dismiss it.";

/** From this age on, in days, the panel says how old the research is. */
const OLD = 14;
const ageInDays = (at: Date) => Math.floor((Date.now() - at.getTime()) / 86_400_000);

/** "14 Dec 2026", "Dec 2026" or "2026", as exactly as the page gave it. Anything else is shown as it is. */
function dateLabel(date: string): ReactNode {
  const [, year, month, day = "01"] = /^(\d{4})-(\d\d)(?:-(\d\d))?$/.exec(date) ?? [];
  if (!year || Number.isNaN(Date.parse(`${year}-${month}-${day}`))) return <bdi>{date}</bdi>;
  const label = `${dayLabel(`${year}-${month}-${day}`)} ${year}`;
  return date.length > 7 ? label : label.replace(/^\d+ /, "");
}

/** The site an address leads to, or null when it is no web address. */
function siteOf(url: string): string | null {
  return isWebAddress(url) && URL.canParse(url)
    ? new URL(url).hostname.replace(/^www\./, "")
    : null;
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2 text-warning">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** What the page says in its own words: only this was compared with it, and the fact above may say more. */
function Words({
  finding: { quote, sentence, checked, longer },
  approving,
}: {
  finding: Finding;
  approving: boolean;
}) {
  // On one line: a break in a quote could make a part of it look like a line of the panel.
  const text = ((checked && sentence?.trim()) || quote).replace(/\s+/g, " ").trim();
  if (!text) return null;
  return (
    <>
      <p className="text-muted-foreground">
        {checked ? "The page says" : "Quote given by the agent, not checked"}: “<bdi>{text}</bdi>”
      </p>
      {longer && (
        <Warning>
          The sentence goes on on the page. Read it there before you{" "}
          {approving ? "approve" : "rely on this"}.
        </Warning>
      )}
    </>
  );
}

/**
 * Each thing found, with the words, the date and the page behind it. Texts from the web and from the agent stand in
 * <bdi>: a character in them that turns the direction of text round then cannot reverse the site beside them.
 */
function Findings({ items, approving }: { items: Finding[]; approving: boolean }) {
  return (
    // The part around it keeps line breaks. Here one could make a part of a text look like a line of the panel.
    <ul className="flex flex-col gap-2.5 whitespace-normal">
      {items.map((f, i) => (
        <li key={i}>
          <p>
            <bdi>{f.fact}</bdi>
          </p>
          <Words finding={f} approving={approving} />
          <p className="text-muted-foreground">
            {f.date ? dateLabel(f.date) : "No date confirmed"} ·{" "}
            <ExternalLink href={f.url}>
              <bdi>{siteOf(f.url) ?? f.url}</bdi>
            </ExternalLink>
          </p>
          {!f.checked && (
            <Warning>
              This page could not be read by the check. Open it before you rely on this.
            </Warning>
          )}
          {f.unnamed && (
            <Warning>
              This page does not name the company. Make sure that it is about them before you rely
              on this.
            </Warning>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * What an agent found out before it wrote: on the card of a draft, in a to-do and on the company's page. Everything in
 * it came from the web or from a model, so it is shown as plain text, and a link leads to the web or is no link.
 */
export function Brief({
  brief,
  beside,
  person,
  level = 3,
  renewable,
  stopped = false,
  remark,
  className,
}: {
  brief: ResearchBrief | null;
  beside: BriefBeside;
  /** The name of the person it was done for, for "About {name}". */
  person?: string | null;
  /** The level of its heading: one below the title it stands under. On the company's page the panel is the heading. */
  level?: 3 | 4;
  /**
   * Whether newer research can be had from where it stands: for a message or a note by asking again, elsewhere by having
   * the company researched. Without it nothing here tells the owner to do so.
   */
  renewable: boolean;
  /** Whether a stop holds the message it stands beside, so that its card has no Approve. */
  stopped?: boolean;
  /** What there is to say about it as a whole, under its heading. */
  remark?: ReactNode;
  className?: string;
}) {
  const titled = beside !== "company" && beside !== "older";
  const Title = `h${level}` as const;
  // On the company's page its parts stand directly under the panel.
  const PartTitle = beside === "company" ? Title : (`h${level === 3 ? 4 : 5}` as const);
  const part = (title: string, children: ReactNode) => (
    <section className="min-w-0">
      <PartTitle className="text-muted-foreground">{title}</PartTitle>
      <div className="mt-0.5 whitespace-pre-line">{children}</div>
    </section>
  );
  // A note and a company have no Approve, and an answer has none in the Inbox.
  const approving = beside === "message" && !stopped;
  const age = brief ? ageInDays(brief.created_at) : 0;
  // Next to an answer or on the company's page, what was asked for was another message.
  const asked = beside === "message" || beside === "note" ? (brief?.owner_note ?? null) : null;

  return (
    <div className={cn("flex max-w-prose min-w-0 flex-col gap-3 text-sm wrap-anywhere", className)}>
      {(titled || brief) && (
        <div>
          {titled && (
            <Title className="font-semibold">
              {beside === "answer" ? "Latest research on this company" : "Research"}
            </Title>
          )}
          {brief && (
            <p className="text-muted-foreground">
              Researched <Time at={brief.created_at} />
            </p>
          )}
          {remark && <p className="mt-1">{remark}</p>}
        </div>
      )}
      {!brief &&
        (beside === "message" || beside === "note" ? (
          <Warning>{beside === "note" && renewable ? NOTE_TO_ASK_AGAIN : NONE[beside]}</Warning>
        ) : (
          <p className="text-muted-foreground">{NONE[beside]}</p>
        ))}
      {brief && (
        <>
          {/* Beside newer research its age is no reason to do anything. */}
          {age > OLD && beside !== "older" && (
            <Warning>
              This research is {age} days old.
              {/* Another answer brings no new research, and on the company's page there is no message to ask for again. */}
              {renewable &&
                (beside === "message" || beside === "note"
                  ? " Ask again if something may have changed."
                  : " Have the company researched again if something may have changed.")}
            </Warning>
          )}
          {asked !== null &&
            (asked.trim() ? part("You asked for this", asked) : <p>You asked for this message.</p>)}
          {brief.what_they_do && part("What they do", <bdi>{brief.what_they_do}</bdi>)}
          {part(
            "What happened lately",
            brief.findings.length ? (
              <Findings items={brief.findings} approving={approving} />
            ) : (
              "No recent news was found."
            ),
          )}
          {!!brief.person?.length &&
            part(
              `About ${person || "this person"}`,
              <Findings items={brief.person} approving={approving} />,
            )}
          {brief.why_fit && part("Why it fits", <bdi>{brief.why_fit}</bdi>)}
          {brief.angle && part("The angle", <bdi>{brief.angle}</bdi>)}
          {brief.reason_to_write &&
            part(
              "Why write again",
              <>
                <p>
                  <bdi>{brief.reason_to_write}</bdi>
                </p>
                {brief.reason_from && (
                  <p className="text-muted-foreground">
                    {brief.reason_from === "thread"
                      ? "From your conversation with them"
                      : "From new research"}
                  </p>
                )}
              </>,
            )}
          {brief.not_found.length > 0 &&
            part(
              "What could not be found out",
              <ul className="list-disc pl-5">
                {brief.not_found.map((text, i) => (
                  <li key={i}>
                    <bdi>{text}</bdi>
                  </li>
                ))}
              </ul>,
            )}
          {brief.sources.length > 0 &&
            part(
              "Pages it opened",
              <ul className="flex flex-col gap-1">
                {brief.sources.map(({ title, url }, i) => {
                  const site = siteOf(url);
                  return (
                    <li key={i}>
                      <ExternalLink href={url}>
                        <bdi>{title || (site ?? url)}</bdi>
                      </ExternalLink>
                      {/* A page's title does not say where the link leads. */}
                      {site && title && title.replace(/^www\./, "") !== site && (
                        <span className="text-muted-foreground">
                          {" "}
                          (<bdi>{site}</bdi>)
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>,
            )}
        </>
      )}
    </div>
  );
}
