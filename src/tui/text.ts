//! Text that wraps and is never cut: word wrapping by display width, styled
//! runs wrapped the same way, and the editor behind every input (a text with
//! a cursor that moves through wrapped lines).
import type { Key } from "./input";

/** Cells on screen. A tab is kept in the text as typed and drawn as one space, so it measures one cell. */
export function width(s: string): number {
  return Bun.stringWidth(s.includes("\t") ? s.replaceAll("\t", " ") : s);
}

// Some screen glyphs (such as ❤️) occupy a different number of cells together
// than their code points do separately. Ordinary letters and CJK need no segmentation.
const segmenter = new Intl.Segmenter();
export function graphemes(s: string) {
  if (/[\p{M}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\u1100-\u11ff\u{e0020}-\u{e007f}]/u.test(s)) {
    return segmenter.segment(s);
  }
}

// Escape sequences as a terminal reads them: CSI, OSC (to its BEL or ST, or to the end), and the short ones.
const SEQUENCE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?|\x1b[ -/]*[0-~]?/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

/** Text for the screen. Cards, titles, summaries and a model's words are written by agents, so nothing in
 * them may act on the terminal: escape sequences and control characters are taken out, and line breaks
 * and tabs are drawn as spaces. */
export function printable(s: string): string {
  if (!CONTROL.test(s)) return s;
  return s
    .replace(SEQUENCE, "")
    .replace(/[\r\n\t]/g, " ")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

/** A model's words that may be sent on to a thread: the same, with line breaks and tabs kept. A control
 * character in a message would be read by the thread's program as a key. Words you typed are never
 * passed through this: they go byte for byte. */
export function sendable(s: string): string {
  if (!CONTROL.test(s)) return s;
  return s
    .replace(SEQUENCE, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** `s` cut to `w` cells with an ellipsis. Only for one-line summaries in the list. */
export function truncate(s: string, w: number): string {
  if (w <= 0) return "";
  if (width(s) <= w) return s;
  let out = "",
    used = 0;
  // By what the screen draws as one glyph: an emoji and its presentation selector take two cells together,
  // and one and none when measured apart.
  const clusters = graphemes(s);
  for (const ch of clusters ? Array.from(clusters, c => c.segment) : s) {
    const cw = width(ch);
    if (used + cw > w - 1) break;
    out += ch;
    used += cw;
  }
  return out + "…";
}

export function pad(s: string, w: number): string {
  const t = truncate(s, w);
  return t + " ".repeat(Math.max(0, w - width(t)));
}

/** One wrapped row: `text.slice(start, end)`. A space or new line at `end` is
 * where it broke and belongs to no row. */
export interface Row {
  start: number;
  end: number;
}

/** Wraps `text` into rows of at most `w` cells (the rows after the first at
 * most `wNext`), breaking at spaces and, inside a word longer than a row,
 * anywhere. A new line always breaks. Every character is in a row, or is the
 * space or new line a row broke at. Hard wrapping keeps spaces on their rows. */
export function layout(text: string, w: number, wNext = w, hard = false): Row[] {
  const rows: Row[] = [];
  const joined = new Map<number, string>();
  for (const { segment, index } of graphemes(text) ?? []) {
    if (segment.length > 1) joined.set(index, segment);
  }
  const room = () => Math.max(1, rows.length === 0 ? w : wNext);
  let ps = 0;
  for (;;) {
    let pe = text.indexOf("\n", ps);
    if (pe < 0) pe = text.length;
    let rowStart = ps,
      used = 0,
      lastSpace = -1,
      i = ps;
    while (i < pe) {
      const ch = joined.get(i) ?? String.fromCodePoint(text.codePointAt(i)!);
      const cw = width(ch);
      if (used + cw > room() && i > rowStart) {
        if (!hard && ch === " ") {
          rows.push({ start: rowStart, end: i });
          rowStart = i + 1;
          i = rowStart;
        } else if (!hard && lastSpace > rowStart && wordWidth(text, lastSpace + 1, pe) <= Math.max(1, wNext)) {
          rows.push({ start: rowStart, end: lastSpace });
          rowStart = lastSpace + 1;
          i = rowStart;
        } else {
          rows.push({ start: rowStart, end: i });
          rowStart = i;
        }
        used = 0;
        lastSpace = -1;
        continue;
      }
      if (ch === " ") lastSpace = i;
      used += cw;
      i += ch.length;
    }
    rows.push({ start: rowStart, end: pe });
    if (pe >= text.length) break;
    ps = pe + 1;
  }
  return rows;
}

/** The width of the word starting at `from` (up to the next space or `end`). */
function wordWidth(text: string, from: number, end: number): number {
  let e = text.indexOf(" ", from);
  if (e < 0 || e > end) e = end;
  return width(text.slice(from, e));
}

/** `text` wrapped to `w` cells (`wNext` after the first row), as strings. */
export function wrap(text: string, w: number, wNext = w): string[] {
  return layout(text, w, wNext).map(r => text.slice(r.start, r.end));
}

// ---- styled runs ----

export type Rgb = readonly [number, number, number];
export interface Style {
  fg?: Rgb;
  bg?: Rgb;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
}
export type Seg = [string, Style?];

/** Styled runs wrapped as one text: the first row `w` cells wide, the rest
 * `w - hang` wide and started with `hang` spaces. */
export function wrapSegs(segs: Seg[], w: number, hang = 0, hard = false): Seg[][] {
  const text = segs.map(s => s[0].replace(/[\r\t]/g, " ")).join("");
  const rows = layout(text, w, Math.max(1, w - hang), hard);
  let segment = 0, start = 0;
  return rows.map((r, ri) => {
    const out: Seg[] = ri > 0 && hang ? [[" ".repeat(hang)]] : [];
    // Rows are in order. Resume at the last run, including one split by the wrap.
    while (segment < segs.length && start < r.end) {
      const [t, style] = segs[segment];
      const end = start + t.length;
      const a = Math.max(r.start, start), b = Math.min(r.end, end);
      if (b > a) out.push([text.slice(a, b), style]);
      if (end > r.end) break;
      segment++;
      start = end;
    }
    return out;
  });
}

// ---- the editor ----

/** Where the cursor is drawn: its row in the layout and its column in cells. */
export function cursorPlace(text: string, rows: Row[], cursor: number): { row: number; x: number } {
  let r = 0;
  for (let i = 0; i < rows.length; i++) if (rows[i].start <= cursor) r = i;
  const row = rows[r];
  return { row: r, x: width(text.slice(row.start, Math.min(cursor, row.end))) };
}

/** The offset in row `r` nearest to column `x`, not past it. */
function offsetAt(text: string, row: Row, x: number): number {
  let used = 0,
    i = row.start;
  while (i < row.end) {
    const cp = text.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    const cw = width(text.slice(i, i + len));
    if (used + cw > x) break;
    used += cw;
    i += len;
  }
  return i;
}

/** A text with a cursor. Keys that edit return true; keys it does not take
 * (Enter and the like) return false. Up and down move through the wrapped
 * rows of the width it was last drawn at. */
export class Editor {
  text = "";
  cursor = 0;
  /** The width the input was last laid out at, for up and down. */
  width = 60;

  constructor(text = "") {
    this.set(text);
  }

  set(text: string) {
    this.text = text;
    this.cursor = text.length;
  }
  clear() {
    this.set("");
  }
  get empty() {
    return this.text === "";
  }

  insert(s: string) {
    this.text = this.text.slice(0, this.cursor) + s + this.text.slice(this.cursor);
    this.cursor += s.length;
  }

  /** The rows of the text at `w` cells, and where the cursor is. */
  layout(w = this.width): { rows: string[]; cursor: { row: number; x: number } } {
    const rows = layout(this.text, w);
    return { rows: rows.map(r => this.text.slice(r.start, r.end)), cursor: cursorPlace(this.text, rows, this.cursor) };
  }

  /** Whether the cursor is on the first (or last) wrapped row. */
  atEdge(dir: -1 | 1): boolean {
    const rows = layout(this.text, this.width);
    const { row } = cursorPlace(this.text, rows, this.cursor);
    return dir < 0 ? row === 0 : row === rows.length - 1;
  }

  /** Moves up or down one wrapped row; false at the edge. */
  vertical(dir: -1 | 1): boolean {
    const rows = layout(this.text, this.width);
    const { row, x } = cursorPlace(this.text, rows, this.cursor);
    const to = row + dir;
    if (to < 0 || to >= rows.length) return false;
    this.cursor = offsetAt(this.text, rows[to], x);
    return true;
  }

  private step(dir: -1 | 1) {
    if (dir < 0) {
      if (this.cursor === 0) return;
      const lo = this.text.charCodeAt(this.cursor - 1);
      this.cursor -= lo >= 0xdc00 && lo <= 0xdfff && this.cursor > 1 ? 2 : 1;
    } else {
      if (this.cursor >= this.text.length) return;
      const hi = this.text.charCodeAt(this.cursor);
      this.cursor += hi >= 0xd800 && hi <= 0xdbff ? 2 : 1;
    }
  }

  key(k: Key): boolean {
    if ("text" in k) {
      this.insert(k.text);
      return true;
    }
    switch (k.name) {
      case "newline":
        this.insert("\n");
        return true;
      case "left":
        this.step(-1);
        return true;
      case "right":
        this.step(1);
        return true;
      case "up":
        return this.vertical(-1);
      case "down":
        return this.vertical(1);
      case "home": {
        const rows = layout(this.text, this.width);
        this.cursor = rows[cursorPlace(this.text, rows, this.cursor).row].start;
        return true;
      }
      case "end": {
        const rows = layout(this.text, this.width);
        this.cursor = rows[cursorPlace(this.text, rows, this.cursor).row].end;
        return true;
      }
      case "backspace": {
        const at = this.cursor;
        this.step(-1);
        this.text = this.text.slice(0, this.cursor) + this.text.slice(at);
        return true;
      }
      case "delete": {
        const at = this.cursor;
        this.step(1);
        this.text = this.text.slice(0, at) + this.text.slice(this.cursor);
        this.cursor = at;
        return true;
      }
      case "ctrl-u": {
        // To the start of the line the cursor is on.
        const ls = this.text.lastIndexOf("\n", this.cursor - 1) + 1;
        this.text = this.text.slice(0, ls) + this.text.slice(this.cursor);
        this.cursor = ls;
        return true;
      }
      case "ctrl-w": {
        const before = this.text.slice(0, this.cursor).replace(/\S+\s*$/, "");
        this.text = before + this.text.slice(this.cursor);
        this.cursor = before.length;
        return true;
      }
    }
    return false;
  }
}
