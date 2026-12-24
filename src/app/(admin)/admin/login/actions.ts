"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/admin/action-state";
import { safeReturnPath } from "@/lib/admin/links";
import { trySignIn } from "@/lib/server/admin-auth";

/** Signs in and goes to the page that was asked for. */
export async function signInAction(_: ActionState, form: FormData): Promise<ActionState> {
  const password = String(form.get("password") ?? "").slice(0, 1000);
  if (!(await trySignIn(password)))
    return { status: "error", message: "", fields: { password: "Wrong password" } };
  redirect(safeReturnPath(form.get("to")));
}
