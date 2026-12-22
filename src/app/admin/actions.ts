"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isSignedIn, signIn, signOut } from "@/lib/server/admin-auth";
import { deleteMessage, eraseAllFrom, setRead } from "@/lib/server/messages";

export async function login(form: FormData) {
  const result = await signIn(String(form.get("password") ?? ""));
  redirect(result === "ok" ? "/admin" : `/admin?${result}=1`);
}

export async function logout() {
  await signOut();
  redirect("/admin");
}

// Every action checks the session itself: an action is a public endpoint.
async function messageId(form: FormData) {
  if (!(await isSignedIn())) redirect("/admin");
  const id = Number(form.get("id"));
  if (!Number.isSafeInteger(id)) throw new Error("Bad message id");
  return id;
}

export async function markRead(form: FormData) {
  await setRead(await messageId(form), form.get("read") === "1");
  revalidatePath("/admin");
}

export async function remove(form: FormData) {
  await deleteMessage(await messageId(form));
  revalidatePath("/admin");
}

/** Erases everything from one address, for a person who asks for it. */
export async function erase(form: FormData) {
  if (!(await isSignedIn())) redirect("/admin");
  await eraseAllFrom(String(form.get("email") ?? ""));
  redirect("/admin");
}
