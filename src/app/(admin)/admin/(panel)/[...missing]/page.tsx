import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/server/admin-auth";

export const metadata: Metadata = { title: "Not found" };

/** An address the panel does not know. Without this page the website's own "not found" would answer it. */
export default async function UnknownPage() {
  await requireAdmin();
  notFound();
}
