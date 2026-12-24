import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { VersionField } from "@/components/admin/version-field";
import { saveArticleAction, savePostAction } from "@/app/(admin)/admin/(panel)/content/actions";
import { blocksToText } from "@/lib/growth/article-text";
import { postText, type ContentDetail } from "@/lib/server/growth/admin/content";
import { FormProblems, PostField } from "./form-parts";

const SYNTAX: [string, string][] = [
  ["A blank line", "ends a paragraph"],
  ["## Text", "a heading"],
  ["- Text", "a list item"],
  ["> Text", "a pull quote"],
];

export function Editor({ detail }: { detail: ContentDetail }) {
  const { item } = detail;
  const hidden = { id: item.id };
  const save = (
    <>
      <VersionField name="version" value={item.updated_at.toISOString()} />
      <FormProblems />
      <SubmitButton className="self-start">Save</SubmitButton>
    </>
  );
  return (
    <Panel
      title="Edit"
      description={
        item.status === "approved"
          ? "This is approved: what you save is what gets published."
          : "Saving runs the same checks the writer had to pass."
      }
    >
      {item.channel === "blog" ? (
        <ActionForm action={saveArticleAction} hidden={hidden}>
          <TextField name="title" label="Title" defaultValue={item.title} maxLength={200} />
          <TextField
            name="summary"
            label="Summary"
            rows={3}
            defaultValue={item.summary ?? ""}
            maxLength={400}
            hint="60 to 200 characters. Shown on the blog page and in search results."
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField name="tag" label="Tag" defaultValue={item.tag ?? ""} maxLength={40} />
            <TextField
              name="slug"
              label="Slug"
              defaultValue={item.slug ?? ""}
              maxLength={200}
              spellCheck={false}
              hint="The address: /blog/ and lowercase words joined by hyphens."
            />
          </div>
          <TextField
            name="body"
            label="Body"
            rows={24}
            defaultValue={blocksToText(item.body)}
            className="max-h-[60vh] font-mono text-sm md:text-[0.8125rem]/relaxed"
            hint={
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {SYNTAX.map(([mark, meaning]) => (
                  <span key={mark}>
                    <code className="rounded bg-muted px-1 font-mono text-foreground">{mark}</code>{" "}
                    {meaning}
                  </span>
                ))}
              </span>
            }
          />
          {save}
        </ActionForm>
      ) : (
        <ActionForm action={savePostAction} hidden={hidden}>
          <PostField defaultValue={postText(item)} />
          {save}
        </ActionForm>
      )}
    </Panel>
  );
}
