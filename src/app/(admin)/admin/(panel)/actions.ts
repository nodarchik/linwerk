"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { links } from "@/lib/admin/links";
import { signOut } from "@/lib/server/admin-auth";

/**
 * Not made with adminAction(): it needs no session, and only ever ends the one of whoever calls it. signOut() ends it on
 * the server and writes the log. The search for a message goes too, because it may hold a person's address.
 */
export async function signOutAction() {
  await signOut();
  (await cookies()).delete({ name: "lw_q", path: "/admin" });
  redirect(links.login);
}
