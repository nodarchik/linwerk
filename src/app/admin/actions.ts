"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { currentSession, signIn, signOut } from "@/lib/server/admin-auth";
import { type AdminEvent, record } from "@/lib/server/admin-log";
import { deleteMessage, eraseAllFrom, setRead } from "@/lib/server/messages";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

export async function login(form: FormData) {
  const result = await signIn(text(form, "password"), text(form, "code"));
  redirect(result === "ok" ? "/admin" : `/admin?${result}=1`);
}

export async function logout() {
  await signOut();
  (await cookies()).delete({ name: "lw_q", path: "/admin" });
  redirect("/admin");
}

// Every action checks the session itself: an action is a public endpoint. The log entry comes first, so nothing can
// be done that is not recorded.
async function logged(event: AdminEvent, messageId?: number) {
  const session = await currentSession();
  if (!session) redirect("/admin");
  await record(event, session, messageId);
}

function messageId(form: FormData) {
  const id = Number(form.get("id"));
  if (!Number.isSafeInteger(id)) throw new Error("Bad message id");
  return id;
}

/** The search is kept in a cookie, not the address: an email address in a URL ends up in logs and history. */
export async function search(form: FormData) {
  await logged("searched");
  const jar = await cookies();
  const q = text(form, "q").trim().slice(0, 320);
  if (q)
    jar.set("lw_q", q, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/admin",
    });
  else jar.delete({ name: "lw_q", path: "/admin" });
  redirect("/admin");
}

export async function markRead(form: FormData) {
  const id = messageId(form);
  await logged("marked a message", id);
  await setRead(id, form.get("read") === "1");
  revalidatePath("/admin");
}

export async function remove(form: FormData) {
  const id = messageId(form);
  await logged("deleted a message", id);
  await deleteMessage(id);
  revalidatePath("/admin");
}

/** Erases everything from one address, for a person who asks for it. */
export async function erase(form: FormData) {
  await logged("erased a person's data");
  await eraseAllFrom(text(form, "email"));
  (await cookies()).delete({ name: "lw_q", path: "/admin" });
  redirect("/admin");
}
