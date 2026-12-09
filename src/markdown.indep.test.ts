// Independent tests of MARKDOWN: an agent's or a model's text is drawn with its
// markdown in an open card. Expectations come from the requirements, not the code:
// - inline: ** and __ bold, * and _ italic, both nesting; `code` in another colour
//   with nothing parsed inside (a two-backtick span may hold one); ~~strike~~;
//   [text](url) as "text (url)", once when the text is the url; a bare url as
//   typed; \* and \_ are the characters (R2);
// - a marker that is not emphasis shows as typed (in-word markers, arithmetic,
//   globs, pointers, *args, a tilde path, an unclosed marker); for any text, the
//   drawn characters are the input's minus only the markers drawn as markdown (R3);
// - headings (# to ######), lists with hanging indents and nesting, quotes with a
//   bar, fenced code (literal, hard wrapped, unclosed runs to the end), rules,
//   tables and HTML as typed, line breaks and blank lines kept (R4);
// - no row wider than the card, wide glyphs included, no word lost (R5);
// - on screen: agent, dispatcher, report body and a thread's last message draw
//   markdown, the question stays bold with code and emphasis inside, your words
//   and notes show as typed (R1); no escape sequence from the text reaches the
//   terminal, and SGR 1/3/9 are on exactly over the styled words (R6); a drag
//   copies the text as drawn (R7); text without markdown draws as before (R8).
// Pure functions are checked with hand-worked cases and two seeded generators;
// the screen through `App` with raw bytes (test/indep_harness.ts), a fixed clock
// and temp folders.
import { afterEach, describe, expect, test } from "bun:test";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, DOWN, ENTER, harness, until, UP, type Harness } from "../test/indep_harness";
import { markdown, markdownRows, questionSegs } from "./tui/markdown";
import { width, wrap, type Seg } from "./tui/text";

afterEach(cleanAll);

// ---------- helpers for the pure functions ----------

const textOf = (segs: Seg[]) => segs.map(([s]) => s).join("");
const segsOf = (source: string) => markdown(source).flatMap(b => b.segs);
const rowsOf = (source: string, cells = 80) => markdownRows(markdown(source), cells).map(textOf);
const flags = (st: Seg[1]) => (st?.bold ? "b" : "") + (st?.italic ? "i" : "") + (st?.strike ? "s" : "");

/** Each drawn character with its style, in order. */
function chars(segs: Seg[]) {
  return segs.flatMap(([t, st]) => [...t].map(ch => ({ ch, st })));
}

/** The style shared by every character of the first `word` in the drawn text; fails if they differ. */
function styleOf(segs: Seg[], word: string) {
  const cs = chars(segs);
  const text = cs.map(c => c.ch).join("");
  const at = [...text.slice(0, text.indexOf(word))].length;
  expect(text).toContain(word);
  const span = cs.slice(at, at + [...word].length);
  const first = span[0].st;
  for (const c of span) expect({ ch: c.ch, flags: flags(c.st), fg: c.st?.fg }).toEqual({ ch: c.ch, flags: flags(first), fg: first?.fg });
  return { flags: flags(first), fg: first?.fg };
}

