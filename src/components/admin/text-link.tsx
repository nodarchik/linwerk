import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const LOOK =
  "rounded-sm underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** A link inside the panel. */
export function TextLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={cn(LOOK, className)}>
      {children}
    </Link>
  );
}

export const isWebAddress = (href: string) => /^https?:\/\/[^\s]+$/i.test(href);

/**
 * A link out of the panel, for addresses that came from research, a reply or a model. Anything but http and https is
 * shown as text. Without children it shows the address in short form.
 */
export function ExternalLink({
  href,
  className,
  children,
}: {
  href: string | null | undefined;
  className?: string;
  children?: ReactNode;
}) {
  const shown = children ?? href?.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
  if (!href || !isWebAddress(href)) return <span className={className}>{shown}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(LOOK, "wrap-anywhere", className)}
    >
      {shown}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** Plain text with the web addresses in it made into links. */
export function Linkified({ children }: { children: string }) {
  // Punctuation that ends a sentence is not part of the address.
  const pieces = children.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]}'])/i);
  return pieces.map((piece, i) =>
    i % 2 ? <ExternalLink key={i} href={piece} /> : <span key={i}>{piece}</span>,
  );
}
