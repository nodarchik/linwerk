import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AppSidebar } from "@/components/admin/shell/app-sidebar";
import { CrumbProvider, Crumbs } from "@/components/admin/shell/crumbs";
import { RefreshOnReturn } from "@/components/admin/shell/reload";
import { DatabaseProblem, StateBadges, SystemBanners } from "@/components/admin/shell/system-state";
import { SignInLink, ToSignIn } from "@/components/admin/shell/to-sign-in";
import { ClockProvider } from "@/components/admin/time";
import { Separator } from "@/components/ui/separator";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { links } from "@/lib/admin/links";
import { isSignedIn } from "@/lib/server/admin-auth";
import { hasDatabase } from "@/lib/server/db";
import { panelState } from "@/lib/server/growth/admin/shell";
import { logFailure } from "@/lib/server/growth/redact";
import { signOutAction } from "./actions";

/**
 * The frame around every page behind the sign-in: menu, breadcrumbs, the state of the system. A layout is not drawn
 * again when the person moves between pages, so its sign-in check is not enough: every page has its own.
 */
export default async function PanelLayout({ children }: { children: ReactNode }) {
  let signedIn: boolean;
  try {
    signedIn = await isSignedIn();
  } catch (err) {
    unstable_rethrow(err);
    logFailure("[admin] the session could not be checked", err);
    // Nobody knows who this is, so nothing of the panel is shown. error.tsx does not cover this layout.
    return (
      <main className="p-6">
        <DatabaseProblem database={hasDatabase() ? "down" : "missing"} />
      </main>
    );
  }
  if (!signedIn)
    return (
      <Suspense fallback={<SignInLink href={links.login} />}>
        <ToSignIn />
      </Suspense>
    );
  const [state, jar] = await Promise.all([panelState(), cookies()]);
  return (
    <ClockProvider timezone={state.timezone} renderedAt={state.readAt}>
      <SidebarProvider defaultOpen={jar.get("sidebar_state")?.value !== "false"}>
        <a
          href="#main-content"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          Skip to content
        </a>
        <AppSidebar waiting={state.waiting} signOut={signOutAction} />
        <CrumbProvider>
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background px-4 md:px-6">
              <SidebarTrigger className="-ml-1.5 size-8" />
              <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
              <Crumbs />
              <div className="ml-auto flex shrink-0 items-center pl-2">
                <StateBadges state={state} />
              </div>
            </header>
            <main
              id="main-content"
              tabIndex={-1}
              className="mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col gap-6 px-4 py-6 outline-none md:px-6"
            >
              <noscript>This panel needs JavaScript.</noscript>
              {state.database === "ok" ? (
                <>
                  <SystemBanners state={state} />
                  {children}
                </>
              ) : (
                <DatabaseProblem database={state.database} />
              )}
            </main>
          </div>
        </CrumbProvider>
      </SidebarProvider>
      <RefreshOnReturn />
      <Toaster theme="light" position="bottom-right" />
    </ClockProvider>
  );
}
