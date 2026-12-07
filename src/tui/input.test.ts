import { expect, test } from "bun:test";
import { InputParser } from "./input";

test("keys, mouse and paste", () => {
  const p = new InputParser();
  expect(p.feed("ab\r")).toEqual([{ text: "ab" }, { name: "enter" }]);
  expect(p.feed("\x1b[A\x1b[B\t\x1b")).toEqual([{ name: "up" }, { name: "down" }, { name: "tab" }, { name: "esc" }]);
  expect(p.feed("\x1b[<0;5;7M\x1b[<0;5;7m\x1b[<65;1;1M")).toEqual([
    { mouse: "press", x: 4, y: 6, button: 0 },
    { mouse: "wheel-down", x: 0, y: 0, button: 65 },
  ]);
  expect(p.feed("\x1b[200~line1\rline2")).toEqual([]);
  expect(p.feed("\x1b[201~")).toEqual([{ text: "line1\nline2" }]);
  // Function keys do nothing.
  expect(p.feed("\x1bOP\x1b[15~")).toEqual([]);
  // A sequence split across reads.
  expect(p.feed("\x1b[")).toEqual([]);
  expect(p.feed("D")).toEqual([{ name: "left" }]);
});
