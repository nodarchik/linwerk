import type { ArticleBlock } from "./types";

/**
 * An article's body as one text a person can edit, and back:
 *
 *   a blank line      ends a block
 *   ## Heading
 *   - a list item     lines in a row are one list
 *   > a pull quote    lines in a row are one quote
 *   anything else     a paragraph; lines in a row are one paragraph
 *
 * Two more rules make the way there and back lose nothing. An indented line (two spaces) goes on with the heading or
 * list item above it. A backslash at the start of a line means "take the rest as it is", for a paragraph that would
 * otherwise read as a heading, a list, a quote or a blank line.
 */

const READS_AS_MARKUP = /^(?:## |- |> |>$|\\)/;

const escapeLine = (line: string) =>
  line.trim() === "" || READS_AS_MARKUP.test(line) ? `\\${line}` : line;

const unescapeLine = (line: string) => (line.startsWith("\\") ? line.slice(1) : line);

/** A heading or a list item, whose further lines are indented under it. */
function indented(marker: string, text: string): string {
  const [first, ...rest] = text.split("\n");
  const more = rest.map((l) => `  ${l.trim() === "" || l.startsWith("\\") ? `\\${l}` : l}`);
  return [marker + first, ...more].join("\n");
}

/** The body as text. A list without items has nothing to write and is left out. */
export function blocksToText(blocks: ArticleBlock[]): string {
  return blocks
    .flatMap((b) => {
      if (typeof b === "string") return [b.split("\n").map(escapeLine).join("\n")];
      if ("h" in b) return [indented("## ", b.h)];
      if ("list" in b)
        return b.list.length ? [b.list.map((item) => indented("- ", item)).join("\n")] : [];
      return [
        b.quote
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n"),
      ];
    })
    .join("\n\n");
}

/** The text as blocks: the reverse of blocksToText, and forgiving with what a person types. */
export function textToBlocks(text: string): ArticleBlock[] {
  const blocks: ArticleBlock[] = [];
  let open: "paragraph" | "heading" | "list" | "quote" | null = null;

  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const last = blocks.length - 1;
    if ((open === "heading" || open === "list") && line.startsWith("  ") && line.trim() !== "") {
      const more = `\n${unescapeLine(line.slice(2))}`;
      const block = blocks[last] as { h: string } | { list: string[] };
      if ("h" in block) block.h += more;
      else block.list[block.list.length - 1] += more;
    } else if (line.trim() === "") {
      open = null;
    } else if (line.startsWith("## ")) {
      blocks.push({ h: line.slice(3) });
      open = "heading";
    } else if (line.startsWith("- ")) {
      if (open === "list") (blocks[last] as { list: string[] }).list.push(line.slice(2));
      else blocks.push({ list: [line.slice(2)] });
      open = "list";
    } else if (line.startsWith("> ") || line === ">") {
      // An editor may strip the space after a ">" that has nothing behind it.
      if (open === "quote") (blocks[last] as { quote: string }).quote += `\n${line.slice(2)}`;
      else blocks.push({ quote: line.slice(2) });
      open = "quote";
    } else {
      if (open === "paragraph") blocks[last] = `${blocks[last] as string}\n${unescapeLine(line)}`;
      else blocks.push(unescapeLine(line));
      open = "paragraph";
    }
  }
  return blocks;
}

/** A figure an agent relied on, with the sentence it says it read it in. */
export interface FigureCheck {
  figure: string;
  url: string;
  quote: string;
}

/** The form agents/marketing.ts writes these warnings in. */
const COMPARE = /^Compare "([^"]+)" with (\S+): "([\s\S]*)"$/;

/** Splits a guard's warnings into the figures a person has to compare and everything else. */
export function splitWarnings(warnings: string[]): { figures: FigureCheck[]; other: string[] } {
  const figures: FigureCheck[] = [];
  const other: string[] = [];
  for (const warning of warnings) {
    const m = warning.match(COMPARE);
    if (m) figures.push({ figure: m[1], url: m[2], quote: m[3] });
    else other.push(warning);
  }
  return { figures, other };
}
