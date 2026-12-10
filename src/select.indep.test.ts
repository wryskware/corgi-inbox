// Independent tests of the mouse selection in the tab: SGR mouse reports in
// (press, left-button drag, release, wheel), a drag that highlights and copies
// on release the way a terminal does (first row from the start point to its
// end, whole rows between, the last row through the end point; trailing spaces
// gone; no colours; a wide character once), the open card's border and margin
// left out when both ends are inside it, a click that acts on release, a
// double click that copies a word on plain text and never clobbers the
// clipboard on a row or a control, and the highlight that goes on the next
// key, click or wheel turn. Expectations come from the requirements and from
// hand-worked cases; the tab is driven through `App` with raw bytes
// (test/indep_harness.ts) and its copier is a recording function. The
// highlight is read from the raw output with a small SGR interpreter of this
// file's own, cell by cell.
import { afterEach, describe, expect, test } from "bun:test";
import { CARD, Screen } from "./screen";
import { InputParser, type Event } from "./tui/input";
import { palette } from "./tui/render";
import { cleanAll, ESC, harness, type Harness } from "../test/indep_harness";

afterEach(cleanAll);

// Cells are 0-based here and 1-based on the wire.
const press = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const move = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const release = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;
const wheelDown = (x: number, y: number) => `\x1b[<65;${x + 1};${y + 1}M`;
const DOWN = "\x1b[B";

/** Press at `a`, move to `b` holding the button, release at `b`: each its own read, as a terminal sends them. */
async function dragTo(h: Harness, a: [number, number], b: [number, number]) {
  await h.keys(press(...a));
  await h.keys(move(...b));
  await h.keys(release(...b));
}
/** A click as its own read (press and release on one cell). */
const clickAt = (h: Harness, x: number, y: number) => h.keys(press(x, y) + release(x, y));

/** The first number after "copied" on the screen, or null when nothing on the screen says "copied". */
function copiedCount(h: Harness): number | null {
  const l = h.sink.lines.find(l => (l ?? "").includes("copied"));
  if (l === undefined) return null;
  const m = /copied\D*(\d+)/.exec(l);
  return m ? Number(m[1]) : NaN;
}

// ---- the raw screen and its highlight ----

const SEL = palette.select.join(",");

/** Keeps every row as last written, colours and all. Install before `ready()`. */
function rawRows(h: Harness): string[] {
  const rows: string[] = [];
  const out = h.app.d.stdout as unknown as { write: (s: string) => boolean };
  const inner = out.write;
  out.write = (s: string) => {
    const parts = s.split(/\x1b\[(\d+);1H/);
    for (let i = 1; i < parts.length; i += 2) {
      // A bare cursor move to column 1 is not a row.
      if (parts[i + 1].replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "") === "" && !parts[i + 1].includes("m")) continue;
      rows[Number(parts[i]) - 1] = parts[i + 1];
    }
    return inner(s);
  };
  return rows;
}

/** The cells of a raw row drawn on the selection's background, read with a tiny SGR interpreter. */
function selectedCells(raw: string | undefined): number[] {
  const out: number[] = [];
  let bg: string | null = null,
    x = 0;
  const tok = /\x1b\[([0-9;?]*)([A-Za-z])|\x1b\][^\x07]*\x07|([^\x1b])/gu;
  for (let m; (m = tok.exec(raw ?? "")); ) {
    if (m[3] !== undefined) {
      const w = Bun.stringWidth(m[3]);
      for (let i = 0; i < w; i++) if (bg === SEL) out.push(x + i);
      x += w;
      continue;
    }
    if (m[2] !== "m") continue;
    const p = m[1] === "" ? [0] : m[1].split(";").map(Number);
    for (let i = 0; i < p.length; i++) {
      if (p[i] === 0 || p[i] === 49) bg = null;
      else if (p[i] === 48 && p[i + 1] === 2) (bg = p.slice(i + 2, i + 5).join(",")), (i += 4);
      else if (p[i] === 48 && p[i + 1] === 5) (bg = `idx${p[i + 2]}`), (i += 2);
      else if (p[i] === 38 && p[i + 1] === 2) i += 4;
      else if (p[i] === 38 && p[i + 1] === 5) i += 2;
    }
  }
  return out;
}
/** Rows that hold any highlighted cell. */
const highlightedRows = (rows: string[]) => rows.flatMap((r, y) => (selectedCells(r).length ? [y] : []));

