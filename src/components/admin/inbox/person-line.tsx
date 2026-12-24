import { StatusBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";
import type { ContactStatus } from "@/lib/growth/types";

/** Statuses that change how a person may be approached; the others say nothing a to-do does not. */
const WORTH_SAYING: ContactStatus[] = [
  "not_interested",
  "unsubscribed",
  "do_not_contact",
  "bounced",
];

/** A link that opens the person's own mail program. */
export function MailLink({ email }: { email: string }) {
  return (
    <a
      href={`mailto:${encodeURIComponent(email).replace("%40", "@")}`}
      className="rounded-sm underline decoration-foreground/30 underline-offset-4 outline-none wrap-anywhere hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {email}
    </a>
  );
}

/** Who a to-do is about: name, role, company, and the ways to reach them. */
export function PersonLine({
  name,
  title,
  email,
  linkedin,
  companyId,
  companyName,
  status,
}: {
  name: string | null;
  title: string | null;
  email: string | null;
  linkedin: string | null;
  companyId: number | null;
  companyName: string | null;
  status: ContactStatus | null;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {name && (
        <span className="wrap-anywhere">
          <span className="font-medium">{name}</span>
          {title && <span className="text-muted-foreground">, {title}</span>}
        </span>
      )}
      {companyId !== null && companyName && (
        <TextLink href={links.company(companyId)} className="wrap-anywhere">
          {companyName}
        </TextLink>
      )}
      {email && <MailLink email={email} />}
      {linkedin && <ExternalLink href={linkedin}>LinkedIn profile</ExternalLink>}
      {status && WORTH_SAYING.includes(status) && <StatusBadge kind="contact" value={status} />}
    </p>
  );
}
