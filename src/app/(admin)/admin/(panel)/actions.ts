"use server";

import { redirect } from "next/navigation";
import { links } from "@/lib/admin/links";
import { signOut } from "@/lib/server/admin-auth";

/** The one action without adminAction(): it only ever clears the cookie of whoever calls it. */
export async function signOutAction() {
  await signOut();
  redirect(links.login);
}