// ---- S1: the reports ----

describe("SGR mouse reports", () => {
  const strip = (es: Event[]) => es.map(e => ("mouse" in e ? { mouse: e.mouse, x: e.x, y: e.y } : e));

  test("a left press, a left-button move and a left release come out 0-based; the wheel is unchanged", () => {
    const p = new InputParser();
    const got = p.feed("\x1b[<0;1;1M\x1b[<32;120;45M\x1b[<0;120;45m\x1b[<64;3;4M\x1b[<65;3;4M");
    expect(strip(got)).toEqual([
      { mouse: "press", x: 0, y: 0 },
      { mouse: "drag", x: 119, y: 44 },
      { mouse: "release", x: 119, y: 44 },
      { mouse: "wheel-up", x: 2, y: 3 },
      { mouse: "wheel-down", x: 2, y: 3 },
    ]);
  });

  test("reports split across two reads at any point after their ESC still parse, with typed text around them", () => {
    const s = "a\x1b[<0;12;34M\x1b[<32;13;34M\x1b[<0;13;34mb";
    const whole = strip(new InputParser().feed(s));
    expect(whole).toEqual([{ text: "a" }, { mouse: "press", x: 11, y: 33 }, { mouse: "drag", x: 12, y: 33 }, { mouse: "release", x: 12, y: 33 }, { text: "b" }]);
    for (let i = 1; i < s.length; i++) {
      if (s[i - 1] === "\x1b") continue; // a lone ESC at a read's end is the Escape key
      const p = new InputParser();
      const got = strip([...p.feed(s.slice(0, i)), ...p.feed(s.slice(i))]);
      // Text may arrive as two pieces either side of the split; join neighbouring text to compare.
      const joined = got.reduce<any[]>((acc, e) => {
        const last = acc[acc.length - 1];
        if ("text" in e && last && "text" in last) last.text += e.text;
        else acc.push({ ...e });
        return acc;
      }, []);
      expect({ split: i, events: joined }).toEqual({ split: i, events: whole });
    }
  });

  test.each([
    ["a report missing its row", "\x1b[<0;5M"],
    ["a report with no button number", "\x1b[<;5;7M"],
    ["a right-button press", "\x1b[<2;5;7M"],
    ["a right-button release", "\x1b[<2;5;7m"],
    ["a move with no button held", "\x1b[<35;5;7M"],
    ["a middle-button drag", "\x1b[<33;5;7M"],
    ["a sideways wheel turn", "\x1b[<66;5;7M"],
  ])("%s gives no event and no text, and the next key still parses", (_n, report) => {
    const p = new InputParser();
    const got = [...p.feed(report + "x"), ...p.feed("y")];
    expect(got).toEqual([{ text: "x" }, { text: "y" }]);
  });
});

// ---- the tab ----

const LONG = "Should the lake drain slowly over the whole winter season, or quickly?";

/** One card open on a 60-column screen, its question wrapping over two rows. */
async function openCard(o: { copy?: (t: string) => void; question?: string } = {}) {
  const h = harness({ columns: 60, rows: 30, ...(o.copy ? { copy: o.copy } : {}) });
  const raw = rawRows(h);
  const c = h.file(7, { question: o.question ?? LONG });
  const marsh = h.file(8, { question: "Marsh or meadow?" });
  await h.ready();
  expect(h.openId()).toBe(c.id);
  return { h, c, marsh, raw };
}

