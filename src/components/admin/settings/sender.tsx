import { senderAction } from "@/app/(admin)/admin/(panel)/settings/actions";
import { Panel } from "@/components/admin/panel";
import type { Settings } from "@/lib/growth/settings";
import { versionOf } from "@/lib/server/growth/admin/settings";
import { disclosure, footer } from "@/lib/server/growth/mail/compose";
import { SenderForm } from "./sender-form";

export function Sender({ settings }: { settings: Settings }) {
  const base = settings.sending.publicBaseUrl.replace(/\/+$/, "");
  // A person approves every email, so only the choice "On every email" adds the line.
  const opening = disclosure(settings, "person");
  // The real footer, for a recipient in Europe, whose version is the longest.
  const foot = footer(
    settings,
    { email_source: "https://example.com/contact", country: "IE" },
    { country: "IE" },
    `${base}/unsubscribe`,
  );
  return (
    <div className="grid items-start gap-3 lg:grid-cols-[3fr_2fr]">
      <Panel title="Who the emails are from">
        <SenderForm
          action={senderAction}
          version={versionOf("sender", settings)}
          sender={settings.sender}
        />
      </Panel>
      <Panel
        title="How an email looks"
        description="A first email or a follow-up, with the saved details, as somebody in Europe receives it."
      >
        <div className="text-sm/relaxed whitespace-pre-wrap wrap-anywhere">
          {opening && <p className="mb-4">{opening}</p>}
          <p className="mb-4 text-muted-foreground">[The text of the email]</p>
          <p>{foot}</p>
        </div>
        <p className="mt-4 border-t pt-3 text-sm text-muted-foreground">
          {opening
            ? "The first line is on every email. "
            : "No line about an AI assistant is added, because a person approves every email. "}
          The unsubscribe sentence is fixed in the code, so that no email can leave without a
          working way out. Each link is personal to its recipient.
        </p>
      </Panel>
    </div>
  );
}
