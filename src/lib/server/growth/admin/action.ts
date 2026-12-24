import "server-only";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import type { ActionState, PanelAction } from "@/lib/admin/action-state";
import { isSignedIn } from "../../admin-auth";
import { performAction, type ActionSpec } from "./perform";

export { Refusal, refuseWhileStopped } from "./perform";

/**
 * Makes a server action. Every action of the panel is written with it:
 *
 *   "use server";
 *   export const approveEmail = adminAction({ input: z.object({ id }), run: ({ id }) => approve(id) });
 *
 * It checks sign-in (an action is a public endpoint, whoever renders the button), checks the input, runs the work,
 * refreshes the panel and returns an ActionState for <ActionForm>.
 */
export function adminAction<S extends z.ZodType>(spec: ActionSpec<S>): PanelAction {
  return async (_previous, form) => {
    if (!(await isSignedIn())) {
      // Not a redirect: that would throw away what the person has typed.
      return {
        status: "error",
        message: "You are signed out. Sign in again in another tab, then repeat this here.",
      };
    }
    const refresh = () => revalidatePath("/admin", "layout");
    let state: ActionState;
    try {
      state = await performAction(
        {
          input: spec.input,
          run: async (input) => {
            const message = await spec.run(input);
            for (const path of spec.revalidate?.(input) ?? []) revalidatePath(path);
            return message;
          },
        },
        form,
        unstable_rethrow,
      );
    } catch (err) {
      refresh(); // before a redirect, so that the next page shows the change
      throw err;
    }
    // After a refusal too: it often means that the screen was out of date.
    if (!state.fields) refresh();
    return state;
  };
}
