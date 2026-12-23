import type { Metadata } from "next";
import { NotFoundContent } from "@/components/layout/NotFoundContent";

export const metadata: Metadata = { title: "Page not found" };

/** notFound() thrown by a page of the site. A URL that matches no route at all is answered by global-not-found.tsx. */
export default function NotFound() {
  return <NotFoundContent />;
}
