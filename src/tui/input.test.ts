import { expect, test } from "bun:test";
import { InputParser } from "./input";

test("keys, mouse and paste", () => {
  const p = new InputParser();
  expect(p.feed("ab\r")).toEqual([{ text: "ab" }, { name: "enter" }]);
  expect(p.feed("\x1b[A\x1b[B\t\x1b")).toEqual([{ name: "up" }, { name: "down" }, { name: "tab" }, { name: "esc" }]);
  expect(p.feed("\x1b[<0;5;7M\x1b[<0;5;7m\x1b[<65;1;1M")).toEqual([
    { mouse: "press", x: 4, y: 6, button: 0 },
    { mouse: "release", x: 4, y: 6, button: 0 },
    { mouse: "wheel-down", x: 0, y: 0, button: 65 },
  ]);
  expect(p.feed("\x1b[200~line1\rline2")).toEqual([]);
  expect(p.feed("\x1b[201~")).toEqual([{ text: "line1\nline2", paste: true }]);
  // Function keys do nothing.
  expect(p.feed("\x1bOP\x1b[15~")).toEqual([]);
  // A sequence split across reads.
  expect(p.feed("\x1b[")).toEqual([]);
  expect(p.feed("D")).toEqual([{ name: "left" }]);
});

test("Alt+Enter (Escape then Enter in one read) is its own key; Ctrl+J is a new line, not Enter", () => {
  const p = new InputParser();
  expect(p.feed("\x1b\r")).toEqual([{ name: "alt-enter" }]);
  expect(p.feed("a\nb")).toEqual([{ text: "a" }, { name: "newline" }, { text: "b" }]);
  expect(p.feed("\x13\x0f\x04\x10\x12\x16\x06")).toEqual([
    { name: "ctrl-s" },
    { name: "ctrl-o" },
    { name: "ctrl-d" },
    { name: "ctrl-p" },
    { name: "ctrl-r" },
    { name: "ctrl-v" },
    { name: "ctrl-f" },
  ]);
  // Escape alone, then Enter in a later read, stay two keys.
  expect(p.feed("\x1b")).toEqual([{ name: "esc" }]);
  expect(p.feed("\r")).toEqual([{ name: "enter" }]);
});

test("a paste with new lines and Enter in it is text: it never presses Enter", () => {
  const p = new InputParser();
  expect(p.feed("\x1b[200~one\r\ntwo\rthree\n\x1b[201~")).toEqual([{ text: "one\ntwo\nthree\n", paste: true }]);
});
