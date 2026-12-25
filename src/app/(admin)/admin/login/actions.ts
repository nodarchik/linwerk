"use server";

import { redirect } from "next/navigation";
import { links, safeReturnPath } from "@/lib/admin/links";
import { signIn } from "@/lib/server/admin-auth";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

/** Signs in and goes to the page that was asked for; otherwise back to the form, which says why. */
export async function login(form: FormData) {
  const to = safeReturnPath(form.get("to"));
  let result: Awaited<ReturnType<typeof signIn>> | "down";
  try {
    result = await signIn(text(form, "password"), text(form, "code"));
  } catch (err) {
    console.error("admin: signing in failed", err);
    result = "down";
  }
  if (result === "ok") redirect(to);
  const back = to === links.overview ? "" : `&to=${encodeURIComponent(to)}`;
  redirect(`${links.login}?${result}=1${back}`);
}
