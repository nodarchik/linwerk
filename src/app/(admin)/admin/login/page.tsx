import type { Metadata } from "next";
import { redirect, unstable_rethrow } from "next/navigation";
import { Banner } from "@/components/admin/banner";
import { Panel } from "@/components/admin/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { safeReturnPath } from "@/lib/admin/links";
import { asksForCode, hasPassword, isSignedIn } from "@/lib/server/admin-auth";
import { login } from "./actions";

export const metadata: Metadata = { title: "Sign in" };

/**
 * A plain form with a server action, not <ActionForm>: signing in works without JavaScript too, and the password is
 * always sent as the body of a POST, never in the address.
 */
export default async function LoginPage({ searchParams }: PageProps<"/admin/login">) {
  const params = await searchParams;
  const to = safeReturnPath(params.to);
  let signedIn = false;
  let down = "down" in params;
  try {
    signedIn = await isSignedIn();
  } catch (err) {
    unstable_rethrow(err);
    console.error("admin: the session could not be checked", err);
    down = true;
  }
  if (signedIn) redirect(to);

  let problem = "";
  if (down) problem = "The database cannot be reached. Try again soon.";
  else if ("wait" in params) problem = "Too many tries. Wait 15 minutes.";
  else if ("wrong" in params)
    problem = asksForCode() ? "Wrong password or code." : "Wrong password.";

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <div className="flex items-center gap-2.5">
        <img src="/brand/favicon.svg" alt="" width={32} height={32} className="size-8" />
        <h1 className="text-xl font-semibold tracking-tight">Linwerk admin</h1>
      </div>
      {hasPassword() ? (
        <Panel>
          <form action={login} className="flex flex-col gap-4">
            <input type="hidden" name="to" value={to} />
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                autoFocus
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? "password-problem" : undefined}
              />
              {problem && (
                <p id="password-problem" className="text-sm text-destructive">
                  {problem}
                </p>
              )}
            </div>
            {asksForCode() && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="code">Code from your authenticator app</Label>
                <Input
                  id="code"
                  name="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                />
              </div>
            )}
            <Button type="submit">Sign in</Button>
          </form>
        </Panel>
      ) : (
        <Banner
          tone="warning"
          title="The panel is off: set the ADMIN_PASSWORD environment variable and redeploy."
        />
      )}
    </main>
  );
}