/** A small seeded generator (mulberry32), so a failure replays. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];

// ---------- R2: inline ----------

describe("inline markdown (R2)", () => {
  const cases: { src: string; text: string; spans: [string, string][] }[] = [
    { src: "**x** and __y__ end", text: "x and y end", spans: [["x", "b"], [" and ", ""], ["y", "b"], [" end", ""]] },
    { src: "*x* and _y_ end", text: "x and y end", spans: [["x", "i"], [" and ", ""], ["y", "i"], [" end", ""]] },
    { src: "***x*** end", text: "x end", spans: [["x", "bi"], [" end", ""]] },
    { src: "**_x_** end", text: "x end", spans: [["x", "bi"], [" end", ""]] },
    { src: "**out *in* out** after", text: "out in out after", spans: [["out ", "b"], ["in", "bi"], [" out", "b"], [" after", ""]] },
    { src: "was ~~gone~~ now", text: "was gone now", spans: [["gone", "s"], [" now", ""]] },
  ];
  for (const c of cases) {
    test(`emphasis: ${JSON.stringify(c.src)}`, () => {
      const segs = segsOf(c.src);
      expect(textOf(segs)).toBe(c.text);
      for (const [word, f] of c.spans) expect([word, styleOf(segs, word).flags]).toEqual([word, f]);
    });
  }

  test("inline code loses its backticks, takes another colour, and nothing inside it is parsed; two backticks may hold one", () => {
    const segs = segsOf("run `a *b* _c_ [d](e)` now");
    expect(textOf(segs)).toBe("run a *b* _c_ [d](e) now");
    const inside = styleOf(segs, "a *b* _c_ [d](e)");
    expect(inside.flags).toBe("");
    expect(inside.fg).toBeDefined();
    expect(inside.fg).not.toEqual(styleOf(segs, "run ").fg);

    const two = segsOf("say ``a`b`` ok");
    expect(textOf(two)).toBe("say a`b ok");
    expect(styleOf(two, "a`b").fg).toEqual(inside.fg);

    // A backslash inside code is not an escape: nothing inside is parsed.
    expect(textOf(segsOf("type `a\\*b\\_c` here"))).toBe("type a\\*b\\_c here");
    expect(rowsOf("```\n\\*x\\* `y`\n```")).toEqual(["\\*x\\* `y`"]);
  });

  test("a link shows its text then its url in parentheses, once when the text is the url; a bare url is as typed", () => {
    expect(textOf(segsOf("see [the docs](https://e.org/x) now"))).toBe("see the docs (https://e.org/x) now");
    expect(textOf(segsOf("go [https://e.org/a](https://e.org/a) now"))).toBe("go https://e.org/a now");
    const bare = "at https://e.org/a_b_c/*d*/~~e~~/__f__ end";
    const segs = segsOf(bare);
    expect(textOf(segs)).toBe(bare);
    for (const c of chars(segs)) expect(flags(c.st)).toBe("");
  });

  test("\\* and \\_ show the character without the backslash, and start no emphasis", () => {
    const segs = segsOf("\\*not\\* and \\_this\\_ either");
    expect(textOf(segs)).toBe("*not* and _this_ either");
    for (const c of chars(segs)) expect(flags(c.st)).toBe("");
  });
});

// ---------- R3: the shown text is never wrong ----------

