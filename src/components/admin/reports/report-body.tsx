import { FailureDetail } from "@/components/admin/failure-text";
import { Markdown } from "@/components/admin/markdown";
import { modelFailure } from "@/lib/admin/failure";
import type { Report } from "@/lib/growth/types";

/** The text of a report or an answer. When the model could not write it, the reason in words, the error below. */
export function ReportBody({
  report,
  limit,
}: {
  report: Pick<Report, "body_md" | "kind">;
  limit?: number;
}) {
  const failure = modelFailure(report.body_md);
  if (!failure) return <Markdown source={report.body_md} limit={limit} />;
  // Answering a question only reads. A morning report without the model is still a report.
  const untouched = report.kind === "ask" ? " Nothing was changed." : "";
  return (
    <div>
      <Markdown
        source={`${failure.before}${failure.plain}${untouched}${failure.after}`}
        limit={limit}
      />
      <FailureDetail raw={failure.raw} />
    </div>
  );
}
