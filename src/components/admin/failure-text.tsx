import { modelFailure } from "@/lib/admin/failure";
import { cn } from "@/lib/utils";

/**
 * Why something failed, for the owners: a plain sentence first and the stored error below it. A text that is not an
 * error of the model service is written in words already and is shown as it is. For inside a <p>, <span> or <li>.
 */
export function FailureText({
  text,
  next,
  className,
}: {
  text: string;
  /** What becomes of it now; said only after a plain sentence. */
  next?: string;
  className?: string;
}) {
  const failure = modelFailure(text);
  if (!failure) return <span className={cn("whitespace-pre-wrap", className)}>{text}</span>;
  return (
    <span className={className}>
      {failure.before}
      {failure.plain}
      {next && ` ${next}`}
      {failure.after}
      <FailureDetail raw={failure.raw} />
    </span>
  );
}

export function FailureDetail({ raw }: { raw: string }) {
  return (
    <span className="mt-0.5 block text-xs font-normal whitespace-pre-wrap text-muted-foreground wrap-anywhere">
      Detail: {raw}
    </span>
  );
}
