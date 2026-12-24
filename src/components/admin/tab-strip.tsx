"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * The strip a page's views sit on. On a phone they do not all fit and it scrolls sideways; without this a later view
 * opens with its own tab out of sight.
 */
export function TabStrip({
  label,
  current,
  children,
}: {
  label: string;
  current: string;
  children: ReactNode;
}) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = strip.current;
    const tab = nav?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    if (!nav || !tab) return;
    // Only the strip moves: scrollIntoView would also move the page.
    const box = nav.getBoundingClientRect();
    if (tab.right > box.right || tab.left < box.left)
      nav.scrollLeft += tab.left + tab.width / 2 - (box.left + box.width / 2);
  }, [current]);
  return (
    <nav ref={strip} aria-label={label} className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      {children}
    </nav>
  );
}
