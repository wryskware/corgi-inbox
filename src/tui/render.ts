//! The screen as text lines, a pure function of the view. Dark ground,
//! indigo / violet / cyan / magenta accents, one warm accent for the tags
//! that wait on an answer (question, approval).
import { GO_KEY, type RouterBox } from "../router_box";
import type { Choice } from "../router";
import type { Tag, Thread } from "../threads";
import { SHIPPED_DAYS, type Item } from "../items";
import { LATER_KEY, type DecisionMode, type Draft } from "../decision_box";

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
/** The one decision on screen. */
export interface DecisionView {
  item: Item;
  waited: string;
  /** Where it came from: workspace, title, pane. */
  from: string;
  /** Whether the asking thread is live, gone, or not known yet. */
  thread: "live" | "gone" | "unknown";
  focused: boolean;
  draft: Draft;
  mode: DecisionMode;
  note: string;
}
export interface ShippedRow {
  /** `item:<id>`: the row key. */
  key: string;
  item: Item;
  waited: string;
  from: string;
}
export interface View {
  box: RouterBox;
  needs: NeedRow[];
  /** Threads that do not wait but are doing something (working, blocked). */
  others: OtherRow[];
  /** Idle, done and asleep threads: one fold line, listed under it only when open. */
  quiet?: OtherRow[];
  quietOpen?: boolean;
  selected: string | null;
  scroll: number;
  status: string;
  connected: boolean;
  /** Which part takes typing. */
  focus?: "decision" | "router";
  decision?: DecisionView | null;
  /** Open items that wait on the owner (ships-unless ones are not counted). */
  decisionsOpen?: number;
  shipped?: ShippedRow[];
  /** The daily count, for the status line. */
  count?: string;
}
/** The key of the quiet threads' fold line: Enter or a click opens or closes it. */
export const QUIET_KEY = "fold:quiet";

/** The selectable rows, top to bottom, as `render` lays them out. */
export function listOrder(v: View): string[] {
  const quiet = v.quiet ?? [];
  return [
    ...(v.shipped ?? []).map(r => r.key),
    ...v.needs.map(n => n.thread.key),
    ...v.others.map(o => o.thread.key),
    ...(quiet.length ? [QUIET_KEY] : []),
    ...(v.quietOpen ? quiet.map(o => o.thread.key) : []),
  ];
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

/** An editable line's text clipped to `avail` cells around the cursor. */
function inputLine(text: string, cursor: number, avail: number): { shown: string; cursorX: number } {
  const before = text.slice(0, cursor).replace(/\n/g, "⏎");
  const after = text.slice(cursor).replace(/\n/g, "⏎");
  let shown = before + after,
    cursorX = width(before);
  if (cursorX > avail - 1) {
    let cut = before;
    while (width(cut) > avail - 2) cut = cut.slice(1);
    shown = "…" + cut + after;
    cursorX = width(cut) + 1;
  }
  return { shown, cursorX };
}

/** Words wrapped to `w` cells, at most `max` lines (the last one cut with …). */
export function wrap(text: string, w: number, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (width(next) <= w || !cur) cur = next;
    else {
      out.push(cur);
      cur = word;
    }
  }
  if (cur) out.push(cur);
  if (out.length > max) {
    const rest = out.slice(max - 1).join(" ");
    out.length = max - 1;
    out.push(truncate(rest + " …", w).replace(/ …$/, "…"));
  }
  return out.map(l => truncate(l, w));
}

const kindColor: Record<Item["kind"], Rgb> = {
  approval: palette.warm,
  chore: palette.warm,
  direction: palette.violet,
  look: palette.cyan,
};

/** The Decisions section: one item in full. Returns its lines and, when it
 * takes typing, where the cursor goes (as a line index within the section). */
