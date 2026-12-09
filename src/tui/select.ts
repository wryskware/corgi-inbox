//! A mouse selection over the drawn screen, in screen cells: which cells it
//! covers, the text drawn there, the word under a point, and the highlight
//! painted over drawn lines. Pure functions over the frame's lines; the app
//! holds the selection itself.
import type { Rgb } from "./text";
import { graphemes, width } from "./text";

export interface Point {
  x: number;
  y: number;
}

/** From where the button went down (`a`) to where the pointer is (`b`); either may come first. */
export interface Selection {
  a: Point;
  b: Point;
}

/** The open card on screen: its rows, border included (`y0`..`y1`), and its text area (inner rows and columns, `x1` exclusive). */
export interface CardArea {
  y0: number;
  y1: number;
  inner: { y0: number; y1: number; x0: number; x1: number } | null;
}

const SGR = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|([^\x1b]+)/gu;

/** Each control sequence or visible glyph in a drawn row, in screen order. */
function* screenGlyphs(line: string) {
  for (const [raw, visible] of line.matchAll(SGR)) {
    if (!visible) yield raw;
    else {
      const clusters = graphemes(visible);
      if (clusters) for (const { segment } of clusters) yield segment;
      else yield* visible;
    }
  }
}

/** A drawn line as its cells: one string per cell, a wide character followed by "" for its second cell; colours dropped. */
export function cellText(line: string): string[] {
  const out: string[] = [];
  for (const ch of screenGlyphs(line)) {
    if (ch.startsWith("\x1b")) continue;
    const w = width(ch);
    if (w === 0) {
      // A combining mark belongs to the cell before it.
      if (out.length) out[out.length - 1] += ch;
      continue;
    }
    out.push(ch);
    if (w === 2) out.push("");
  }
  return out;
}

/** The two ends in reading order. */
export function ordered(s: Selection): [Point, Point] {
  const { a, b } = s;
  return a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a];
}

/**
 * The cells the selection covers, row by row, as `[x0, x1)`: from the first point to the end of
 * its row, the whole rows between, the last row up to and including the second point. When both
 * ends are inside the open card's box, only its text area is covered (no border, no margin).
 */
export function spans(s: Selection, w: number, card: CardArea | null = null): Map<number, [number, number]> {
  const [p, q] = ordered(s);
  const out = new Map<number, [number, number]>();
  const inCard = !!card && p.y >= card.y0 && p.y <= card.y1 && q.y >= card.y0 && q.y <= card.y1;
  const clip = inCard ? card!.inner : null;
  if (inCard && !clip) return out;
  for (let y = p.y; y <= q.y; y++) {
    let x0 = y === p.y ? p.x : 0;
    let x1 = y === q.y ? q.x + 1 : w;
    if (clip) {
      if (y < clip.y0 || y > clip.y1) continue;
      x0 = Math.max(x0, clip.x0);
      x1 = Math.min(x1, clip.x1);
    }
    x0 = Math.max(0, x0);
    x1 = Math.min(w, x1);
    if (x0 < x1) out.set(y, [x0, x1]);
  }
  return out;
}

/** The text drawn in the covered cells: no colours, each row's trailing spaces dropped, rows joined with new lines. "" when only spaces are covered. */
export function selectedText(lines: readonly string[], covered: Map<number, [number, number]>): string {
  const rows: string[] = [];
  for (const y of [...covered.keys()].sort((a, b) => a - b)) {
    const [x0, x1] = covered.get(y)!;
    const cells = cellText(lines[y] ?? "");
    let s = "";
    // A span that starts on the second half of a wide character takes the character.
    if (cells[x0] === "" && x0 > 0) s += cells[x0 - 1];
    for (let x = x0; x < x1 && x < cells.length; x++) s += cells[x];
    rows.push(s.replace(/\s+$/u, ""));
  }
  const text = rows.join("\n");
  return text.trim() ? text : "";
}

/** Not part of a word: spaces, and box-drawing and block characters (borders, rules, the selection bar). */
const notWord = (ch: string | undefined) => ch === undefined || !ch.trim() || /^[─-▟]/u.test(ch);

/** The word under a point, as a one-row selection, or null on a space or a border. A word is a run of characters that are not spaces or box-drawing characters. */
export function wordAt(lines: readonly string[], p: Point): Selection | null {
  const cells = cellText(lines[p.y] ?? "");
  let x = p.x;
  if (cells[x] === "" && x > 0) x--;
  if (notWord(cells[x])) return null;
  // A wide character's second cell ("") goes with the character before it.
  const inWord = (i: number) => (cells[i] === "" ? i > 0 && !notWord(cells[i - 1]) : !notWord(cells[i]));
  let x0 = x,
    x1 = x;
  while (x0 > 0 && inWord(x0 - 1)) x0--;
  while (x1 + 1 < cells.length && inWord(x1 + 1)) x1++;
  return { a: { x: x0, y: p.y }, b: { x: x1, y: p.y } };
}

/**
 * A drawn line with the cells `[x0, x1)` on `bg`: only the background changes, over whatever is
 * there, so the layout and the text stay as drawn.
 */
export function highlight(line: string, x0: number, x1: number, bg: Rgb): string {
  const sel = `\x1b[48;2;${bg[0]};${bg[1]};${bg[2]}m`;
  let out = "",
    x = 0,
    on = false,
    last = "\x1b[49m";
  for (const ch of screenGlyphs(line)) {
    if (ch.startsWith("\x1b")) {
      out += ch;
      const p = /^\x1b\[([0-9;]*)m$/.exec(ch);
      if (!p) continue;
      const params = p[1];
      // A background or a reset after the highlight began ends it; the next cell takes it up again.
      if (params === "" || params === "0" || /^48;|^49$/.test(params)) {
        last = params === "" || params === "0" ? "\x1b[49m" : ch;
        on = false;
      }
      continue;
    }
    const w = width(ch);
    const want = w > 0 && x < x1 && x + w > x0;
    if (w > 0 && want !== on) {
      out += want ? sel : last;
      on = want;
    }
    out += ch;
    x += w;
  }
  return on ? out + last : out;
}

/** The drawn lines with the selection painted on them. */
export function paint(lines: readonly string[], covered: Map<number, [number, number]>, bg: Rgb): string[] {
  return lines.map((l, y) => {
    const s = covered.get(y);
    return s ? highlight(l, s[0], s[1], bg) : l;
  });
}