describe("markers that are not emphasis show as typed (R3)", () => {
  const literal = [
    "snake_case_name and other_name_here",
    "a*b*c",
    "2*3*4",
    "__init__.py and __main__.py",
    "/home/user/my_file_name.py",
    "2 * 3 * 4",
    "src/*.ts and src/**/*.test.ts",
    "*.md",
    "see *.md, then src/*.ts",
    "*foo*.ts",
    "int *p",
    "char **argv",
    "def f(*args, **kwargs):",
    "~/.config and ~/.local",
    "**open",
    "a **b c",
    "_open and more",
    "~~open",
    "`open",
  ];
  for (const src of literal) {
    test(JSON.stringify(src), () => {
      const segs = segsOf(src);
      expect(textOf(segs)).toBe(src);
      expect(chars(segs).map(c => flags(c.st)).join("")).toBe("");
    });
  }

  test("a closed span next to an unclosed marker: the span is drawn, the stray marker stays", () => {
    const segs = segsOf("**done** and **open");
    expect(textOf(segs)).toBe("done and **open");
    expect(styleOf(segs, "done").flags).toBe("b");
    expect(styleOf(segs, " and **open").flags).toBe("");
    const first = segsOf("*a **b** c");
    expect(textOf(first)).toBe("*a b c");
    expect(styleOf(first, "b").flags).toBe("b");
    expect(styleOf(first, "*a ").flags).toBe("");
  });

  // Generated text of words, spaces, line breaks and markers. Marker tokens are
  // never glued to each other, so no fence line (``` or ~~~ with a word) and no
  // rule can be formed by accident; a line starting "* " or "** " may become a
  // list item, whose marker turns into "•", which is why "•" is removed too.
  const WORDS = ["alpha", "beta", "gamma", "x", "snake_case", "a*b", "src/x.ts", "漢字", "👍🏽", "2", "end."];
  const MARKERS = ["*", "**", "_", "__", "~~", "`", "``", "\\*", "\\_"];
  const SEPS = ["", " ", " ", " ", "\n"];
  const DROPPABLE = /[*_~`\\•\s]/g;
  function generate(r: () => number) {
    const n = 1 + Math.floor(r() * 14);
    let out = "";
    let prevMarker = false;
    for (let i = 0; i < n; i++) {
      const marker = r() < 0.45;
      const tok = marker ? pick(r, MARKERS) : pick(r, WORDS);
      if (i > 0) out += marker && prevMarker ? " " : pick(r, SEPS);
      out += tok;
      prevMarker = marker;
    }
    return out;
  }

  test("property: for generated text, the drawn characters are the input's minus only marker characters, and every row fits", () => {
    const r = rng(20261209);
    for (let i = 0; i < 400; i++) {
      const src = generate(r);
      const blocks = markdown(src);
      const drawn = blocks.flatMap(b => b.segs).map(([s]) => s).join("");
      expect({ src, kept: drawn.replace(DROPPABLE, "") }).toEqual({ src, kept: src.replace(DROPPABLE, "") });
      for (const cells of [4, 9, 23]) {
        const rows = markdownRows(blocks, cells).map(textOf);
        for (const row of rows) expect({ src, cells, row, w: width(row) <= cells }).toEqual({ src, cells, row, w: true });
        // No word lost to the wrap: the rows hold what the blocks hold.
        expect({ src, cells, rows: rows.join("").replace(/\s/g, "") }).toEqual({ src, cells, rows: drawn.replace(/\s/g, "") });
      }
    }
  });
});

// ---------- R4 and R5: blocks and wrapping ----------

describe("blocks (R4) and wrapping (R5)", () => {
  test("# to ###### headings are bold with the # gone; seven #, or no space, stay as typed", () => {
    expect(rowsOf("## Plan *now*\nnext line")).toEqual(["Plan now", "next line"]);
    const segs = markdown("## Plan *now*\nnext line").flatMap(b => b.segs);
    expect(styleOf(segs, "Plan ").flags).toBe("b");
    expect(styleOf(segs, "now").flags).toBe("bi");
    expect(styleOf(segs, "next line").flags).toBe("");
    expect(rowsOf("###### six")).toEqual(["six"]);
    expect(rowsOf("####### seven")).toEqual(["####### seven"]);
    expect(rowsOf("#hashtag and C#")).toEqual(["#hashtag and C#"]);
  });

  test("list items keep their marker (-, *, + as •; 1. kept), wrapped lines hang under the text, nesting keeps its indent", () => {
    expect(rowsOf("- one two three four", 10)).toEqual(["• one two", "  three", "  four"]);
    expect(rowsOf("1. alpha beta gamma", 12)).toEqual(["1. alpha", "   beta", "   gamma"]);
    expect(rowsOf("+ plus\n* star *em*")).toEqual(["• plus", "• star em"]);
    expect(styleOf(segsOf("* star *em*"), "em").flags).toBe("i");
    expect(rowsOf("- a\n  - b\n    - c")).toEqual(["• a", "  • b", "    • c"]);
    expect(rowsOf("- a\n  - bb cc dd", 8)).toEqual(["• a", "  • bb", "    cc", "    dd"]);
  });

  test("a quote gets a bar in place of its >, and its text keeps its emphasis", () => {
    const [row] = rowsOf("> quoted **b**");
    expect(row.endsWith("quoted b")).toBe(true);
    const bar = row.slice(0, row.indexOf("quoted")).trim();
    expect(bar.length).toBeGreaterThan(0);
    expect(bar).not.toContain(">");
    expect(styleOf(segsOf("> quoted **b**"), "b").flags).toBe("b");
  });

  test("fenced code loses its fences and draws line for line with nothing parsed; the text after it is markdown again", () => {
    const src = "```python\nx = a*b*c  # **no**\n  indented `tick` _u_\n```\nafter *it*";
    expect(rowsOf(src)).toEqual(["x = a*b*c  # **no**", "  indented `tick` _u_", "after it"]);
    const blocks = markdown(src);
    for (const b of blocks.slice(0, 2)) for (const c of chars(b.segs)) expect(flags(c.st)).toBe("");
    expect(styleOf(segsOf(src), "it").flags).toBe("i");

    expect(rowsOf("~~~\n~~x~~ # h\n~~~")).toEqual(["~~x~~ # h"]);
    // Unclosed: runs to the end, blank line and heading included.
    expect(rowsOf("```\n**a**\n\n# b")).toEqual(["**a**", "", "# b"]);
  });

  test("a code line wider than the card wraps hard, every character (spaces too) kept", () => {
    const line = "ab cdefgh  ij";
    const rows = rowsOf("```\n" + line + "\n```", 4);
    for (const row of rows) expect(width(row)).toBeLessThanOrEqual(4);
    expect(rows.join("")).toBe(line);
  });

  test("a line of only ---, *** or ___ is a rule across the card, also right under a paragraph line", () => {
    for (const mark of ["---", "***", "___"]) {
      const rows = rowsOf(`text\n${mark}\nmore`, 6);
      expect(rows[0]).toBe("text");
      expect(rows[2]).toBe("more");
      expect(rows).toHaveLength(3);
      expect(width(rows[1])).toBe(6);
      expect(rows[1]).toMatch(/^(.)\1*$/u);
      expect(rows[1]).not.toContain(mark[0]);
    }
  });

  test("tables and HTML stay as typed", () => {
    const table = "| a | **b** |\n|---|:-:|\n| `1` | _2_ |";
    expect(rowsOf(table)).toEqual(table.split("\n"));
    const html = "<details>\n<summary>**x**</summary>\n</details>";
    expect(rowsOf(html)).toEqual(html.split("\n"));
    expect(rowsOf("a <b>bold</b> c")).toEqual(["a <b>bold</b> c"]);
  });

  test("line breaks inside a paragraph are kept, and blank lines stay blank", () => {
    expect(rowsOf("one\ntwo\n\n\nthree")).toEqual(["one", "two", "", "", "three"]);
  });

  test("wide characters and emoji: no row wider than the card, nothing lost, dropped markers take no width", () => {
    const src = "**漢字漢字** 👍🏽👍🏽 *かな* ❤️ end";
    for (const cells of [4, 5, 7]) {
      const rows = rowsOf(src, cells);
      for (const row of rows) expect([cells, row, width(row) <= cells]).toEqual([cells, row, true]);
      expect(rows.join("").replace(/\s/g, "")).toBe("漢字漢字👍🏽👍🏽かな❤️end");
    }
    // Markers take no width: "**ab** cd" is 5 cells drawn, so it fits a row of 5.
    expect(rowsOf("**ab** cd", 5)).toEqual(["ab cd"]);
  });

  test("a style lasts across the rows it wraps onto, and a url longer than the card wraps without losing a character", () => {
    const rows = markdownRows(markdown("- **one two three four** after"), 9);
    expect(rows.map(textOf)).toEqual(["• one two", "  three", "  four", "  after"]);
    for (const [i, word] of ["one two", "three", "four"].entries()) expect(styleOf(rows[i], word).flags).toBe("b");
    expect(styleOf(rows[3], "after").flags).toBe("");

    const url = "https://example.org/a_very/long*path*/name_here";
    const urlRows = rowsOf(`see ${url} ok`, 10);
    for (const row of urlRows) expect(width(row)).toBeLessThanOrEqual(10);
    expect(urlRows.join("").replace(/\s/g, "")).toBe(`see${url}ok`);
  });
});

