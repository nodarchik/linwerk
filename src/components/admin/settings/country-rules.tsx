import { Panel } from "@/components/admin/panel";
import { ExternalLink } from "@/components/admin/text-link";
import {
  COUNTRY_RULES,
  regionOf,
  ruleFor,
  UTC_OFFSET,
  type CountryRule,
  type Policy,
} from "@/lib/growth/compliance-rules";
import { Disclosure } from "@/components/admin/disclosure";

const GROUPS: { policy: Policy; title: string; meaning: string }[] = [
  { policy: "allow", title: "A named person", meaning: "and the company's general mailbox" },
  {
    policy: "role_only",
    title: "Only a general mailbox",
    meaning: "such as info@, never a named person",
  },
  {
    policy: "block",
    title: "Nobody",
    meaning: "without consent, or until the law there has been checked",
  },
];

interface Line {
  place: string;
  rule: CountryRule;
}

const names = new Intl.DisplayNames("en", { type: "region" });
const nameOf = (code: string) => names.of(code) ?? code;

function allLines(): Line[] {
  const own = Object.entries(COUNTRY_RULES)
    .map(([code, rule]) => ({ place: nameOf(code), rule }))
    .sort((a, b) => a.place.localeCompare(b.place, "en"));
  // Members of the EU without a rule of their own share one.
  const shared = Object.keys(UTC_OFFSET).filter(
    (code) => !COUNTRY_RULES[code] && regionOf(code) === "EU",
  );
  return [
    ...own,
    ...(shared.length
      ? [{ place: shared.map(nameOf).sort().join(", "), rule: ruleFor(shared[0]) }]
      : []),
    { place: "Every other country, or an unknown one", rule: ruleFor(null) },
  ];
}

/** The rules the guards enforce for every email. Nothing here can be changed from the panel. */
export function CountryRules({ namedContacts }: { namedContacts: boolean }) {
  const lines = allLines();
  return (
    <Panel
      title="Who may be emailed in which country"
      description="The system enforces these rules in code, whatever an agent or a setting says. They are cautious defaults drawn from the sources linked here, not legal advice. Have a lawyer confirm them before a rule is changed."
      flush
    >
      {!namedContacts && (
        <p className="border-b px-4 py-3 text-sm text-warning">
          Contacting named people is switched off, so at present only general mailboxes are emailed,
          in every country.
        </p>
      )}
      <ul>
        {GROUPS.map(({ policy, title, meaning }) => {
          const group = lines.filter((l) => l.rule.policy === policy);
          return (
            <li key={policy} className="border-b px-4 py-4 last:border-0">
              <Disclosure
                strong
                label={
                  <>
                    {title}{" "}
                    <span className="font-normal text-muted-foreground">
                      {meaning} ({group.length})
                    </span>
                  </>
                }
              >
                <ul className="flex flex-col gap-4 pl-5">
                  {group.map(({ place, rule }) => (
                    <li key={place} className="max-w-prose text-sm">
                      <h3 className="font-medium">{place}</h3>
                      <p className="mt-0.5">{rule.note}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {rule.source ? (
                          <ExternalLink href={rule.source}>{rule.law}</ExternalLink>
                        ) : (
                          rule.law
                        )}
                        {rule.policy !== "block" &&
                          rule.review &&
                          " · a person approves each email"}
                        {rule.corporateOnly && " · only companies, LLPs and public bodies"}
                      </p>
                    </li>
                  ))}
                </ul>
              </Disclosure>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