describe("a drag copies on release, as a terminal gives it", () => {
  test("across the list: from the start cell to the row's end, whole rows between, the last row through the end cell; backwards the same; nothing before the release", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t) });
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    const top = h.sink.row("Lake drawdown");
    const bottom = h.sink.row("Weekly check-in");
    expect(bottom - top).toBe(3); // the group, its card's row, a blank row, the next group
    const L = h.sink.lines;
    // " Lake drawdown": the start cell (6) is the "d" of "drawdown".
    expect(L[top].slice(6, 14)).toBe("drawdown");
    // " Weekly check-in": the end cell (9) is the "h" of "check-in".
    expect(L[bottom].slice(8, 10)).toBe("ch");
    const want = [L[top].slice(6).trimEnd(), L[top + 1].trimEnd(), "", " Weekly ch"].join("\n");
    expect(want.startsWith("drawdown")).toBe(true);

    await h.keys(press(6, top));
    await h.keys(move(20, top + 1));
    await h.keys(move(9, bottom));
    expect(copied).toEqual([]); // nothing before the release
    expect(copiedCount(h)).toBeNull();
    await h.keys(release(9, bottom));
    expect(copied).toEqual([want]);
    expect(copied[0]).not.toContain("\x1b");
    expect(copiedCount(h)).toBe([...want].length);

    // Backwards, from the end cell to the start cell.
    await dragTo(h, [9, bottom], [6, top]);
    expect(copied).toEqual([want, want]);
    // Neither drag clicked anything.
    expect(h.openId()).toBeNull();
    expect(h.corgi.writes()).toEqual([]);
  });

  test("both end cells are included, either way round: a word from its first letter to its last comes out whole", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t) });
    const y = h.sink.row("Should the lake");
    const x = h.sink.lines[y].indexOf("drain");
    await dragTo(h, [x, y], [x + 4, y]);
    expect(copied).toEqual(["drain"]);
    expect(copiedCount(h)).toBe(5);
    await dragTo(h, [x + 4, y], [x, y]);
    expect(copied).toEqual(["drain", "drain"]);
  });

  test("a wide character is copied once and counted as one character", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t), question: "湖の水位 is low; act now?" });
    const y = h.sink.row("湖の水位");
    // The row up to the first wide character is narrow, so its string index is its cell.
    const x = h.sink.lines[y].indexOf("湖");
    // From the first cell of 湖 to the second cell of 位 (four characters, eight cells).
    await dragTo(h, [x, y], [x + 7, y]);
    expect(copied).toEqual(["湖の水位"]);
    expect(copiedCount(h)).toBe(4);
  });
});

describe("inside the open card", () => {
  test("from the left border to the right border over the wrapped question: its two rows of text, no border, no margin", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t) });
    const y = h.sink.row("Should the lake");
    expect(h.sink.lines[y + 1]).toContain("quickly?"); // it wraps onto a second row
    await dragTo(h, [1, y], [58, y + 1]); // column 1 is "│", 58 is the right "│"
    expect(copied).toHaveLength(1);
    const rows = copied[0].split("\n");
    expect(rows).toHaveLength(2);
    expect(rows.join(" ")).toBe(LONG);
    expect(copiedCount(h)).toBe([...copied[0]].length);
  });

  test("from the top border row to the bottom border row: no border character and no margin in any copied row", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t) });
    const y0 = h.sink.lines.findIndex(l => l?.includes("┌"));
    const y1 = h.sink.lines.findIndex(l => l?.includes("└"));
    expect(y1).toBeGreaterThan(y0 + 5);
    await dragTo(h, [0, y0], [59, y1]);
    expect(copied).toHaveLength(1);
    expect(copied[0]).not.toMatch(/[┌┐└┘│─]/);
    const rows = copied[0].split("\n");
    // The question's first row starts at the copy's left edge: the "│ " margin is gone.
    expect(rows.some(r => r.startsWith("Should the lake drain"))).toBe(true);
    expect(rows.some(r => r.startsWith("season, or quickly?"))).toBe(true);
    expect(rows.every(r => r === r.trimEnd())).toBe(true);
  });

  test("a drag over a blank row inside the box, border to border, copies nothing and says nothing", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t) });
    const y = h.sink.row("Should the lake") - 1;
    expect(h.sink.lines[y].replace(/[│ ]/g, "")).toBe(""); // only the border and spaces
    await dragTo(h, [0, y], [59, y]);
    expect(copied).toEqual([]);
    expect(copiedCount(h)).toBeNull();
  });
});