function decisionBlock(v: View, w: number): { lines: string[]; keys: Map<number, string>; cursor: { x: number; y: number } | null } {
  const out: string[] = [];
  /** Line index → click key, for lines that are more than "the section". */
  const keys = new Map<number, string>();
  const d = v.decision;
  const open = v.decisionsOpen ?? 0;
  const head: Seg[] = [[" DECISIONS ", { fg: palette.warm, bold: true }], [String(open), { fg: palette.dim }]];
  if (!d) {
    out.push(line([...head, ["   nothing to decide", { fg: palette.faint }]], w));
    out.push(line([], w));
    return { lines: out, keys, cursor: null };
  }
  const it = d.item,
    m = d.mode;
  const inner = Math.max(10, w - 4);
  out.push(
    line(
      [
        ...head,
        ["   " + it.kind, { fg: kindColor[it.kind], bold: true }],
        [` · waited ${d.waited} · from ${d.from}`, { fg: palette.dim }],
        ...(d.thread === "gone" ? ([[" · thread gone", { fg: palette.warm, bold: true }]] as Seg[]) : []),
      ],
      w,
    ),
  );
  if (it.objected_at && it.pick)
    out.push(line([[`   you objected to what it shipped (${it.pick.label}); your answer goes as an objection`, { fg: palette.warm }]], w));
  for (const l of wrap(it.question, inner, 3)) out.push(line([["   " + l, { fg: palette.fg, bold: true }]], w));
  if (it.blocks) out.push(line([["   blocks: ", { fg: palette.magenta }], [it.blocks, { fg: palette.fg }]], w));
  const labelW = Math.min(14, Math.max(...it.options.map(o => width(o.label)), 1));
  it.options.forEach((o, i) => {
    const chosen = d.draft.pick === i;
    const agents = it.pick?.label === o.label;
    const bg = chosen ? palette.selBg : palette.bg;
    out.push(
      line(
        [
          [chosen ? " ▸ " : "   ", { fg: palette.magenta, bold: true, bg }],
          [`${i + 1}  `, { fg: palette.dim, bg }],
          [pad(o.label, labelW) + "  ", { fg: chosen ? palette.magenta : palette.violet, bold: true, bg }],
          [o.line, { fg: palette.fg, bold: chosen, bg }],
          ...(agents ? ([["   ◆ agent's pick", { fg: palette.warm, bg }]] as Seg[]) : []),
        ],
        w,
        bg,
      ),
    );
  });
  if (it.pick) out.push(line([[`   ◆ ${it.pick.label}: ${it.pick.why}`, { fg: palette.dim }]], w));
  // Each picture's whole path, wrapped rather than cut; a click opens it in Corgi's image view.
  it.pictures.forEach((p, i) => {
    const label = "   picture ";
    const room = Math.max(8, w - width(label) - 1);
    const parts: string[] = [];
    let cur = "";
    for (const ch of p) {
      if (width(cur + ch) > room) {
        parts.push(cur);
        cur = "";
      }
      cur += ch;
    }
    parts.push(cur);
    parts.forEach((part, j) => {
      keys.set(out.length, `picture:${i}`);
      out.push(line([[j === 0 ? label : " ".repeat(width(label)), { fg: palette.dim }], [part, { fg: palette.cyan }]], w));
    });
  });
  if (it.pictures.length) out.push(line([["   click a picture to open it in Corgi's image view", { fg: palette.faint }]], w));
  // The answer line.
  const prompt = " ❯ ";
  const chip = d.draft.pick !== null && it.options[d.draft.pick] ? `[${it.options[d.draft.pick].label}] ` : "";
  let cursor: { x: number; y: number } | null = null;
  if (!d.focused) {
    out.push(line([[prompt, { fg: palette.faint }], [chip + (d.draft.text || "Tab to answer"), { fg: palette.faint }]], w));
  } else {
    const avail = Math.max(1, w - width(prompt) - width(chip) - 1);
    const { shown, cursorX } = inputLine(d.draft.text, d.draft.cursor, avail);
    const empty = !chip && !d.draft.text;
    const placeholder = it.options.length ? `1–${it.options.length} picks · or type an answer` : "type an answer";
    out.push(
      line(
        [
          [prompt, { fg: palette.warm, bold: true }],
          [chip, { fg: palette.magenta, bold: true }],
          empty ? [placeholder, { fg: palette.faint }] : [shown, { fg: palette.fg }],
        ],
        w,
      ),
    );
    if (m.kind === "edit") cursor = { x: width(prompt) + width(chip) + (empty ? 0 : cursorX), y: out.length - 1 };
  }
  const hint = (s: string, c: Rgb = palette.dim, bold = false) => out.push(line([["   " + s, { fg: c, bold }]], w));
  const later = LATER_KEY === "tab" ? "Tab" : LATER_KEY;
  if (m.kind === "sending") hint("sending…");
  else if (m.kind === "failed") {
    hint("✗ " + m.outcome.message, palette.warm, true);
    hint("Esc back to the answer · nothing is resent");
  } else if (d.focused) {
    if (d.note) hint(d.note, palette.violet);
    hint(
      d.thread === "gone"
        ? `the thread is gone: Enter hands the answer to the router box · ${later} later · Esc leave`
        : `${it.options.length ? "digit pick · " : ""}type an answer · Enter send · ${later} later · Esc leave`,
    );
  } else if (d.note) hint(d.note, palette.violet);
  out.push(line([], w));
  return { lines: out, keys, cursor };
}

