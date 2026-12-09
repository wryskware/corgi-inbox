import { describe, expect, test } from "bun:test";
import { Editor, layout, width, wrap, wrapSegs } from "./text";

/** Every non-space character of `text`, in order, from the rows: nothing lost. */
const chars = (s: string) => s.replace(/\s+/g, "");

describe("wrapping never cuts", () => {
  test("words wrap at spaces, each row fits, and every character is kept", () => {
    const text = "Should the drawdown stop at the old shoreline, or keep going until the inlet runs dry?";
    for (const w of [10, 17, 30, 200]) {
      const rows = wrap(text, w);
      for (const r of rows) expect(width(r)).toBeLessThanOrEqual(w);
      expect(chars(rows.join(""))).toBe(chars(text));
    }
    expect(wrap("aaa bbb ccc", 7)).toEqual(["aaa bbb", "ccc"]);
  });

  test("a word longer than a row is broken inside, and a long path starts on the row it is on", () => {
    const path = "/home/x/" + "a".repeat(30) + ".png";
    const rows = wrap("picture " + path, 20);
    expect(rows[0]).toBe("picture /home/x/aaaa");
    expect(rows.join("")).toBe("picture " + path);
    for (const r of rows) expect(width(r)).toBeLessThanOrEqual(20);
  });

  test("new lines always break, and an empty line is a row", () => {
    expect(wrap("a\n\nb", 10)).toEqual(["a", "", "b"]);
  });

  test("wide characters count two cells", () => {
    const rows = wrap("漢字漢字漢字", 5);
    for (const r of rows) expect(width(r)).toBeLessThanOrEqual(5);
    expect(rows.join("")).toBe("漢字漢字漢字");
  });

  test("styled runs wrap as one text and keep their styles; later rows hang", () => {
    const red = { bold: true };
    const rows = wrapSegs([["you  ", {}], ["one two three", red]], 10, 5);
    expect(rows.map(r => r.map(s => s[0]).join(""))).toEqual(["you  one", "     two", "     three"]);
    expect(rows[1][1]).toEqual(["two", red]);
  });

  test("the first row and the rest may have different widths", () => {
    const r = layout("aa bb cc dd", 2, 5);
    expect(r.map(x => "aa bb cc dd".slice(x.start, x.end))).toEqual(["aa", "bb cc", "dd"]);
  });
});

describe("the editor", () => {
  test("Ctrl+J and a paste give new lines; text is inserted at the cursor", () => {
    const e = new Editor();
    e.key({ text: "first" });
    e.key({ name: "newline" });
    e.key({ text: "second\nthird" });
    expect(e.text).toBe("first\nsecond\nthird");
    e.key({ name: "home" });
    e.key({ text: ">" });
    expect(e.text).toBe("first\nsecond\n>third");
  });

  test("up and down move through wrapped rows, keeping the column", () => {
    const e = new Editor("abcd efgh ijkl");
    e.width = 5; // rows: "abcd", "efgh", "ijkl"
    expect(e.layout().rows).toEqual(["abcd", "efgh", "ijkl"]);
    expect(e.layout().cursor).toEqual({ row: 2, x: 4 });
    e.cursor = 12; // after "ij"
    expect(e.key({ name: "up" })).toBe(true);
    expect(e.cursor).toBe(7); // after "ef"
    expect(e.key({ name: "up" })).toBe(true);
    expect(e.cursor).toBe(2);
    expect(e.key({ name: "up" })).toBe(false); // at the top: not taken
    expect(e.key({ name: "down" })).toBe(true);
    expect(e.cursor).toBe(7);
  });

  test("Enter is not the editor's: the card decides what it does", () => {
    const e = new Editor("x");
    expect(e.key({ name: "enter" })).toBe(false);
    expect(e.text).toBe("x");
  });

  test("backspace, delete, Ctrl+W and Ctrl+U", () => {
    const e = new Editor("one two three");
    e.key({ name: "ctrl-w" });
    expect(e.text).toBe("one two ");
    e.key({ name: "backspace" });
    expect(e.text).toBe("one two");
    e.cursor = 0;
    e.key({ name: "delete" });
    expect(e.text).toBe("ne two");
    const f = new Editor("a\nbc");
    f.key({ name: "ctrl-u" });
    expect(f.text).toBe("a\n");
  });
});