describe("clicks act on release; a drag never clicks", () => {
  test("a press on a card's row does not open it, the release does; a drag along a row or onto another row opens nothing", async () => {
    const copied: string[] = [];
    const { h, marsh } = await openCard({ copy: t => copied.push(t) });
    await h.keys(ESC);
    const y = h.sink.row("Marsh or meadow?");
    const x = h.sink.lines[y].indexOf("Marsh");
    await h.keys(press(x, y));
    expect(h.openId()).toBeNull();
    await h.keys(release(x, y));
    expect(h.openId()).toBe(marsh.id);
    expect(copied).toEqual([]);

    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    const y2 = h.sink.row("Marsh or meadow?");
    // Along the row, released over it.
    await dragTo(h, [x + 2, y2], [x + 8, y2]);
    expect(h.openId()).toBeNull();
    // From another row onto it.
    await dragTo(h, [x, y2 - 3], [x + 3, y2]);
    expect(h.openId()).toBeNull();
    expect(copied).toEqual(["rsh or", expect.any(String)]); // cells x+2..x+8 of "Marsh or meadow?"
    expect(h.corgi.writes()).toEqual([]);
  });
});

describe("the highlight", () => {
  test("is drawn while the button is held and after the release, over the selected cells only, and changes no text", async () => {
    const { h, raw } = await openCard({ copy: () => {} });
    await h.keys(ESC);
    const top = h.sink.row("Lake drawdown");
    const bottom = top + 3;
    const before = h.sink.text();
    expect(highlightedRows(raw)).toEqual([]);

    await h.keys(press(6, top));
    await h.keys(move(9, bottom));
    expect(h.sink.text()).toBe(before); // the same text, only colours differ
    expect(highlightedRows(raw)).toEqual([top, top + 1, top + 2, bottom]);
    expect(Math.min(...selectedCells(raw[top]))).toBe(6);
    expect(Math.max(...selectedCells(raw[bottom]))).toBe(9);
    expect(selectedCells(raw[bottom])).toContain(0);

    await h.keys(release(9, bottom));
    expect(highlightedRows(raw)).toEqual([top, top + 1, top + 2, bottom]);
    // Only the status line may have changed its text (it says what was copied).
    const after = h.sink.text().split("\n");
    const diffRows = before.split("\n").flatMap((l, i) => (l === after[i] ? [] : [after[i]]));
    expect(diffRows.every(l => l.includes("copied"))).toBe(true);

    // The next key takes it off.
    await h.keys(DOWN);
    expect(highlightedRows(raw)).toEqual([]);
  });

  test("goes on the next click", async () => {
    const { h, raw } = await openCard({ copy: () => {} });
    await h.keys(ESC);
    const top = h.sink.row("Lake drawdown");
    await dragTo(h, [6, top], [9, top + 3]);
    expect(highlightedRows(raw).length).toBeGreaterThan(0);
    const blank = top + 8;
    expect(h.sink.lines[blank].trim()).toBe(""); // an empty part of the list
    await clickAt(h, 10, blank);
    expect(highlightedRows(raw)).toEqual([]);
  });

  test("the wheel takes it off and still scrolls", async () => {
    const threads = [7, 8, 9, 10, 11].map(p => ({ pane: p, title: `Thread ${p}` }));
    // 19 rows: the list's hints take four lines at this width (Ctrl+G is named while a card waits).
    const h = harness({ copy: () => {}, columns: 60, rows: 19, threads });
    const raw = rawRows(h);
    for (const t of threads) h.file(t.pane, { question: `Question about ${t.pane}?` });
    await h.ready();
    await h.keys(ESC);
    const y9 = h.sink.row("Question about 9?");
    expect(h.sink.row("Question about 11?")).toBe(-1); // the list runs past the screen
    const top = h.sink.row("Thread 7");
    await dragTo(h, [3, top], [12, top + 1]);
    expect(highlightedRows(raw)).toEqual([top, top + 1]);
    await h.keys(wheelDown(20, top + 2));
    expect(highlightedRows(raw)).toEqual([]);
    const after = h.sink.row("Question about 9?");
    expect(after).toBeGreaterThanOrEqual(0);
    expect(after).toBeLessThan(y9); // scrolled down
  });

  test("with no copier a drag still highlights, copies nothing, says nothing and throws nothing", async () => {
    const { h, raw } = await openCard();
    const y = h.sink.row("Should the lake");
    await h.keys(press(3, y));
    await h.keys(move(20, y));
    expect(highlightedRows(raw)).toEqual([y]);
    await h.keys(release(20, y));
    expect(highlightedRows(raw)).toEqual([y]);
    expect(copiedCount(h)).toBeNull();
  });
});