export function render(v: View, w: number, h: number): Frame {
  const lines: string[] = [];
  const rows = new Map<number, string>();
  const box = v.box,
    m = box.mode;
  // Router line.
  const prompt = " ❯ ";
  const avail = Math.max(1, w - width(prompt) - 1);
  // Keep the cursor in view on a long line.
  const { shown, cursorX } = inputLine(box.text, box.cursor, avail);
  const routerFocused = v.focus !== "decision" || m.kind !== "edit";
  const placeholder = box.text ? null : "type a message; Enter proposes where it goes";
  lines.push(
    line(
      [
        [prompt, { fg: routerFocused ? palette.magenta : palette.faint, bold: true }],
        placeholder ? [placeholder, { fg: palette.faint }] : [shown, { fg: palette.fg }],
      ],
      w,
    ),
  );
  let cursor = m.kind === "edit" && routerFocused ? { x: width(prompt) + cursorX, y: 0 } : null;

  // The router's own block.
  const hint = (s: string) => line([["   " + s, { fg: palette.dim }]], w);
  if (m.kind === "edit") {
    const onItem = v.selected?.startsWith("item:");
    const back = v.decision && v.focus !== "decision" ? "Tab decisions · " : "";
    lines.push(
      hint(
        box.note
          ? box.note
          : !routerFocused
            ? "Esc leaves the decision to type a message here"
            : onItem
            ? `Enter object to the selected pick · ${back}↑↓ move · Esc unselect`
            : `${back}Enter route · ↑↓ pick a thread · Enter or click: go to it · Ctrl+C quit`,
      ),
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

  // Decisions: one item in full.
  if (v.decision !== undefined) {
    const blk = decisionBlock(v, w);
    const at = lines.length;
    blk.lines.forEach((l, i) => {
      rows.set(at + i, blk.keys.get(i) ?? "decision");
      lines.push(l);
    });
    if (blk.cursor) cursor = { x: blk.cursor.x, y: at + blk.cursor.y };
  }

  // Lists, scrolled to keep the selection in view.
  const body: { text: string; key: string | null }[] = [];
  const header = (label: string, n: number, c: Rgb) =>
    body.push({ text: line([[` ${label} `, { fg: c, bold: true }], [String(n), { fg: palette.dim }]], w), key: null });
  const tagW = 9,
    placeW = Math.max(16, Math.min(44, Math.floor(w * 0.34))),
    waitW = 5;
  const shipped = v.shipped ?? [];
  if (shipped.length) {
    body.push({
      text: line([[" SHIPPED WITHOUT YOU ", { fg: palette.cyan, bold: true }], [String(shipped.length), { fg: palette.dim }], [`   select one and press Enter to object · each leaves after ${SHIPPED_DAYS} days`, { fg: palette.faint }]], w),
      key: null,
    });
    for (const r of shipped) {
      const sel = r.key === v.selected;
      const bg = sel ? palette.selBg : palette.bg;
      const pick = r.item.pick ? r.item.options.find(o => o.label === r.item.pick!.label) : undefined;
      body.push({
        key: r.key,
        text: line(
          [
            [sel ? " ▌ " : "   ", { fg: palette.cyan, bg }],
            [pad(r.item.kind, tagW), { fg: kindColor[r.item.kind], bg }],
            [pad(r.from, placeW), { fg: sel ? palette.fg : palette.dim, bold: sel, bg }],
            [truncate(r.waited, waitW).padStart(waitW), { fg: palette.dim, bg }],
            ["  " + r.item.question, { fg: palette.fg, bg }],
            [`  → ${r.item.pick?.label ?? ""}${pick?.line ? ": " + pick.line : ""}`, { fg: palette.cyan, bg }],
          ],
          w,
          bg,
        ),
      });
    }
    body.push({ text: line([], w), key: null });
  }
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
  header("WORKING", v.others.length, palette.indigo);
  const quiet = v.quiet ?? [];
  if (!v.others.length && !quiet.length) body.push({ text: line([["   no other threads", { fg: palette.faint }]], w), key: null });
  const threadRow = (r: OtherRow) => {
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
  };
  v.others.forEach(threadRow);
  if (quiet.length) {
    const sel = v.selected === QUIET_KEY;
    const bg = sel ? palette.selBg : palette.bg;
    body.push({
      key: QUIET_KEY,
      text: line(
        [
          [sel ? " ▌ " : "   ", { fg: palette.indigo, bg }],
          [`${v.quietOpen ? "▾" : "▸"} ${quiet.length} idle or asleep`, { fg: sel ? palette.fg : palette.dim, bold: sel, bg }],
          [`   Enter or click ${v.quietOpen ? "hides" : "lists"} them`, { fg: palette.faint, bg }],
        ],
        w,
        bg,
      ),
    });
    if (v.quietOpen) quiet.forEach(threadRow);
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
  const status = [v.count, v.status].filter(Boolean).join(" · ");
  lines.push(line([[" " + (v.connected ? "" : "not connected to Corgi · ") + status, { fg: palette.dim }]], w, palette.bg));
  return { lines: lines.slice(0, h), rows, cursor, scroll };
}

/** Writes only the lines that changed, inside synchronized output. */
export function diff(prev: string[], next: string[], cursor: Frame["cursor"]): string {
  let out = "\x1b[?2026h";
  for (let i = 0; i < next.length; i++) if (prev[i] !== next[i]) out += `\x1b[${i + 1};1H${next[i]}`;
  out += cursor ? `\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25h` : "\x1b[?25l";
  return out + "\x1b[?2026l";
}
