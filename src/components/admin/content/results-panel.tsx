import { saveResultsAction } from "@/app/(admin)/admin/(panel)/content/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import type { ContentItem } from "@/lib/growth/types";
import { METRICS } from "@/lib/server/growth/admin/content";

/** How a published piece did, entered by a person: nothing reads these figures by itself. */
export function ResultsPanel({ item }: { item: ContentItem }) {
  const blog = item.channel === "blog";
  return (
    <Panel
      title="Results"
      description={
        blog
          ? "How often the article was read, from the website's statistics."
          : "The figures LinkedIn shows with the post to people who manage the company page."
      }
    >
      <ActionForm action={saveResultsAction} hidden={{ id: item.id }}>
        <div className={blog ? undefined : "grid grid-cols-2 gap-3"}>
          {METRICS[item.channel].map((m) => (
            <TextField
              key={m.name}
              name={m.name}
              label={m.label}
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              max={999_999_999}
              defaultValue={item.metrics[m.name] ?? ""}
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          The totals so far. The coach compares pieces by them. Leave empty what you do not know,
          and enter new totals whenever you like.
        </p>
        <SubmitButton variant="outline" className="self-start">
          Save results
        </SubmitButton>
      </ActionForm>
    </Panel>
  );
}
