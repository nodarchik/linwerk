"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/admin/action-state";
import { safeReturnPath } from "@/lib/admin/links";
import { trySignIn } from "@/lib/server/admin-auth";

/** Signs in and goes to the page that was asked for. */
export async function signInAction(_: ActionState, form: FormData): Promise<ActionState> {
  const password = String(form.get("password") ?? "").slice(0, 1000);
  const result = await trySignIn(password);
  if (!result.ok) {
    const wait =
      result.waitMs > 60_000
        ? `${Math.ceil(result.waitMs / 60_000)} minutes`
        : `${Math.ceil(result.waitMs / 1000)} seconds`;
    const why = result.waitMs
      ? `Too many attempts. Wait ${wait}, then try again`
      : "Wrong password";
    return { status: "error", message: "", fields: { password: why } };
  }
  redirect(safeReturnPath(form.get("to")));
}
