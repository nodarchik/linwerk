import { prepareMessageAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { Disclosure } from "@/components/admin/disclosure";
import { SelectField, TextField } from "@/components/admin/form-fields";
import { Brief } from "@/components/admin/outreach/brief";
import { ResearchCompany } from "@/components/admin/outreach/research-company";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { viewHref } from "@/lib/admin/view";
import { stageProblem } from "@/lib/growth/compliance";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, ResearchBrief } from "@/lib/growth/types";
import type { MessageTarget, RequestState } from "@/lib/server/growth/admin/pipeline";

/** A name from namesOf inside a sentence. The server calls a mailbox without a name "General mailbox". */
const inSentence = (name: string) =>
  name.replace(/^General mailbox(?= \(|$)/, "the general mailbox");

/** Why nothing happens yet about something that was asked for. */
const WAITS = {
  new: "It has not started yet.",
  tried: "An earlier try did not work, and it is tried again.",
};

/** The view of Outreach that holds an email, where it is not the one that opens first. */
const VIEW: Record<string, string> = {
  approved: "scheduled",
  sending: "scheduled",
  sent: "sent",
  bounced: "sent",
  blocked: "blocked",
  failed: "failed",
};

/** Whom a message can be prepared for, as the list shows them: "Ana Example, email 1 of 3". */
function choicesOf(targets: MessageTarget[], contacts: Contact[], touches: number) {
  const named = targets.map((t) => ({
    ...t,
    label:
      t.channel === "linkedin"
        ? `${t.name}, LinkedIn note`
        : `${t.name}, email ${t.step + 1} of ${Math.max(touches, t.step + 1)}`,
  }));
  // Two mailboxes of one company would read the same.
  const twice = (label: string) => named.filter((t) => t.label === label).length > 1;
  return named.map(({ contactId, label }) => {
    const email = twice(label) && contacts.find((k) => k.id === contactId)?.email;
    return { value: String(contactId), label: email ? `${label} (${email})` : label };
  });
}

/** What each person is called in a list, by contact: with the address where several have the same name or none. */
function namesOf(targets: MessageTarget[], contacts: Contact[]): Map<number, string> {
  return new Map(
    targets.map(({ contactId, name }) => {
      const twice = targets.filter((t) => t.name === name).length > 1;
      const email = twice && contacts.find((k) => k.id === contactId)?.email;
      return [contactId, email ? `${name} (${email})` : name];
    }),
  );
}

/**
 * Why these people cannot be written to, each with their name. When they are all there is (`everybody`), what holds for
 * every one of them is said once, without a name.
 */
function reasonsOf(
  targets: MessageTarget[],
  names: Map<number, string>,
  { everybody }: { everybody: boolean },
): string[] {
  if (!targets.length) return ["There is no contact on record"];
  const forAll = everybody
    ? targets[0]!.stops.filter((s) => targets.every((t) => t.stops.includes(s)))
    : [];
  const rest = targets.flatMap((t) => {
    const own = t.stops.filter((s) => !forAll.includes(s));
    return own.length ? [`${names.get(t.contactId)}: ${own.join("; ")}`] : [];
  });
  return [...new Set([...forAll, ...rest])];
}

/** Asks the outreach agent for a message to one person here, or says why there is none to ask for. */
export function PreparePanel({
  company,
  contacts,
  targets,
  requests,
  settings,
  open,
}: {
  company: Company;
  contacts: Contact[];
  targets: MessageTarget[];
  requests: RequestState;
  settings: Settings;
  /** Contacts can be added here and the company may be researched again. */
  open: boolean;
}) {
  const coming = new Set(requests.messages.map((m) => m.contactId));
  const allowed = targets.filter((t) => !t.stops.length && !coming.has(t.contactId));
  const choices = choicesOf(
    allowed.filter((t) => !t.inTheWay),
    contacts,
    settings.outreach.sequenceDays.length,
  );
  const names = namesOf(targets, contacts);
  const called = (contactId: number, name: string) => names.get(contactId) ?? name;
  const nobody = !allowed.length && !requests.messages.length;
  // Whoever is being written to is named above.
  const stopped = targets.filter((t) => t.stops.length && !coming.has(t.contactId));
  const { fit_score: fit } = company;
  const bar = settings.scout.minFitScore;
  return (
    <Panel
      title="Prepare a message"
      description={
        <p className="max-w-prose wrap-anywhere">
          The outreach agent researches {company.name} first, then prepares a message. You read both
          before anything is sent.
        </p>
      }
    >
      <div className="flex max-w-prose flex-col gap-4 text-sm wrap-anywhere">
        {requests.messages.map((m) => {
          const note = targets.find((t) => t.contactId === m.contactId)?.channel === "linkedin";
          const to = inSentence(called(m.contactId, m.name));
          return (
            <p key={m.jobId}>
              {m.running
                ? `A message to ${to} is being prepared.`
                : `You asked for a message to ${to}. ${WAITS[m.tried ? "tried" : "new"]}`}{" "}
              It appears {note ? "in the Inbox" : "under Outreach"} when it is ready.
            </p>
          );
        })}
        {allowed.map((t) => (
          <InTheWay
            key={t.contactId}
            name={called(t.contactId, t.name)}
            inTheWay={t.inTheWay}
            company={company}
          />
        ))}
        {choices.length > 0 && (
          <ActionForm action={prepareMessageAction} hidden={{ id: company.id }} resetOnSuccess>
            <SelectField
              // Whoever is being written to leaves the list, and the choice must not stay on them.
              key={choices.map((c) => c.value).join()}
              name="contact"
              label="Who should it go to?"
              options={choices}
              defaultValue={choices[0]!.value}
              required
            />
            {allowed.map(
              (t) =>
                t.notBefore &&
                !t.inTheWay && (
                  <p key={t.contactId}>
                    The next email to {inSentence(called(t.contactId, t.name))} is not sent before{" "}
                    <Time at={t.notBefore} exact />. You can have it prepared now.
                  </p>
                ),
            )}
            <TextField
              name="note"
              label="What do you want to say? (optional)"
              hint="The agent builds the message around it. Leave it empty to let the research decide."
              rows={3}
              maxLength={1000}
            />
            {(fit === null || fit < bar) && (
              <p className="text-warning">
                {fit === null
                  ? "There is no fit score yet."
                  : `The fit score is below your bar of ${bar}.`}{" "}
                If you ask, a message is prepared anyway. All other rules still apply.
              </p>
            )}
            <div>
              <SubmitButton>Prepare a message</SubmitButton>
            </div>
          </ActionForm>
        )}
        {!nobody && stopped.length > 0 && (
          <Disclosure label={`Who cannot be written to now (${stopped.length})`}>
            <Reasons reasons={reasonsOf(stopped, names, { everybody: false })} />
          </Disclosure>
        )}
        {nobody && (
          <div className="flex flex-col gap-2">
            <p className="font-medium">Nobody here can be written to at present.</p>
            <Reasons reasons={reasonsOf(targets, names, { everybody: true })} />
            {/* Where the company itself is the reason, another contact would change nothing. */}
            {open && !stageProblem(company.stage) && (
              <p>Add a contact below, or have the company researched again.</p>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

const Reasons = ({ reasons }: { reasons: string[] }) => (
  <ul className="list-disc pl-5 text-muted-foreground">
    {reasons.map((reason) => (
      <li key={reason}>{reason}</li>
    ))}
  </ul>
);

/** The message to this person that exists already, with the way to it. */
function InTheWay({
  name,
  inTheWay,
  company,
}: {
  /** As namesOf has it. */
  name: string;
  inTheWay: MessageTarget["inTheWay"];
  company: Company;
}) {
  if (!inTheWay) return null;
  const note = inTheWay.kind === "note";
  const waits = inTheWay.status === (note ? "open" : "pending_approval");
  // Searched for by the company, because a long list has more than one page.
  const href = note
    ? viewHref(
        links.inbox,
        {},
        { view: waits ? null : "done", kind: "linkedin_touch", q: company.name },
      )
    : viewHref(links.outreach, {}, { view: VIEW[inTheWay.status] ?? null, q: company.name });
  return (
    <div>
      {waits ? (
        <p>A message to {inSentence(name)} waits for your decision.</p>
      ) : (
        <>
          <p className="font-medium">{name}</p>
          <p>{inTheWay.text}</p>
        </>
      )}
      <p className="mt-1">
        <TextLink href={href}>{waits ? "Read it" : "Open it"}</TextLink>
      </p>
    </div>
  );
}

/** What the outreach agent found out last, before a message or because a person asked for the research alone. */
export function LatestResearchPanel({
  company,
  contacts,
  brief,
  research,
  open,
}: {
  company: Company;
  contacts: Contact[];
  brief: ResearchBrief | null;
  /** Research a person asked for that is still to come. */
  research: RequestState["research"];
  /** It may be researched. */
  open: boolean;
}) {
  const person = brief && contacts.find((k) => k.id === brief.contact_id)?.full_name;
  return (
    <Panel
      title="Latest research"
      description={
        research &&
        (research.running
          ? "The outreach agent is researching the company now."
          : research.tried
            ? `Research was asked for. ${WAITS.tried}`
            : "Research was asked for and has not started yet.")
      }
    >
      <Brief brief={brief} beside="company" person={person} renewable={open && !research} />
      {open && !research && (
        <div className="mt-4">
          <ResearchCompany company={company} />
        </div>
      )}
    </Panel>
  );
}
