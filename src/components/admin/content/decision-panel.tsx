import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { CopyButton } from "@/components/admin/copy-button";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { ExternalLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import {
  approveContentAction,
  changeTimeAction,
  archiveContentAction,
  markPostedAction,
  rejectContentAction,
  restoreContentAction,
  unpublishArticleAction,
} from "@/app/(admin)/admin/(panel)/content/actions";
import { plural } from "@/lib/admin/format";
import type { ContentItem } from "@/lib/growth/types";
import { EDITABLE, isIdea, postText, type ContentDetail } from "@/lib/server/growth/admin/content";
import { LiveLink } from "./labels";

const noun = (detail: ContentDetail) => (detail.item.channel === "blog" ? "article" : "post");

/** "Asia/Tbilisi" as a person says it. */
const zoneName = (tz: string) => `${tz.split("/").at(-1)!.replaceAll("_", " ")} time`;

/** Approve, reject, archive, unpublish, post by hand: what a person may do with the piece now. */
export function DecisionPanel({ detail }: { detail: ContentDetail }) {
  const { item } = detail;
  const open = EDITABLE.includes(item.status);
  // The publisher gave it back: it may be on LinkedIn all the same.
  const held = item.status === "pending_approval" && item.reject_reason !== null;
  return (
    <Panel title={open ? "Decision" : "Status"}>
      <div className="flex flex-col gap-3 text-sm">
        {item.channel === "linkedin" && open && (
          <p className="text-muted-foreground">
            A person approves every LinkedIn post: LinkedIn&apos;s API terms do not allow automated
            posting.
          </p>
        )}
        {item.status === "approved" && <Approved detail={detail} />}
        {/* Posting by hand comes first: it is what an approved post is waiting for. */}
        {item.channel === "linkedin" &&
          item.status === "approved" &&
          !detail.linkedInReady &&
          !detail.demo && <PostByHand detail={detail} />}
        {open && <Buttons detail={detail} />}
        {item.channel === "linkedin" && held && (
          <div className="border-t pt-3">
            <h3 className="mb-2 font-medium">Is it on LinkedIn already?</h3>
            <MarkPosted detail={detail} />
          </div>
        )}
        {item.status === "published" && <Published detail={detail} />}
        {item.status === "rejected" && (
          <p>This {noun(detail)} was rejected. It will not be published.</p>
        )}
        {item.status === "archived" && (
          <p>This {noun(detail)} is archived. It will not be published.</p>
        )}
        {(item.status === "rejected" || item.status === "archived") && <Restore item={item} />}
      </div>
    </Panel>
  );
}

/** Brings a rejected or archived piece back to approval, and an archived idea back to the ideas. */
export function Restore({ item }: { item: ContentItem }) {
  const idea = isIdea(item);
  return (
    <ConfirmAction
      action={restoreContentAction}
      hidden={{ id: item.id, version: item.updated_at.toISOString() }}
      size="default"
      className="self-start"
      trigger={idea ? "Bring it back to the ideas" : "Bring it back to approval"}
      confirm={{
        title: `Bring back "${item.title}"?`,
        description: idea
          ? "It joins the open ideas again. If a piece was written from it already, the agent may write a second one."
          : item.status === "rejected"
            ? "It waits under Needs approval again and is not published before you approve it. The reason for the rejection is removed, so the coach no longer learns from it."
            : "It waits under Needs approval again and is not published before you approve it.",
        label: "Bring it back",
      }}
    />
  );
}

function Approved({ detail }: { detail: ContentDetail }) {
  const { item, due, linkedInReady, demo } = detail;
  if (demo) return <p>Approved. It is demo content, so it is never published.</p>;
  if (item.channel === "linkedin") {
    if (linkedInReady)
      return (
        <p>
          Approved.{" "}
          {due ? (
            "It is posted to LinkedIn at the next run, within five minutes."
          ) : (
            <>
              It is posted to LinkedIn <Time at={item.scheduled_at} exact />.
            </>
          )}
        </p>
      );
    return (
      <p>
        Approved
        {!due && (
          <>
            {" "}
            and planned for <Time at={item.scheduled_at} exact />
          </>
        )}
        . LinkedIn is not connected, so nothing posts it by itself: a person does it by hand.
      </p>
    );
  }
  return (
    <p>
      Approved.{" "}
      {due ? (
        "It is published at the next run, within five minutes."
      ) : (
        <>
          It is published <Time at={item.scheduled_at} exact />.
        </>
      )}
    </p>
  );
}

function Buttons({ detail }: { detail: ContentDetail }) {
  const { item, cannotApprove, figures } = detail;
  const blog = item.channel === "blog";
  const approved = item.status === "approved";
  // An approved article can be given another time. A post has no time to choose.
  const canApprove = !approved || blog;
  const compared = figures.filter((f) => f.inText).length;
  const hidden = { id: item.id, version: item.updated_at.toISOString() };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {canApprove && (
          <ConfirmAction
            action={approved ? changeTimeAction : approveContentAction}
            hidden={hidden}
            variant={approved ? "outline" : "default"}
            size="default"
            disabled={cannotApprove !== null}
            aria-describedby={cannotApprove ? "cannot-approve" : undefined}
            trigger={approved ? "Change time" : "Approve"}
            confirm={{
              title: approved
                ? `Change when "${item.title}" is published?`
                : `Approve "${item.title}"?`,
              description: (
                <>
                  <p>
                    {blog
                      ? `It is published on the website at /blog/${item.slug ?? ""}.`
                      : detail.linkedInReady
                        ? "It is posted to LinkedIn at the next run."
                        : "LinkedIn is not connected: after this you copy the text and post it yourself."}
                  </p>
                  {!approved && compared > 0 && (
                    <p className="mt-2 font-medium text-foreground">
                      By approving you confirm that you compared{" "}
                      {compared === 1
                        ? "the figure with its source"
                        : `all ${plural(compared, "figure", "figures")} with their sources`}
                      .
                    </p>
                  )}
                  {item.status === "pending_approval" && item.reject_reason && !blog && (
                    <p className="mt-2 font-medium text-foreground">
                      The last attempt failed. Check LinkedIn first, so that it is not posted twice.
                    </p>
                  )}
                </>
              ),
              label: approved ? "Save the time" : `Approve ${noun(detail)}`,
            }}
          >
            {blog && (
              <TextField
                name="at"
                label="Publish at"
                type="datetime-local"
                hint={`${zoneName(detail.timezone)}. Leave empty to publish at the next run, within five minutes.`}
              />
            )}
          </ConfirmAction>
        )}
        <ConfirmAction
          action={rejectContentAction}
          hidden={hidden}
          size="default"
          destructive
          trigger="Reject"
          confirm={{
            title: `Reject "${item.title}"?`,
            description:
              "It will not be published. The coach reads your reason, and the writer learns from it. You find it under Rejected and can bring it back there.",
            label: `Reject ${noun(detail)}`,
          }}
        >
          <TextField name="reason" label="Reason" rows={3} maxLength={1000} />
        </ConfirmAction>
        <ConfirmAction
          action={archiveContentAction}
          hidden={hidden}
          variant="ghost"
          size="default"
          destructive
          trigger="Archive"
          confirm={{
            title: `Archive "${item.title}"?`,
            description:
              "It is not published, and nobody learns from it. You find it under Archived and can bring it back there.",
            label: `Archive ${noun(detail)}`,
          }}
        />
      </div>
      {canApprove && cannotApprove && (
        <p id="cannot-approve" className="text-muted-foreground">
          {cannotApprove}
        </p>
      )}
    </>
  );
}