// ---------- R8 (pure): text without markdown draws as before ----------

describe("text without markdown (R8)", () => {
  test("spaces, leading indents, blank lines and punctuation are kept as typed", () => {
    const plain = "  leading two\nfour    spaces inside\n    indented four\n\nC# and #tag, 3 > 2, a-b, 50% (x) [y] {z} 1+1=2";
    expect(rowsOf(plain)).toEqual(plain.split("\n"));
    for (const c of chars(segsOf(plain))) expect(flags(c.st)).toBe("");
  });

  test("property: generated plain text wraps exactly as plain word wrapping did", () => {
    // Before, an agent's message was drawn with `wrap(text, width)`; for text with no
    // markdown the rows must be the same.
    const r = rng(7);
    const words = ["alpha", "beta", "gamma", "delta", "a-b", "x.y", "3", "(note)", "50%", "C#", "it's", "q?", "verylongwordthatwraps"];
    for (let i = 0; i < 200; i++) {
      const lines = Array.from({ length: 1 + Math.floor(r() * 4) }, () => {
        if (r() < 0.15) return "";
        const lead = " ".repeat(Math.floor(r() * 3));
        return lead + Array.from({ length: 1 + Math.floor(r() * 8) }, () => pick(r, words)).join(pick(r, [" ", " ", "  "]));
      });
      const src = lines.join("\n");
      for (const cells of [8, 13, 30]) {
        expect({ src, cells, rows: rowsOf(src, cells) }).toEqual({ src, cells, rows: wrap(src, cells) });
      }
    }
  });
});