describe("double clicks", () => {
  test("on plain text in the open card: the word under the pointer, punctuation and all, is copied and nothing is clicked", async () => {
    const copied: string[] = [];
    const { h, c } = await openCard({ copy: t => copied.push(t) });
    const y = h.sink.row("season, or quickly?");
    const x = h.sink.lines[y].indexOf("season,") + 3; // the "s" in the middle of "season,"
    await clickAt(h, x, y);
    expect(copied).toEqual([]); // one click copies nothing
    await clickAt(h, x, y);
    // A word is a run of characters that are not spaces or box-drawing characters: the comma belongs to it, the margin does not.
    expect(copied).toEqual(["season,"]);
    expect(copiedCount(h)).toBe(7);
    expect(h.openId()).toBe(c.id);
    expect(h.app.screen.ui(CARD + c.id).pick).toBeNull();
    expect(h.corgi.writes()).toEqual([]);
  });

  test("on the same control twice: the sort in the header advances twice, and nothing is copied", async () => {
    const copied: string[] = [];
    const { h } = await openCard({ copy: t => copied.push(t) });
    await h.keys(ESC);
    const ref = new Screen();
    const start = ref.sort;
    expect(h.app.screen.sort).toBe(start);
    ref.cycleSort();
    const once = ref.sort;
    ref.cycleSort();
    const twice = ref.sort;
    expect(new Set([start, once, twice]).size).toBe(3); // each step is visible
    const x = h.sink.lines[0].indexOf("sort:") + 1;
    await clickAt(h, x, 0);
    expect(h.app.screen.sort).toBe(once);
    await clickAt(h, x, 0);
    expect(h.app.screen.sort).toBe(twice);
    expect(copied).toEqual([]);
  });

  test("on a card's row: the card opens once and the second click does nothing at all, even where the open card now draws an option", async () => {
    const copied: string[] = [];
    const threads = [7, 8, 9, 10, 11].map(p => ({ pane: p, title: `Thread ${p}` }));
    // 24 rows: the hints under an open card take one more line at this width (Ctrl+G is named while another card waits).
    const h = harness({ copy: t => copied.push(t), columns: 60, rows: 24, threads });
    const cards = threads.map(t => h.file(t.pane, { question: `Question about ${t.pane}?` }));
    await h.ready();
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    const y = h.sink.row("Question about 8?");
    const x = 30;
    await clickAt(h, x, y);
    expect(h.openId()).toBe(cards[1].id);
    // This screen was chosen so that the opened card draws an option under the pointer; a second click
    // taken as a click would pick it, and one taken as a word would copy it.
    expect(h.sink.lines[y]).toMatch(/the (first|second) way/);
    await clickAt(h, x, y);
    expect(h.openId()).toBe(cards[1].id);
    expect(h.app.screen.ui(CARD + cards[1].id).pick).toBeNull();
    expect(copied).toEqual([]);
    expect(copiedCount(h)).toBeNull();
    expect(h.corgi.writes()).toEqual([]);
  });
});
