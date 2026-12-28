import { TextLink } from "@/components/admin/text-link";
import { plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";

/** Companies that nothing is written to by itself until a person has decided about them. */
export function AwaitingDecision({ count }: { count: number }) {
  if (!count) return null;
  return (
    <p className="mb-4 text-sm text-warning">
      {plural(count, "company reaches", "companies reach")} the lowest fit score and{" "}
      {count === 1 ? "waits" : "wait"} for your decision. Nothing is written to{" "}
      {count === 1 ? "it" : "them"} until then, unless you ask for a message.{" "}
      <TextLink href={links.stage("new")}>Decide in Pipeline</TextLink>
    </p>
  );
}