function PostByHand({ detail }: { detail: ContentDetail }) {
  return (
    <div className="flex flex-col gap-3 border-b pb-4">
      <p>Copy the text, post it on LinkedIn, then mark it as posted here.</p>
      <CopyButton text={postText(detail.item)} label="Copy the text" className="self-start" />
      <MarkPosted detail={detail} primary />
    </div>
  );
}

function MarkPosted({ detail, primary = false }: { detail: ContentDetail; primary?: boolean }) {
  const { item, demo } = detail;
  return (
    <ActionForm action={markPostedAction} hidden={{ id: item.id }} className="gap-3">
      <TextField
        name="url"
        label="Link to the post"
        type="url"
        maxLength={500}
        placeholder="https://www.linkedin.com/feed/update/..."
        hint="Optional."
        disabled={demo}
      />
      <SubmitButton
        variant={primary ? "default" : "outline"}
        className="self-start"
        disabled={demo}
        confirm={{
          title: `Mark "${item.title}" as posted?`,
          description: "It moves to Published. Do this only when the post is on LinkedIn.",
          label: "Mark as posted",
        }}
      >
        Mark as posted
      </SubmitButton>
      {demo && <p className="text-muted-foreground">Demo content is never posted.</p>}
    </ActionForm>
  );
}

function Published({ detail }: { detail: ContentDetail }) {
  const { item } = detail;
  const blog = item.channel === "blog";
  return (
    <>
      <p>
        Published <Time at={item.published_at} exact />.
      </p>
      {blog ? (
        <>
          <LiveLink slug={item.slug} className="self-start" />
          <p className="text-muted-foreground">
            To change the text, unpublish it first, edit it and approve it again.
          </p>
          <ConfirmAction
            action={unpublishArticleAction}
            hidden={{ id: item.id, version: item.updated_at.toISOString() }}
            size="default"
            className="self-start"
            trigger="Unpublish"
            confirm={{
              title: `Unpublish "${item.title}"?`,
              description:
                "The page is taken off the website. The article goes back to Needs approval.",
              label: "Unpublish article",
            }}
          />
        </>
      ) : item.external_url ? (
        <ExternalLink href={item.external_url} className="self-start">
          View the post
        </ExternalLink>
      ) : (
        <p className="text-muted-foreground">No link to the post was recorded.</p>
      )}
    </>
  );
}
