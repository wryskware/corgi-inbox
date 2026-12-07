//! The screen as text lines, a pure function of the view. Dark ground,
//! indigo / violet / cyan / magenta accents, one warm accent for the tags
//! that wait on an answer (question, approval).
import { GO_KEY, type RouterBox } from "../router_box";
import type { Choice } from "../router";
import type { Tag, Thread } from "../threads";

export const palette = {
  bg: [14, 12, 28],
  fg: [214, 210, 238],
  dim: [112, 106, 146],
  faint: [74, 70, 104],
  indigo: [108, 99, 255],
  violet: [167, 123, 255],
  cyan: [63, 216, 232],
  magenta: [255, 79, 216],
  warm: [255, 180, 84],
  selBg: [32, 27, 62],
} as const;
type Rgb = readonly [number, number, number];

export interface Style {
  fg?: Rgb;
  bg?: Rgb;
  bold?: boolean;
}
type Seg = [string, Style?];

const fgc = (c: Rgb) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
const bgc = (c: Rgb) => `\x1b[48;2;${c[0]};${c[1]};${c[2]}m`;

export function width(s: string): number {
  return Bun.stringWidth(s);
}
export function truncate(s: string, w: number): string {
  if (w <= 0) return "";
  if (width(s) <= w) return s;
  let out = "",
    used = 0;
  for (const ch of s) {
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

/** One screen line: segments clipped to `w`, padded with the line's background. */
function line(segs: Seg[], w: number, bg: Rgb = palette.bg): string {
  let out = bgc(bg),
    used = 0;
  for (const [text0, st = {}] of segs) {
    if (used >= w) break;
    const text = truncate(text0.replace(/[\r\n\t]/g, " "), w - used);
    out += bgc(st.bg ?? bg) + fgc(st.fg ?? palette.fg) + (st.bold ? "\x1b[1m" : "\x1b[22m") + text;
    used += width(text);
  }
  return out + bgc(bg) + "\x1b[22m" + " ".repeat(Math.max(0, w - used)) + "\x1b[0m";
}

export interface NeedRow {
  thread: Thread;
  tag: Tag;
  waited: string;
  summary: string;
}
export interface OtherRow {
  thread: Thread;
  about: string;
}
export interface View {
  box: RouterBox;
  needs: NeedRow[];
  others: OtherRow[];
  selected: string | null;
  scroll: number;
  status: string;
  connected: boolean;
}
export interface Frame {
  lines: string[];
  /** Screen row → thread key, for clicks. */
  rows: Map<number, string>;
  /** Where the terminal cursor goes, or null to hide it. */
  cursor: { x: number; y: number } | null;
  /** The scroll that keeps the selection visible. */
  scroll: number;
}

const tagColor: Record<Tag, Rgb> = {
  approval: palette.warm,
  question: palette.warm,
  blocked: palette.magenta,
  done: palette.cyan,
};

function place(t: Thread) {
  return `${t.workspace.name} · ${t.title || (t.pane !== null ? `pane ${t.pane}` : t.key)}`;
}

function choiceLabel(c: Choice) {
  return c.kind === "thread" ? place(c.thread) : `New thread in ${c.workspace.name}`;
}

export function render(v: View, w: number, h: number): Frame {
  const lines: string[] = [];
  const rows = new Map<number, string>();
  const box = v.box,
    m = box.mode;
  // Router line.
  const prompt = " ❯ ";
  const avail = Math.max(1, w - width(prompt) - 1);
  const before = box.text.slice(0, box.cursor).replace(/\n/g, "⏎");
  const after = box.text.slice(box.cursor).replace(/\n/g, "⏎");
  // Keep the cursor in view on a long line.
  let shown = before + after,
    cursorX = width(before);
  if (cursorX > avail - 1) {
    let cut = before;
    while (width(cut) > avail - 2) cut = cut.slice(1);
    shown = "…" + cut + after;
    cursorX = width(cut) + 1;
  }
  const placeholder = box.text ? null : "type a message; Enter proposes where it goes";
  lines.push(
    line(
      [
        [prompt, { fg: palette.magenta, bold: true }],
        placeholder ? [placeholder, { fg: palette.faint }] : [shown, { fg: palette.fg }],
      ],
      w,
    ),
  );
  const cursor = m.kind === "edit" ? { x: width(prompt) + cursorX, y: 0 } : null;

  // The router's own block.
  const hint = (s: string) => line([["   " + s, { fg: palette.dim }]], w);
  if (m.kind === "edit") {
    lines.push(
      hint(box.note ? box.note : "Enter route · ↑↓ pick a thread · Enter or click: go to it · Ctrl+C quit"),
    );
  } else if (m.kind === "routing") {
    lines.push(hint("finding the thread… (Esc cancels)"));
  } else if (m.kind === "choose") {
    lines.push(line([["   Send to:", { fg: palette.violet, bold: true }]], w));
    m.choices.forEach((c, i) => {
      const sel = i === m.index;
      const bg = sel ? palette.selBg : palette.bg;
      lines.push(
        line(
          [
            [sel ? "   ▸ " : "     ", { fg: palette.magenta, bg }],
            [pad(choiceLabel(c), Math.min(48, Math.floor(w * 0.45))), { fg: c.kind === "new" ? palette.cyan : palette.fg, bold: sel, bg }],
            ["  " + (c.reason || "") + (c.kind === "new" && c.better ? "  (fits better)" : ""), { fg: palette.dim, bg }],
          ],
          w,
          bg,
        ),
      );
    });
    lines.push(hint(`Enter send · ${GO_KEY === "tab" ? "Tab" : GO_KEY} go there without sending · ↑↓ choose · Esc cancel`));
  } else if (m.kind === "sending") {
    lines.push(hint(`sending to ${choiceLabel(m.choice)}…`));
  } else if (m.kind === "failed") {
    lines.push(line([["   ✗ " + m.outcome.message, { fg: palette.warm, bold: true }]], w));
    lines.push(
      hint(
        m.choice.kind === "thread"
          ? "Tab go to the thread · Esc back to the text · nothing is resent"
          : "Esc back to the text · nothing is resent",
      ),
    );
  }
  lines.push(line([], w));

  // Lists, scrolled to keep the selection in view.
  const body: { text: string; key: string | null }[] = [];
  const header = (label: string, n: number, c: Rgb) =>
    body.push({ text: line([[` ${label} `, { fg: c, bold: true }], [String(n), { fg: palette.dim }]], w), key: null });
  const tagW = 9,
    placeW = Math.max(16, Math.min(44, Math.floor(w * 0.34))),
    waitW = 5;
  header("NEEDS YOU", v.needs.length, palette.magenta);
  if (!v.needs.length) body.push({ text: line([["   nothing waits on you", { fg: palette.faint }]], w), key: null });
  for (const r of v.needs) {
    const sel = r.thread.key === v.selected;
    const bg = sel ? palette.selBg : palette.bg;
    body.push({
      key: r.thread.key,
      text: line(
        [
          [sel ? " ▌ " : "   ", { fg: palette.magenta, bg }],
          [pad(r.tag, tagW), { fg: tagColor[r.tag], bold: true, bg }],
          [pad(place(r.thread), placeW), { fg: palette.fg, bold: sel, bg }],
          [truncate(r.waited, waitW).padStart(waitW), { fg: palette.dim, bg }],
          ["  " + r.summary, { fg: palette.violet, bg }],
        ],
        w,
        bg,
      ),
    });
  }
  body.push({ text: line([], w), key: null });
  header("ALL THREADS", v.others.length, palette.indigo);
  for (const r of v.others) {
    const sel = r.thread.key === v.selected;
    const bg = sel ? palette.selBg : palette.bg;
    const state = r.thread.dormant ? "asleep" : r.thread.status;
    const detail = r.thread.detail ? `  (${r.thread.detail})` : "";
    body.push({
      key: r.thread.key,
      text: line(
        [
          [sel ? " ▌ " : "   ", { fg: palette.indigo, bg }],
          [pad(state, tagW), { fg: state === "working" ? palette.cyan : palette.faint, bg }],
          [pad(place(r.thread), placeW), { fg: sel ? palette.fg : palette.dim, bold: sel, bg }],
          [" ".repeat(waitW), { bg }],
          ["  " + (r.about || "") + detail, { fg: palette.faint, bg }],
        ],
        w,
        bg,
      ),
    });
  }

  const top = lines.length;
  const room = Math.max(1, h - top - 1);
  let scroll = Math.max(0, Math.min(v.scroll, Math.max(0, body.length - room)));
  const selIndex = body.findIndex(b => b.key !== null && b.key === v.selected);
  if (selIndex >= 0) {
    if (selIndex < scroll) scroll = selIndex;
    if (selIndex >= scroll + room) scroll = selIndex - room + 1;
  }
  for (let i = 0; i < room; i++) {
    const b = body[scroll + i];
    if (b?.key) rows.set(lines.length, b.key);
    lines.push(b ? b.text : line([], w));
  }
  lines.push(line([[" " + (v.connected ? "" : "not connected to Corgi · ") + v.status, { fg: palette.dim }]], w, palette.bg));
  return { lines: lines.slice(0, h), rows, cursor, scroll };
}

/** Writes only the lines that changed, inside synchronized output. */
export function diff(prev: string[], next: string[], cursor: Frame["cursor"]): string {
  let out = "\x1b[?2026h";
  for (let i = 0; i < next.length; i++) if (prev[i] !== next[i]) out += `\x1b[${i + 1};1H${next[i]}`;
  out += cursor ? `\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25h` : "\x1b[?25l";
  return out + "\x1b[?2026l";
}
