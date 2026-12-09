import { expect, test } from "bun:test";
import { cellText, highlight, selectedText, spans, wordAt } from "./select";

const RED = "\x1b[48;2;1;2;3m";
const SEL = [9, 9, 9] as const;

test("a selection covers cells in reading order, either way round", () => {
  const fwd = spans({ a: { x: 3, y: 1 }, b: { x: 2, y: 3 } }, 10);
  expect([...fwd]).toEqual([
    [1, [3, 10]],
    [2, [0, 10]],
    [3, [0, 3]],
  ]);
  expect(spans({ a: { x: 2, y: 3 }, b: { x: 3, y: 1 } }, 10)).toEqual(fwd);
  expect([...spans({ a: { x: 5, y: 0 }, b: { x: 2, y: 0 } }, 10)]).toEqual([[0, [2, 6]]]);
});

test("inside the open card only its text area is covered", () => {
  const card = { y0: 2, y1: 6, inner: { y0: 3, y1: 5, x0: 3, x1: 8 } };
  // From the top border to the bottom border: the inner rows, inside the margins.
  expect([...spans({ a: { x: 0, y: 2 }, b: { x: 9, y: 6 } }, 10, card)]).toEqual([
    [3, [3, 8]],
    [4, [3, 8]],
    [5, [3, 8]],
  ]);
  // One end outside the box: as on any screen.
  expect(spans({ a: { x: 0, y: 1 }, b: { x: 9, y: 3 } }, 10, card).get(3)).toEqual([0, 10]);
});

test("the copied text has no colours, no trailing spaces, and a wide character once", () => {
  const lines = [`${RED}ab  `, `\x1b[1m漢x\x1b[0m   `, "    "];
  expect(cellText(lines[1])).toEqual(["漢", "", "x", " ", " ", " "]);
  expect(selectedText(lines, spans({ a: { x: 0, y: 0 }, b: { x: 5, y: 1 } }, 6))).toBe("ab\n漢x");
  // Starting on a wide character's second half takes the character.
  expect(selectedText(lines, spans({ a: { x: 1, y: 1 }, b: { x: 2, y: 1 } }, 6))).toBe("漢x");
  expect(selectedText(lines, spans({ a: { x: 0, y: 2 }, b: { x: 3, y: 2 } }, 6))).toBe("");
});

test("a word stops at spaces and box drawing", () => {
  const lines = [" │ hello-there, you │"];
  expect(wordAt(lines, { x: 6, y: 0 })).toEqual({ a: { x: 3, y: 0 }, b: { x: 14, y: 0 } });
  expect(wordAt(lines, { x: 1, y: 0 })).toBeNull();
  expect(wordAt(lines, { x: 2, y: 0 })).toBeNull();
});

test("the highlight changes the background only, and keeps the text and its width", () => {
  const line = `${RED}\x1b[38;2;4;5;6mabc${RED}def\x1b[0m`;
  const out = highlight(line, 1, 4, SEL);
  expect(cellText(out).join("")).toBe("abcdef");
  expect(out).toContain("\x1b[48;2;9;9;9mbc");
  // The colour of "d" comes back after the background set mid-selection, then the line's own.
  expect(out).toContain(`${RED}\x1b[48;2;9;9;9md${RED}ef`);
  expect(highlight(line, 0, 0, SEL)).toBe(line);
});
