/** A line-by-line comparison of two texts: what stayed, what went and what came, in reading order. */

export interface DiffLine {
  type: "same" | "removed" | "added";
  text: string;
}

/** Beyond this many pairs of lines the table is not worth its memory: show the old text out and the new one in. */
const MAX_PAIRS = 1_000_000;

const linesOf = (text: string) => {
  const trimmed = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return trimmed ? trimmed.split("\n").map((line) => line.trimEnd()) : [];
};

/** The longest run of lines both have in common is kept; the rest is removed or added. Removals come first. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const removed = (text: string): DiffLine => ({ type: "removed", text });
  const added = (text: string): DiffLine => ({ type: "added", text });
  if (a.length * b.length > MAX_PAIRS) return [...a.map(removed), ...b.map(added)];

  // common[i][j]: how many lines the rest of a from i and the rest of b from j share.
  const common = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (common[i + 1][j] >= common[i][j + 1]) out.push(removed(a[i++]));
    else out.push(added(b[j++]));
  }
  return [...out, ...a.slice(i).map(removed), ...b.slice(j).map(added)];
}
