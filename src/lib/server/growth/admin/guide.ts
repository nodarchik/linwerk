import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { links } from "@/lib/admin/links";

/* The guide for the people who use the panel. Its text is docs/growth/admin-guide.md itself: with one copy, the page and
   the document cannot say different things. The build adds the file to the deployment because the path below can be
   read off the code: written with a variable in it, it would add the whole project instead. */

const read = () => readFile(path.join(process.cwd(), "docs/growth/admin-guide.md"), "utf8");

/**
 * The guide as the page shows it, or null when the file is not there. The page has its own title, so the one of the
 * document goes. A link to a place in the guide becomes one to the same place on the page; a link to another document
 * stays plain text, because the panel does not hold it.
 */
export async function readGuide(from: () => Promise<string> = read): Promise<string | null> {
  let text: string;
  try {
    text = await from();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  return text.replace(/^# .*\n+/, "").replace(/\]\(#/g, `](${links.guide}#`);
}
