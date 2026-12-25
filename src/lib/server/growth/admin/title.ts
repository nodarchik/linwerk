import "server-only";
import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import { isSignedIn } from "../../admin-auth";

/**
 * The browser-tab title of a detail page, for its generateMetadata. Next works a title out apart from the page and its
 * layout, so neither of their sign-in checks covers it: without this one, a company's name would reach a stranger.
 *
 * `name` reads it, through the same cache() as the page; nothing there means there is no such row. `kind` stands in
 * when the database does not answer: the page itself reports that.
 */
export async function detailTitle(
  kind: string,
  name: () => string | null | undefined | Promise<string | null | undefined>,
): Promise<Metadata> {
  try {
    if (!(await isSignedIn())) return {};
  } catch (err) {
    unstable_rethrow(err);
    return {}; // the frame reports it
  }
  try {
    return { title: (await name()) || "Not found" };
  } catch {
    return { title: kind };
  }
}
