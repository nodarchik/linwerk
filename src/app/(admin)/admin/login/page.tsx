import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { Banner } from "@/components/admin/banner";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { safeReturnPath } from "@/lib/admin/links";
import {
  hasPassword,
  isSignedIn,
  MIN_PASSWORD_LENGTH,
  passwordProblem,
} from "@/lib/server/admin-auth";
import { signInAction } from "./actions";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/admin/login">) {
  const to = safeReturnPath((await searchParams).to);
  if (await isSignedIn()) redirect(to);
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <div className="flex items-center gap-2.5">
        <img src="/brand/favicon.svg" alt="" width={32} height={32} className="size-8" />
        <h1 className="text-xl font-semibold tracking-tight">Linwerk admin</h1>
      </div>
      {hasPassword() ? (
        <Panel>
          <ActionForm action={signInAction} hidden={{ to }} message="none">
            <TextField
              name="password"
              label="Password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
            />
            <SubmitButton>Sign in</SubmitButton>
          </ActionForm>
        </Panel>
      ) : (
        <Banner tone="warning" title="The panel is closed">
          {passwordProblem() === "short"
            ? "The password that is set is too short."
            : "No password is set."}{" "}
          Set the ADMIN_PASSWORD environment variable to a password of at least{" "}
          {MIN_PASSWORD_LENGTH} characters, better a long phrase, and redeploy.
        </Banner>
      )}
    </main>
  );
}
