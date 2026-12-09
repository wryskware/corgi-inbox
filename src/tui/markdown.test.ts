import { expect, test } from "bun:test";
import { markdown, markdownRows } from "./markdown";
import { palette } from "./palette";
import { width, type Seg } from "./text";

const text = (segs: Seg[]) => segs.map(([s]) => s).join("");
const rows = (source: string, cells = 80) => markdownRows(markdown(source), cells).map(text);

test("paired emphasis nests and lasts across a written line break", () => {
  const segs = markdown("**bold *both*** __strong__ _soft\nwords_ ~~old~~ end")[0].segs;
  expect(text(segs)).toBe("bold both strong soft\nwords old end");
  for (const [word, style] of Object.entries({
    "bold ": { bold: true }, both: { bold: true, italic: true }, strong: { bold: true },
    "soft\nwords": { italic: true }, old: { strike: true }, " end": {},
  })) expect(segs.find(([s]) => s === word)?.[1]).toEqual(style);
  expect(markdown("*italic **both***")[0].segs.at(-1)).toEqual(["both", { italic: true, bold: true }]);
});

test("plain lines, in-word markers, and open markers are literal", () => {
  const plain = "  first line\nsecond line  \n\nsnake_case_name a*b*c 2 * 3 * 4 /src/a_b/c_d.ts *\n\n**left open\n\nno partner**";
  expect(rows(plain)).toEqual(plain.split("\n"));
});

test("inline code is opaque, and link destinations are dim and appear once", () => {
  const url = "https://site/a_b_c";
  const segs = markdown("`**raw**` [*read*](guide_(v2)) [" + url + "](" + url + ") " + url)[0].segs;
  expect(text(segs)).toBe(`**raw** read (guide_(v2)) ${url} ${url}`);
  expect(segs).toContainEqual(["**raw**", { fg: palette.cyan }]);
  expect(segs).toContainEqual(["read", { italic: true }]);
  expect(segs).toContainEqual([" (guide_(v2))", { fg: palette.dim }]);
});

test("headings keep their surrounding blank lines, quotes are dim, and rules fill their row", () => {
  const source = "before\n\n###### Title\n\n> a quote\n---\n***\n___";
  expect(rows(source, 10)).toEqual(["before", "", "Title", "", "│ a quote", ...Array(3).fill("─".repeat(10))]);
  const blocks = markdown(source);
  expect(blocks[2].segs).toEqual([["Title", { bold: true }]]);
  for (const [, style] of blocks[4].segs) expect(style?.fg).toBe(palette.dim);
});

test("list continuations hang below the text at each level", () => {
  expect(rows("- first\n  + **wide** 漢字 end\n* last\n12. one two three", 11))
    .toEqual(["• first", "  • wide", "    漢字", "    end", "• last", "12. one two", "    three"]);
  const deep = rows("                - 漢字漢字", 7);
  expect(deep.map(r => r.trim()).join("")).toBe("•漢字漢字");
  for (const row of deep) expect(width(row)).toBeLessThanOrEqual(7);
});

test("fenced code hard-wraps by cells, preserving spaces and literal markdown to the closing fence or EOF", () => {
  const source = "```ts\n  x 漢**\n\n```\nend\n~~~\n`a` ~~b~~";
  expect(rows(source, 6)).toEqual(["  x 漢", "**", "", "end", "`a` ~~", "b~~"]);
  const emoji = rows("~~~\naa❤️👍🏽", 3);
  for (const row of emoji) expect(width(row)).toBeLessThanOrEqual(3);
  expect(emoji.join("")).toBe("aa❤️👍🏽");
  for (const block of markdown(source).filter(b => b.hard)) expect(block.segs[0][1]?.fg).toBe(palette.cyan);
});

test("tables and HTML keep their contents as typed", () => {
  const source = "**h** | `b`\n--- | ---\n*x* | y\n\n<div>\n# title\n\n**bold**\n</div>";
  expect(rows(source)).toEqual(source.split("\n"));
});
