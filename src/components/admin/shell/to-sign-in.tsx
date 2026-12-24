"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { links } from "@/lib/admin/links";

/** The link itself. Without the address to return to, it is also what stands here until that address is known. */
export function SignInLink({ href }: { href: string }) {
  return (
    <main className="p-6 text-sm">
      <a href={href} className="underline underline-offset-4">
        Sign in
      </a>
    </main>
  );
}

/**
 * What the frame shows to someone who is not signed in: a way to the sign-in page that remembers the address, query
 * included. A layout does not know its address on the server, and a link in the morning email should not be lost.
 */
export function ToSignIn() {
  const path = usePathname();
  const query = useSearchParams().toString();
  const to = `${links.login}?to=${encodeURIComponent(query ? `${path}?${query}` : path)}`;
  useEffect(() => window.location.replace(to), [to]);
  return <SignInLink href={to} />;
}