// ---------- the question (R1) ----------

describe("a card's question (R1)", () => {
  test("stays bold, with inline code and emphasis drawn inside it; a glob in it stays as typed", () => {
    const segs = questionSegs("Use `npm ci` or *yarn* here?");
    expect(textOf(segs)).toBe("Use npm ci or yarn here?");
    for (const c of chars(segs)) expect(c.st?.bold).toBe(true);
    expect(styleOf(segs, "yarn").flags).toBe("bi");
    expect(styleOf(segs, "npm ci").fg).not.toEqual(styleOf(segs, "Use ").fg);
    const glob = "Delete src/*.ts and *.md now?";
    expect(textOf(questionSegs(glob))).toBe(glob);
  });
});

// ---------- the screen ----------

const T0 = Date.parse("2026-12-09T12:00:00Z");

/** Records every string the tab writes. */
function rawOut(h: Harness): () => string {
  const raw: string[] = [];
  const out = h.app.d.stdout as unknown as { write: (s: string) => boolean };
  const inner = out.write;
  out.write = (s: string) => (raw.push(s), inner(s));
  return () => raw.join("");
}

/** The last thing written for screen row `y` (0-based), escape codes and all. */
function rawRow(all: string, y: number): string {
  const parts = all.split(/\x1b\[(\d+);1H/);
  let last = "";
  for (let i = 1; i < parts.length; i += 2) if (Number(parts[i]) === y + 1) last = parts[i + 1];
  return last;
}

/** Each visible character of a raw row with the bold, italic and strike in force when it was written. */
function attrs(raw: string) {
  const out: { ch: string; f: string }[] = [];
  let b = false,
    i = false,
    s = false;
  const re = /\x1b\[([0-9;?]*)([A-Za-z])|([^\x1b])/gu;
  for (const m of raw.matchAll(re)) {
    if (m[3] !== undefined) {
      out.push({ ch: m[3], f: (b ? "b" : "") + (i ? "i" : "") + (s ? "s" : "") });
      continue;
    }
    if (m[2] !== "m") continue;
    const ps = (m[1] || "0").split(";").map(Number);
    for (let k = 0; k < ps.length; k++) {
      const p = ps[k];
      if (p === 38 || p === 48) {
        k += ps[k + 1] === 2 ? 4 : 2;
        continue;
      }
      if (p === 0) b = i = s = false;
      else if (p === 1) b = true;
      else if (p === 22) b = false;
      else if (p === 3) i = true;
      else if (p === 23) i = false;
      else if (p === 9) s = true;
      else if (p === 29) s = false;
    }
  }
  return out;
}

/** The open card's rows, border included. */
function box(h: Harness): string[] {
  const top = h.sink.lines.findIndex(l => (l ?? "").includes("┌"));
  const bottom = h.sink.lines.findIndex((l, i) => i > top && (l ?? "").includes("└"));
  return top < 0 || bottom < 0 ? [] : h.sink.lines.slice(top, bottom + 1).map(l => l ?? "");
}

describe("on screen", () => {
  test("agent, dispatcher and report text draw markdown; your words and notes show as typed (R1); rows fit (R5)", async () => {
    const h = harness({ now: () => T0, columns: 60 });
    const c = h.file(7, { question: "Pick `north` or *south*?" });
    h.store.say(c.id, "my **own** words, _as typed_ and # kept");
    h.store.reply(c.id, { text: "## Findings\n- **north** gauge drifts\n  - nested 漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字 item\n> quoted line" }, h.asker(7));
    h.store.note(c.id, "a note with `ticks` and *stars*");
    h.store.dispatcherSaid(c.id, { text: "Try [the guide](https://e.org/g) or ~~old~~ way." });
    const r = h.file(8, { kind: "report", question: "Gauge survey done\n### Results\n1. **all** good", options: [], pick: null } as any);
    await h.ready();
    expect(h.openId()).toBe(c.id);
    const screen = h.sink.text();
    // The question keeps its sentence without the markers.
    expect(screen).toContain("Pick north or south?");
    // Your words and the note, exactly as typed.
    expect(screen).toContain("my **own** words, _as typed_ and # kept");
    expect(screen).toContain("a note with `ticks` and *stars*");
    // The agent's reply and the dispatcher's words, drawn.
    expect(screen).toContain("Findings");
    expect(screen).not.toContain("## Findings");
    expect(screen).toContain("• north gauge drifts");
    expect(screen).not.toContain("**north**");
    expect(screen).not.toContain("> quoted line");
    expect(screen).toContain("quoted line");
    expect(screen).toContain("Try the guide (https://e.org/g) or old way.");
    for (const l of h.sink.lines) expect(width(l ?? "")).toBeLessThanOrEqual(60);
    const words = box(h).join(" ").replace(/[│┌┐└┘─\s]/g, "");
    expect(words).toContain("nested漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字item");

    // The report: its first line the title, the body drawn.
    for (let i = 0; i < 20 && h.openId() !== r.id; i++) await h.keys(DOWN);
    for (let i = 0; i < 20 && h.openId() !== r.id; i++) await h.keys(UP);
    if (h.openId() !== r.id) {
      const y = h.sink.row("Gauge survey done");
      await h.keys(`\x1b[<0;6;${y + 1}M\x1b[<0;6;${y + 1}m`);
    }
    expect(h.openId()).toBe(r.id);
    const rep = box(h).join("\n");
    expect(rep).toContain("Gauge survey done");
    expect(rep).toContain("Results");
    expect(rep).not.toContain("### Results");
    expect(rep).toContain("1. all good");
  });

  test("a thread's last message on a new card to it is drawn with its markdown (R1)", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    const path = join(h.state, "claude.jsonl");
    const message = "# Done\n- **north** gauge `ok`\n\nsee *notes*";
    writeFileSync(path, JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: message }] } }) + "\n");
    utimesSync(path, (T0 - 60_000) / 1000, (T0 - 60_000) / 1000);
    const list = JSON.parse(h.corgi.list);
    list.result.panes.find((p: { id: number }) => p.id === 7).agent.transcript = path;
    h.corgi.list = JSON.stringify(list);
    await h.ready();
    for (let i = 0; i < 30 && h.app.view().selected !== "thread:pane:7"; i++) await h.keys(DOWN);
    expect(h.app.view().selected).toBe("thread:pane:7");
    await h.keys(ENTER);
    await until("the last message on the card", () => box(h).join("\n").includes("north gauge"));
    const card = box(h).join("\n");
    expect(card).toContain("• north gauge ok");
    expect(card).toContain("see notes");
    expect(card).not.toContain("# Done");
    expect(card).not.toContain("**");
    expect(card).not.toContain("`");
  });

  test("no escape sequence in the text reaches the terminal, and SGR 1, 3 and 9 are on exactly over the styled words (R6)", async () => {
    const h = harness({ now: () => T0, columns: 120 });
    const all = rawOut(h);
    const OSC52 = "\x1b]52;c;U0VDUkVU\x07";
    const BLINK = "\x1b[5m";
    const TITLE = "\x1b]0;pwned\x1b\\";
    const C1 = "\x9b31m";
    const c = h.file(7, { question: "Plain *qu" + BLINK + "estion*?" });
    h.store.reply(
      c.id,
      {
        text:
          "**bold** *ital* ~~gone~~ plain ***both*** tail\n" +
          "**b" + OSC52 + "x** `c" + TITLE + "d` [l" + C1 + "k](https://e.org/" + BLINK + "p)\n" +
          "```\nfen" + OSC52 + "ced\n```",
      },
      h.asker(7),
    );
    await h.ready();
    expect(h.openId()).toBe(c.id);
    const out = all();
    for (const bad of [OSC52, BLINK, TITLE, C1, "\x1b]52", "\x1b]0;", "\x07", "\x1b[5m"]) expect(out.includes(bad)).toBe(false);
    expect(/[\x80-\x9f]/.test(out)).toBe(false);
    const screen = h.sink.text();
    expect(screen).toContain("bx cd lk (https://e.org/p)");
    expect(screen).toContain("fenced");

    // Walk the row as a terminal would and check each character's attributes.
    const drawn = "bold ital gone plain both tail";
    const y = h.sink.row(drawn);
    expect(y).toBeGreaterThanOrEqual(0);
    const cells = attrs(rawRow(out, y));
    const visible = cells.map(c => c.ch).join("");
    const at = visible.indexOf(drawn);
    expect(at).toBeGreaterThanOrEqual(0);
    const want: Record<string, string> = { bold: "b", ital: "i", gone: "s", both: "bi" };
    const expected = drawn.split(/( )/).flatMap(w => [...w].map(() => want[w] ?? ""));
    const got = cells.slice(at, at + drawn.length).map(c => c.f);
    expect(got).toEqual(expected);
    // Nothing after the text (padding, the card's border) carries a style.
    expect(cells.slice(at + drawn.length).map(c => c.f).join("")).toBe("");
  });

  test("dragging over a drawn line copies the text as drawn, without markers (R7)", async () => {
    const copied: string[] = [];
    const h = harness({ now: () => T0, columns: 120, copy: s => copied.push(s) });
    const c = h.file(7);
    h.store.reply(c.id, { text: "漢字 **bold** `x_y` [docs](https://e.org) ~~old~~ end" }, h.asker(7));
    await h.ready();
    expect(h.openId()).toBe(c.id);
    const drawn = "漢字 bold x_y docs (https://e.org) old end";
    const y = h.sink.row(drawn);
    expect(y).toBeGreaterThanOrEqual(0);
    const x = width(h.sink.lines[y].split(drawn)[0]) + 1;
    const last = x + width(drawn) - 1;
    await h.keys(`\x1b[<0;${x};${y + 1}M\x1b[<32;${last};${y + 1}M\x1b[<0;${last};${y + 1}m`);
    expect(copied).toEqual([drawn]);
  });

  test("an agent's reply with no markdown draws as typed: spaces, indents and blank lines kept (R8)", async () => {
    const h = harness({ now: () => T0, columns: 100 });
    const c = h.file(7);
    const plain = "  leading two\nfour    spaces inside\n    indented four\n\nC# and #tag, 3 > 2, a-b, 50% (x) [y]";
    h.store.reply(c.id, { text: plain }, h.asker(7));
    await h.ready();
    expect(h.openId()).toBe(c.id);
    const rows = box(h);
    const first = rows.findIndex(l => l.includes("leading two"));
    expect(first).toBeGreaterThan(0);
    // The text column starts where the first line's text starts, two spaces before "leading".
    const col = rows[first].indexOf("leading two") - 2;
    const lines = plain.split("\n");
    for (let k = 0; k < lines.length; k++) {
      const shown = rows[first + k].slice(col).replace(/\s*│\s*$/, "");
      expect(shown.trimEnd()).toBe(lines[k].trimEnd());
    }
  });
});
