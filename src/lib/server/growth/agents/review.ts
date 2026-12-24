import "server-only";
import { z } from "zod";
import type { Company } from "@/lib/growth/types";
import { textOf } from "../llm/model";
import { strictSchema, type RunCtx } from "../llm/tools";
import { addStep } from "../store/runs";
import { factsBlock, json } from "./shared";

const verdict = z.object({
  verdict: z.enum(["pass", "revise", "reject"]),
  issues: z
    .array(z.string())
    .describe(
      "Each problem in one plain sentence the writer can act on. Empty when the verdict is pass.",
    ),
});

export type Review = z.infer<typeof verdict>;

const RUBRIC = `You review cold emails before they are sent in Linwerk's name. You are the last reader before a stranger's inbox, and you are harder to please than the writer.

Judge the draft against four questions:
1. Is everything it says about the recipient's company supported by the research record you are given? A detail that is not in the record counts as invented.
2. Is everything it says about Linwerk on the list of approved facts?
3. Could it only have been written to this person, or would it fit a hundred companies with the name swapped?
4. Is it honest in form: no pretending to know them, no false urgency, no "Re:" on a first email, one clear and small ask?

Verdicts: "pass" when you would be content to receive it; "revise" when a specific fix would make it good; "reject" when it states something unsupported about either company or misleads the reader. Style preferences alone are never a reason to reject.

Reply with JSON only.`;

/**
 * A second reading of a draft by the model, separate from the writer's own turn: it sees only the facts, the
 * research and the draft, so it cannot be talked round by the reasoning that produced the draft.
 */
export async function reviewDraft(
  ctx: RunCtx,
  draft: { subject: string; body: string; step: number },
  company: Pick<Company, "name" | "summary" | "signals" | "industry" | "country">,
): Promise<Review | null> {
  try {
    const msg = await ctx.client.send({
      model: ctx.model,
      system: `${RUBRIC}\n\n${factsBlock(ctx.settings)}`,
      messages: [
        {
          role: "user",
          content: `Research record for the recipient's company:\n${json(company)}\n\nThis is email number ${draft.step + 1} of the sequence.\n\nSubject: ${draft.subject}\n\n${draft.body}`,
        },
      ],
      maxTokens: 4000,
      effort: "low",
      format: { type: "json_schema", schema: strictSchema(verdict) },
      signal: AbortSignal.timeout(Math.max(5_000, Math.min(90_000, ctx.deadline - Date.now()))),
    });
    ctx.charge(msg);
    if (msg.stop_reason !== "end_turn") return null;
    const parsed = verdict.safeParse(JSON.parse(textOf(msg)));
    if (!parsed.success) return null;
    await addStep(ctx.runId, 10_000 + Math.floor(Math.random() * 1_000_000), {
      type: "guard",
      name: "review",
      input: { subject: draft.subject },
      output: parsed.data,
      ok: parsed.data.verdict === "pass",
    });
    return parsed.data;
  } catch (err) {
    // The review is an extra check. If it cannot run, the draft goes to a person with a note, not into the void.
    console.error("[growth] draft review failed", err);
    return null;
  }
}
