//! The screen as text lines, a pure function of the view. Dark ground,
//! indigo / violet / cyan / magenta accents, one warm accent for what waits
//! on an answer. The queue is the screen: threads are the groups, cards the
//! lines, and the open card shows everything, wrapped and never cut.
import { homedir } from "node:os";
import { closable, currentChoices, headline, seenCloses, untakenOffer, withPictures, type Card, type Message, type Offer } from "../cards";
import type { Activity } from "../model";
import type { Preset, PresetFile } from "../presets";
import { carriedPictures, type Shown } from "../proposals";
import type { Entry } from "../queue";
import type { CardUi, TopicName } from "../screen";
import { liveState, type LiveState } from "../sent";
import type { Summary } from "../summaries";
import type { HistoryLine, TopicContent, TopicReading } from "../topic_view";
import type { TranscriptExcerpt } from "../transcript";
import { ago, isWaiting, type Thread } from "../threads";
import { markdown, markdownRows, questionSegs } from "./markdown";
import { palette } from "./palette";
import { cardCommand, commands, keyHelp, newThreadArgs, type Completion } from "../commands";
import { spinFrame } from "./spinner";
import { layout, pad, printable, sendable, truncate, width, wrap, wrapSegs, type Editor, type Rgb, type Seg, type Style } from "./text";

export { width, truncate, pad, wrap };
export type { Style };

export { palette };

const fgc = (c: Rgb) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
const bgc = (c: Rgb) => `\x1b[48;2;${c[0]};${c[1]};${c[2]}m`;

/** One screen line: segments clipped to `w`, padded with the line's background. */
function line(segs: Seg[], w: number, bg: Rgb = palette.bg): string {
  let out = bgc(bg),
    used = 0;
  for (const [text0, st = {}] of segs) {
    if (used >= w) break;
    const text = truncate(printable(text0), w - used);
    out += bgc(st.bg ?? bg) + fgc(st.fg ?? palette.fg) + (st.bold ? "\x1b[1m" : "\x1b[22m");
    if (st.italic) out += "\x1b[3m";
    if (st.strike) out += "\x1b[9m";
    out += text;
    if (st.strike) out += "\x1b[29m";
    if (st.italic) out += "\x1b[23m";
    used += width(text);
  }
  return out + bgc(bg) + "\x1b[22m" + " ".repeat(Math.max(0, w - used)) + "\x1b[0m";
}

const segsWidth = (segs: Seg[]) => segs.reduce((n, [t]) => n + width(t), 0);

export const kindColor: Record<string, Rgb> = {
  approval: palette.warm,
  chore: palette.warm,
  direction: palette.violet,
  look: palette.cyan,
  report: palette.indigo,
};
const prioColor = (p: string): Rgb => (p === "high" ? palette.magenta : p === "low" ? palette.faint : palette.dim);

/** The hint while a topic's title is typed (Ctrl+N). */
export const NAMING_HINT = "Enter keep this name · Esc leave the name as it was · an empty name keeps the old one";

/** The open card, with everything the screen shows on it. */
export interface OpenCard {
  topic?: TopicContent & { state: string; reading: TopicReading; history: HistoryLine[]; stateOf(c: Card): string;
    /** No agent is on it yet, and a thread was started on it a moment ago. */
    starting?: boolean };
  /** The open topic's title as you type it (Ctrl+N), drawn in its head. */
  naming?: Editor | null;
  fromTopic?: boolean;
  /** A new topic's proposal opened from a card or a topic: Esc goes back there. */
  back?: "card" | "topic";
  key: string;
  /** Null for an open topic. */
  card: Card | null;
  thread: Thread | null;
  /** live: its thread runs; gone: it does not; unknown: the threads are not read yet; dispatcher: an owner's card with the dispatcher. */
  threadState: "live" | "gone" | "unknown" | "dispatcher";
  model?: string | null;
  summary?: Summary | null;
  lastMessage?: TranscriptExcerpt | null;
  ui: CardUi;
  proposals: Shown[];
  presets: PresetFile;
  presetFor: (index: number, p: Shown) => Preset | null;
  /** How long the dispatcher has been looking, in ms, or null. */
  looking: number | null;
  /** What the dispatcher's model last said it was doing, while it looks; none yet when null or missing. */
  activity?: Activity | null;
  /** The model and effort the dispatcher's call runs on, short ("Sonnet med"), while it looks. */
  lookingModel?: string;
  /** The escalate model's short name, for the hint. */
  escalate: string;
  /** Name the thread in the card's head (the list is not grouped by thread, so no header above says it). */
  showPlace: boolean;
  /** A card that waits on its thread: the thread's live state since your words reached it. */
  wait?: LiveState | null;
  /** A card whose thread is gone, in a topic no agent is on: Enter proposes a new thread on the topic. */
  noAgent?: boolean;
  /** A card of yours made by Ctrl+O in an agent's card: that card's first line and its topic's title (agent text). */
  about?: { line: string; place: string } | null;
}

export interface View {
  entries: Entry[];
  helpScroll?: number | null;
  /** A topic's title as you type it from the list (Ctrl+N), drawn in place of the bottom line. */
  naming?: Editor | null;
  /** The selected row in the list, when no card is open. */
  selected: string | null;
  open: OpenCard | null;
  now: number;
  /** Card id → when its dispatcher call started (ms). */
  looking: Map<string, number>;
  /** Card id → what its dispatcher call's model last said it was doing, once it has said. */
  activity?: Map<string, Activity>;
  /** Row keys with an unsent draft. */
  drafted: Set<string>;
  /** Headers of topics a thread was started on a moment ago, which the tab has not seen yet. */
  starting?: ReadonlySet<string>;
  /** A thread's model and effort, when known. */
  modelOf: (t: Thread) => string | null;
  viewLabel: string;
  sortLabel: string;
  counts: { open: number; high: number; oldest: number | null };
  /** `pictures`: pasted into the bottom line, drawn above it. `matches`: the topics an `@name` points at, listed while no
   * words follow it. `addressed`: an `@name` that no topic's title matches. */
  bottom: { editor: Editor; pictures?: string[]; focused: boolean; matches: TopicName[]; match: number; addressed: boolean; commands?: Completion[] | null; commandMatch?: number };
  hint: string;
  status: string;
  connected: boolean;
  scroll: number;
  /** Keep the focus in view (off after the owner scrolls by hand). */
  follow: boolean;
  /** A card that waits on its thread: the thread's live state since your words reached it, or null when not known. */
  waitOf?: (c: Card, t: Thread | null) => LiveState | null;
}

export interface Hit {
  x0: number;
  x1: number;
  key: string;
}

export interface Frame {
  lines: string[];
  /** Screen row → what was drawn there, for clicks. */
  hits: Map<number, Hit[]>;
  /** Where the terminal cursor goes, or null to hide it. */
  cursor: { x: number; y: number } | null;
  /** The list's scroll as drawn. */
  scroll: number;
  /** The rows the open card takes on screen, for the wheel. */
  card: { y0: number; y1: number } | null;
  /** The open card's text area (its rows between the borders and the columns inside its margins), for a mouse selection. */
  cardText?: { y0: number; y1: number; x0: number; x1: number } | null;
}

/** "claude-sonnet-5-5", "medium" → "Sonnet med". */
export function shortModel(model: string | undefined, effort?: string): string {
  if (!model) return "";
  const fam = /(opus|sonnet|haiku|fable|sol|astra)/i.exec(model)?.[1];
  const name = fam ? fam[0].toUpperCase() + fam.slice(1).toLowerCase() : model;
  const e = effort === "medium" ? "med" : effort;
  return e ? `${name} ${e}` : name;
}

const WHAT_CELLS = 48;

/** A path for the open card's line: `~` for the home folder, and a long one keeps its end, where the file's name is. */
function shownPath(p: string, home: string): string {
  if (home && home !== "/" && (p === home || p.startsWith(home + "/"))) p = "~" + p.slice(home.length);
  if (width(p) <= WHAT_CELLS) return p;
  let tail = "";
  for (const ch of [...p].reverse()) {
    if (width(ch + tail) > WHAT_CELLS - 1) break;
    tail = ch + tail;
  }
  // Start the kept end at a folder's edge when one is there.
  const slash = tail.indexOf("/");
  return "…" + (slash > 0 ? tail.slice(slash) : tail);
}

/** What the dispatcher's model is doing, in words for the open card ("looking" before it says). */
export function activityWords(a: Activity | null | undefined, home = homedir()): string {
  if (!a) return "looking";
  const what = "what" in a ? printable(a.what).trim() : "";
  switch (a.kind) {
    case "thinking":
      return "thinking";
    case "reading":
      return what ? `reading ${shownPath(what, home)}` : "reading a file";
    case "searching":
      return what ? `searching for "${truncate(what, WHAT_CELLS)}"` : "searching";
    case "listing":
      return what ? `listing ${truncate(what, WHAT_CELLS)}` : "listing files";
    case "writing":
      return "writing the answer";
  }
}

export function threadState(t: Thread): string {
  if (t.needsInput) return "needs input";
  if (t.dormant) return "asleep";
  if (t.status === "working" || t.status === "blocked") return t.status;
  if (isWaiting(t)) return "waiting";
  return t.status || "idle";
}

const toneColor = (s: LiveState): Rgb => (s.tone === "working" ? palette.cyan : s.tone === "warn" ? palette.warm : palette.faint);

/** A thread's live state since your words reached it, the spinner first while it works on them. */
function liveText(s: LiveState, now: number): string {
  return s.spin ? `${spinFrame(now)} ${s.label}` : s.label;
}

// ---- the list ----

interface BodyLine {
  text: string;
  /** The row's key: what a click on it means, and what the focus follows. */
  key: string | null;
  hits?: Hit[];
  /** The cursor, when this line holds it. */
  cursorX?: number;
  /** The open card's text columns on this line, `[x0, x1)`, for a mouse selection. */
  inner?: [number, number];
}

const ageOf = (now: number, iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? ago(now - t) : "";
};

/** A row with text on the left and a short note at the right edge; the left is shortened, never the right. */
function row(left: Seg[], right: Seg[], w: number, bg: Rgb): string {
  const rw = segsWidth(right);
  const room = w - rw - 1;
  const out: Seg[] = [];
  let used = 0;
  for (const [t, st] of left) {
    if (used >= room) break;
    const s = truncate(t, room - used);
    out.push([s, st]);
    used += width(s);
  }
  if (rw && w - used - rw >= 1) out.push([" ".repeat(w - used - rw), { bg }], ...right);
  return line(out, w, bg);
}

function cardLine(e: Extract<Entry, { t: "card" }>, v: View, w: number): string {
  const c = e.card;
  const sel = v.selected === e.key;
  const bg = sel ? palette.selBg : palette.bg;
  const theirs = c.turn === "agent" && c.party === "thread";
  const own = c.party === "dispatcher" || !c.from;
  const lookingSince = v.looking.get(c.id);
  const activity = v.activity?.get(c.id);
  const left: Seg[] = [[sel ? " ▌ " : "   ", { fg: palette.magenta, bg }]];
  if (own) {
    const state =
      lookingSince !== undefined
        ? activity
          ? activity.kind
          : `looking ${Math.max(0, Math.round((v.now - lookingSince) / 1000))} s`
        : c.turn === "dispatcher"
          ? "no answer"
          : c.messages.some(m => m.from === "dispatcher")
            ? "answered"
            : "yours";
    // While the dispatcher looks, the spinner takes the separator's place, so the columns stay put.
    const sep = lookingSince !== undefined ? `${spinFrame(v.now)} ` : "· ";
    left.push(["you    ", { fg: palette.dim, bg }], [sep, { fg: lookingSince !== undefined ? palette.cyan : palette.dim, bg }], [pad(state, 10) + " ", { fg: lookingSince !== undefined ? palette.cyan : palette.violet, bg }]);
  } else {
    left.push([pad(c.priority, 6), { fg: theirs ? palette.faint : prioColor(c.priority), bold: c.priority === "high" && !theirs, bg }]);
    left.push([" · ", { fg: palette.faint, bg }]);
    left.push([pad(c.kind ?? "", 11), { fg: theirs ? palette.faint : kindColor[c.kind ?? ""] ?? palette.dim, bg }]);
  }
  if (e.place) left.push([pad(e.place, Math.min(22, Math.max(10, Math.floor(w * 0.22)))) + " ", { fg: palette.dim, bg }]);
  if (theirs) {
    // The thread's live state since your words reached it, when it is known.
    const live = v.waitOf?.(c, e.thread) ?? null;
    if (live) left.push([liveText(live, v.now), { fg: toneColor(live), bg }], [" · ", { fg: palette.faint, bg }]);
    else left.push(["waiting for its reply · ", { fg: palette.faint, bg }]);
  }
  if (v.drafted.has(e.key)) left.push(["✎ ", { fg: palette.warm, bg }]);
  // A card opened with pictures and no words is named by them.
  const what = headline(c) || (c.pictures.length ? (c.pictures.length === 1 ? "a picture" : `${c.pictures.length} pictures`) : "");
  left.push([what, { fg: theirs ? palette.faint : palette.fg, bold: sel, bg }]);
  // An agent's card that offers a new topic you have not taken yet.
  const offers: Seg[] = !own && c.origin === "agent" && untakenOffer(c) ? [[OFFER_MARK + "  ", { fg: palette.violet, bg }]] : [];
  return row(left, [...offers, [ageOf(v.now, c.created) + " ", { fg: palette.dim, bg }]], w, bg);
}

function groupLine(e: Extract<Entry, { t: "group" }>, v: View, w: number): string {
  const sel = e.key !== null && v.selected === e.key;
  const bg = sel ? palette.selBg : palette.bg;
  const right: string[] = [];
  // A thread you sent words to shows its live state, coloured, before the rest.
  const live = e.sent && e.thread ? liveState(e.thread, e.sent.at, e.sent.seen, v.now) : null;
  if (e.closed) right.push("closed");
  if (e.pinned) right.push("pinned");
  if (e.thread) {
    if (!live) right.push(threadState(e.thread));
    const m = v.modelOf(e.thread);
    if (m) right.push(m);
  } else if (e.gone) right.push(e.key !== null && v.starting?.has(e.key) ? "a thread is starting" : "no agent on it");
  if (e.noCard) right.push("filed no card");
  else if (!live || e.cards) right.push(`${e.cards} card${e.cards === 1 ? "" : "s"}`);
  const title = e.workspace ? `${e.workspace} · ${e.title}` : e.title;
  const rest = right.join(" · ") + " ";
  return row(
    [
      [sel ? "▌" : " ", { fg: palette.magenta, bg }],
      [title, { fg: e.gone ? palette.dim : palette.fg, bold: true, bg }],
      // Words kept in the topic's input: on its session's header, or on its own when no agent is on it.
      ...((e.thread ? v.drafted.has(`thread:${e.thread.key}`) : e.key !== null && v.drafted.has(e.key)) ? ([["  ✎ words not sent", { fg: palette.warm, bg }]] as Seg[]) : []),
    ],
    live
      ? [
          [liveText(live, v.now), { fg: toneColor(live), bg }],
          [rest.trim() ? ` · ${rest}` : " ", { fg: palette.dim, bg }],
        ]
      : [[rest, { fg: e.gone ? palette.warm : palette.dim, bg }]],
    w,
    bg,
  );
}

/** The line under a thread you sent words to: what you sent, until it has finished with them. */
function sentRow(e: Extract<Entry, { t: "sent" }>, v: View, w: number): string {
  const sel = v.selected === e.key;
  const bg = sel ? palette.selBg : palette.bg;
  return row(
    [
      [sel ? " ▌ " : "   ", { fg: palette.magenta, bg }],
      ["you sent   ", { fg: palette.warm, bg }],
      [e.words || "(nothing but pictures)", { fg: sel ? palette.fg : palette.dim, bold: sel, bg }],
    ],
    // How long ago it went, while the header does not already say (it says so while the thread works).
    [[e.thread.status === "working" && !e.thread.dormant ? "" : ago(v.now - e.at) + " ago ", { fg: palette.dim, bg }]],
    w,
    bg,
  );
}

function threadRow(e: Extract<Entry, { t: "other" | "pinned" }>, v: View, w: number): string {
  const sel = v.selected === e.key;
  const bg = sel ? palette.selBg : palette.bg;
  const st = threadState(e.thread);
  const m = v.modelOf(e.thread);
  return row(
    [
      [sel ? " ▌ " : "   ", { fg: palette.indigo, bg }],
      [pad(st, 10), { fg: st === "working" ? palette.cyan : palette.faint, bg }],
      [e.thread.title || e.thread.key, { fg: sel ? palette.fg : palette.dim, bold: sel, bg }],
      [m ? ` · ${m}` : "", { fg: palette.faint, bg }],
      [e.about ? `  ${e.about}` : "", { fg: palette.faint, bg }],
    ],
    [],
    w,
    bg,
  );
}

function foldsLine(e: Extract<Entry, { t: "folds" }>, v: View, w: number, folds: { [k: string]: boolean }): BodyLine[] {
  // Each fold is its own target; they share a line while they fit and wrap when they do not.
  const out: BodyLine[] = [];
  let segs: Seg[] = [[" "]],
    hits: Hit[] = [],
    used = 1;
  for (const it of e.items) {
    const sel = v.selected === it.key;
    const label = `${folds[it.key] ? "▾" : "▸"} ${it.n} ${it.label}`;
    const lw = width(label);
    if (used > 1 && used + 4 + lw > w) {
      out.push({ text: line(segs, w), key: hits[0]?.key ?? null, hits });
      segs = [[" "]];
      hits = [];
      used = 1;
    }
    if (used > 1) {
      segs.push(["    "]);
      used += 4;
    }
    hits.push({ x0: used, x1: used + lw, key: it.key });
    segs.push([label, { fg: sel ? palette.fg : palette.dim, bold: sel, bg: sel ? palette.selBg : palette.bg }]);
    used += lw;
  }
  out.push({ text: line(segs, w), key: hits[0]?.key ?? null, hits });
  // The focus follows the selected fold's own line.
  for (const l of out) {
    const s = l.hits?.find(h => h.key === v.selected);
    if (s) l.key = s.key;
  }
  return out;
}

// ---- the open card ----

/** The mark on a card's row in the list while it offers a new topic you have not taken. */
export const OFFER_MARK = "+topic";

/** One clean line of an agent's text. */
const oneLine = (s: string) => printable(s).replace(/\s+/g, " ").trim();

/** The offer's one line in the open card: that it offers a new topic, its title, and its doc's path or its brief's first
 * words, each cut to fit `inner`; or, once started, "started as TITLE". */
export function offerSegs(offer: Offer, inner: number): Seg[] {
  if (offer.started) {
    const lead = "started as a new topic: ";
    return [[truncate(lead, inner), { fg: palette.dim }], [truncate(oneLine(offer.started.title), inner - width(lead)), { fg: palette.fg }]];
  }
  const lead = "offers a new topic: ";
  const title = oneLine(offer.title);
  const [tag, detail] = offer.doc ? ["  doc ", oneLine(offer.doc)] : offer.brief ? ["  ", oneLine(offer.brief)] : ["", ""];
  const room = Math.max(0, inner - width(lead));
  // The title first; what is left goes to the doc or the brief, which is dropped when there is no room for some of it.
  const keep = detail ? Math.min(width(detail), Math.max(12, Math.floor(room / 2))) + width(tag) : 0;
  const shownTitle = truncate(title, Math.min(room, Math.max(12, room - keep)));
  const rest = room - width(shownTitle) - width(tag);
  const segs: Seg[] = [[truncate(lead, inner), { fg: palette.violet, bold: true }], [shownTitle, { fg: palette.fg, bold: true }]];
  if (detail && rest >= 4) segs.push([tag, { fg: palette.faint }], [truncate(detail, rest), { fg: offer.doc ? palette.cyan : palette.dim }]);
  return segs;
}

interface CardRows {
  rows: { segs: Seg[]; hit?: string }[];
  /** Index in `rows` of the input's first row, and the cursor. */
  cursor: { row: number; x: number } | null;
  /** In an open topic: how many rows the session's last message takes when it is shown whole. */
  message?: number;
  /** On a new topic's proposal: how many rows its brief takes as drawn. */
  brief?: number;
}

const label = (m: Message) => (m.from === "owner" ? "you" : m.from === "agent" ? "agent" : m.from === "dispatcher" ? "dispatcher" : "note");
const labelColor: Record<string, Rgb> = { owner: palette.warm, agent: palette.cyan, dispatcher: palette.violet, note: palette.dim };

function rowWriter(inner: number) {
  const rows: CardRows["rows"] = [];
  const add = (segs: Seg[], hit?: string) => rows.push({ segs, hit });
  const blank = () => add([]);
  const para = (segs: Seg[], hang = 0, hit?: string) => {
    for (const r of wrapSegs(segs, inner, hang)) add(r, hit);
  };
  const drawMarkdown = (text: string) => {
    for (const r of markdownRows(markdown(text), inner)) add(r);
  };
  const pictureRows = (paths: readonly string[], hit: (i: number) => string | undefined) =>
    paths.forEach((p, i) => para([["picture ", { fg: palette.dim }], [p, { fg: palette.cyan }]], 8, hit(i)));
  return { rows, add, blank, para, drawMarkdown, pictureRows };
}

/** The same question, choices, pictures and conversation are readable in the archive. */
function drawCardText(out: ReturnType<typeof rowWriter>, c: Card, o: OpenCard, inner: number, now: number, archived: boolean) {
  const { add, blank, para, drawMarkdown, pictureRows } = out;
  const pictures = (paths: string[], start: number) => pictureRows(paths, i => archived ? undefined : `picture:${o.key}:${start + i}`);
  let choices = archived ? { options: c.options, pick: c.pick } : currentChoices(c);
  const choicesFromCard = choices.options === c.options;
  const optionRows = () => {
    const labelW = Math.min(16, Math.max(1, ...choices.options.map(x => width(x.label))));
    choices.options.forEach((opt, i) => {
      const chosen = !archived && o.ui.pick === i;
      const agents = choices.pick?.label === opt.label;
      para(
        [
          [chosen ? "▸ " : "  ", { fg: palette.magenta, bold: true }],
          [`${i + 1}  `, { fg: palette.dim }],
          [opt.label.padEnd(labelW - (width(opt.label) - opt.label.length)) + "  ", { fg: chosen ? palette.magenta : palette.violet, bold: true }],
          [opt.line, { fg: palette.fg, bold: chosen }],
          [agents ? "   (agent's pick)" : "", { fg: palette.warm }],
        ],
        5 + labelW + 2,
        archived ? undefined : `option:${i}`,
      );
      if (agents && choices.pick?.why) para([[" ".repeat(5 + labelW + 2) + "why: " + choices.pick.why, { fg: palette.dim }]], 5 + labelW + 7);
    });
  };

  // The question, its options and pictures.
  if (c.origin === "agent") {
    blank();
    if (archived && c.kind === "report") drawMarkdown(c.question);
    else if (c.kind === "report") {
      // A report shows all of its text: its first line as the title, the rest as written.
      const [first, ...rest] = sendable(c.question).split("\n");
      para([[first, { fg: palette.fg, bold: true }]]);
      if (rest.length) drawMarkdown(rest.join("\n"));
    } else para(questionSegs(c.question));
    // A new topic the agent offers: one line under its text, before its options and the back-and-forth.
    if (c.offer) {
      blank();
      add(offerSegs(c.offer, inner));
    }
    if (choicesFromCard && choices.options.length) {
      blank();
      optionRows();
    }
    if (c.pictures.length) {
      blank();
      pictures(c.pictures, 0);
    }
  }

  // The back-and-forth.
  const msgs = [...c.messages];
  const lines: { m: Message; text: string }[] = [];
  if (c.origin === "owner") {
    // The owner's first words are the question; a first message that repeats them is the record of their send.
    const first = msgs[0];
    if (first && first.from === "owner" && first.text === c.question) lines.push({ m: msgs.shift()!, text: c.question });
    else lines.push({ m: { at: c.created, from: "owner", text: c.question }, text: c.question });
  }
  if (archived && c.answer && !c.messages.some(m => m.text === c.answer) && !(c.origin === "owner" && c.question === c.answer)) {
    msgs.push({ from: "owner", at: c.answered_at ?? c.created, text: c.answer });
  }
  // Proposals Whistle made itself (`/new`, a new thread on a topic no agent is on) are a dispatcher message with no
  // words and no model: no model said anything, so it has no line; its proposals are drawn below.
  for (const m of msgs) if (!(m.from === "dispatcher" && !m.text && !m.model)) lines.push({ m, text: m.text });
  if (lines.length) blank();
  const hasDisp = lines.some(l => l.m.from === "dispatcher");
  const lw = Math.max(0, Math.min(hasDisp ? 12 : 7, inner - 2));
  let pic = c.pictures.length;
  lines.forEach(({ m, text }, i) => {
    if (i > 0 && (m.from === "dispatcher" || lines[i - 1].m.from === "dispatcher")) blank();
    const extra: string[] = [];
    if (m.from === "owner" && m.sent_to) extra.push(`sent to ${m.sent_to}`);
    if (m.from === "owner" && m.reached === false && c.origin === "agent" && m.sent_to !== undefined) extra.push("did not reach it");
    if (m.from === "owner" && m.wants_reply) extra.push("reply wanted");
    const textRows = m.from === "agent" || m.from === "dispatcher"
      ? markdownRows(markdown(text), inner - lw)
      : wrap(text, inner - lw).map((t): Seg[] => [[t, { fg: m.from === "note" ? palette.dim : palette.fg }]]);
    if (!textRows.length) textRows.push([]); // An empty fenced block still has a speaker.
    const sub = m.from === "dispatcher" ? shortModel(m.model, m.effort) : "";
    textRows.forEach((segs, j) => {
      const lab = j === 0 ? label(m) : j === 1 ? sub : "";
      add([
        [pad(lab, lw), { fg: j === 0 ? labelColor[m.from] : palette.faint, bold: j === 0 }],
        ...segs,
      ]);
    });
    if (textRows.length === 1 && sub) add([[pad(sub, lw), { fg: palette.faint }]]);
    if (extra.length) para([[" ".repeat(lw) + extra.join(" · "), { fg: palette.faint }]], lw);
    // A card the owner opened: its own pictures came with its first words.
    if (i === 0 && c.origin === "owner" && c.pictures.length) pictures(c.pictures, 0);
    if (archived && m.options?.length) {
      choices = { options: m.options, pick: m.pick ?? null };
      optionRows();
    }
    if (m.pictures?.length) {
      pictures(m.pictures, pic);
      pic += m.pictures.length;
    }
  });
  if (!choicesFromCard && choices.options.length) {
    blank();
    optionRows();
  }
  if (!archived && c.turn === "agent" && c.party === "thread") {
    const live = o.wait ?? null;
    para([["waiting for its reply", { fg: palette.faint }], ...(live ? ([[" · ", { fg: palette.faint }], [liveText(live, now), { fg: toneColor(live) }]] as Seg[]) : [])]);
  }
}

/** Clip each side before padding, so a long question leaves room for the age and turn. */
function topicRow(left: Seg[], right: string, cells: number, selected = false): Seg[] {
  const bg = selected ? palette.selBg : palette.bg;
  const tail = truncate(printable(right), Math.floor(cells * 0.6));
  let remaining = Math.max(0, cells - width(tail) - 1);
  const segs: Seg[] = [];
  for (const [text, style] of left) {
    const shown = truncate(printable(text), remaining);
    segs.push([shown, { ...style, bg }]);
    remaining -= width(shown);
  }
  segs.push([" ".repeat(remaining + 1), { bg }], [tail, { fg: palette.dim, bg }]);
  return segs;
}

/** Returns where the cursor goes while the title is typed. */
function drawTopic(out: ReturnType<typeof rowWriter>, o: OpenCard, topic: NonNullable<OpenCard["topic"]>, inner: number, now: number): CardRows["cursor"] {
  const { add, para, blank } = out;
  const dim = { fg: palette.dim };
  const status = [topic.liveCount > 1 && `${topic.liveCount} sessions`, o.model, topic.state].filter(Boolean).join(" · ");
  let cursor: CardRows["cursor"] = null;
  if (o.naming) {
    // The title becomes an input: "name ›" and the title as typed, wrapped, the cursor in it.
    const prompt = "name › ";
    const pw = width(prompt);
    o.naming.width = Math.max(4, inner - pw - 1);
    const lay = o.naming.layout();
    cursor = { row: out.rows.length + lay.cursor.row, x: pw + lay.cursor.x };
    lay.rows.forEach((r, i) => add([[i === 0 ? prompt : " ".repeat(pw), { fg: palette.warm, bold: true }], [r, { bold: true }]]));
  } else add(topicRow([[topic.title, { bold: true }]], status, inner));
  if (o.summary?.about) para([[o.summary.about, dim]]);
  if (topic.history.length || topic.cards.length) blank();
  // Words you sent have no kind of their own.
  const kindOf = (card: Card) => card.kind ?? (card.origin === "owner" ? "you sent" : "message");
  const item = (key: string, left: Seg[], right = "") =>
    add(topicRow(left, right, inner, topic.reading.selected === key), "topic-line:" + key);
  if (topic.history.length > 5) {
    item("earlier", [[(topic.reading.earlier ? "▾ " : "▸ ") + (topic.history.length - 5) + " earlier", dim]]);
  }
  for (const entry of topic.reading.earlier ? topic.history : topic.history.slice(-5)) {
    const age = ageOf(now, entry.at);
    if ("event" in entry) {
      // A link to another topic is a line Enter or a click opens; one whose other side is gone is plain.
      if (entry.link) item(entry.key, [["→ " + entry.event, { fg: palette.cyan }]], age);
      else add(topicRow([["  " + entry.event, dim]], age, inner));
      continue;
    }
    const card = entry.card;
    // What closed it: your answer to its question, or its reply to words you sent.
    const own = card.origin === "owner";
    const said = own ? card.messages.findLast(m => m.from === "agent")?.text : card.messages.findLast(m => m.from === "owner")?.text ?? card.answer;
    const kind = pad(kindOf(card), 10);
    const prefix = `${card.withdrawn_at ? "withdrawn" : "✓"} ${kind} `;
    const room = inner - width(prefix) - width(age) - 1;
    const snippet = said ? truncate(`   ${own ? "agent" : "you"}: ` + printable(said).trim(), Math.max(0, Math.floor(room / 2))) : "";
    const question = truncate(printable(headline(card)), Math.max(1, room - width(snippet)));
    item(entry.key, [[prefix + question, dim], [snippet, { fg: own ? palette.cyan : palette.warm }]], age);
    if (topic.reading.expanded.has(entry.key)) {
      if (card.blocks) para([["blocks: " + card.blocks, dim]]);
      drawCardText(out, card, o, inner, now, true);
      blank();
    }
  }
  for (const card of topic.cards) {
    const kind = kindOf(card);
    const color = card.ships_unless ? palette.dim : kindColor[kind] ?? palette.fg;
    const pick = card.options.find(opt => opt.label === card.pick?.label);
    const turn = card.ships_unless ? `shipped ${card.pick?.label ?? ""}${pick?.line ? ": " + pick.line : ""}`
      : [card.priority === "high" && "HIGH", card.turn === "owner" ? "yours" : topic.stateOf(card)].filter(Boolean).join(" · ");
    const left: Seg[] = [
      ["● ", { fg: card.priority === "high" && !card.ships_unless ? palette.magenta : color }],
      [pad(kind, 10) + " ", { fg: color }],
      [headline(card), { fg: card.ships_unless ? palette.dim : palette.fg }],
    ];
    item("card:" + card.id, left, turn + " · " + ageOf(now, card.created));
  }
  return cursor;
}

/** `clip`: in an open topic, the most rows of the session's last message to show (its end). */
function cardRows(o: OpenCard, inner: number, now: number, clip?: number, briefRows = BRIEF_ROWS): CardRows {
  let message: number | undefined;
  let briefDrawn = 0;
  /** Where the cursor goes while the open topic's title is typed. */
  let naming: CardRows["cursor"] = null;
  const out = rowWriter(inner);
  const { rows, add, blank, para, drawMarkdown, pictureRows } = out;
  const c = o.card;
  const u = o.ui;
  // The head.
  if (o.topic) {
    const summary = o.summary;
    naming = drawTopic(out, o, o.topic, inner, now);
    blank();
    if (!o.thread) {
      // No session is on it: the input stays, and Enter there proposes a new thread on the topic.
      para([[o.topic.starting ? "a thread was started on this topic a moment ago: it shows here once it is running" : "no agent is on this topic: its sessions are gone", { fg: palette.dim }]]);
    } else if (o.lastMessage) {
      // The age is the transcript's, which a working thread keeps writing: it says nothing about the message then.
      const age = o.thread && o.thread.status !== "working" ? ` · ${ago(now - o.lastMessage.mtimeMs)} ago` : "";
      para([[`its last message${age}`, { fg: palette.cyan }]]);
      const text = markdownRows(markdown(o.lastMessage.text), inner);
      message = text.length;
      if (clip !== undefined && text.length > clip) {
        const above = text.length - clip;
        add([[`↑ ${above} more line${above === 1 ? "" : "s"} of it · PgUp or a click shows them`, { fg: palette.faint }]], "topic-message");
        for (const r of text.slice(-clip)) add(r);
      } else for (const r of text) add(r);
    } else if (o.lastMessage === undefined && o.thread?.transcript) {
      para([["reading its last message…", { fg: palette.dim }]]);
    } else {
      const line = summary?.needs.line || summary?.inflight;
      if (line && line !== summary?.about) para([[line, { fg: palette.violet }]]);
      para([["its last message cannot be shown here", { fg: palette.dim }]]);
    }
    if (o.thread?.needsInput) {
      blank();
      para([["stopped at a prompt · Tab goes to the thread to answer it", { fg: palette.warm }]]);
    }
  } else if (c && (c.party === "dispatcher" || !c.from)) {
    para([["you asked", { fg: palette.warm, bold: true }], [` · ${ageOf(now, c.created)}`, { fg: palette.dim }]]);
    // Asked with Ctrl+O in an agent's card: which card the words are about.
    if (o.about?.line) para([["about the card ", { fg: palette.faint }], [`"${truncate(printable(o.about.line), Math.max(8, inner - 40))}"`, { fg: palette.dim }],
      ...(o.about.place ? [[` · ${truncate(printable(o.about.place), 30)}`, { fg: palette.faint }] as Seg] : [])]);
    else if (o.about) para([["about a card that is gone", { fg: palette.faint }]]);
  } else if (c?.from) {
    const head: Seg[] = [];
    if (c.origin === "owner") head.push(["you", { fg: palette.warm, bold: true }], [" · to", { fg: palette.dim }]);
    else head.push([c.priority.toUpperCase(), { fg: prioColor(c.priority), bold: true }], [" · ", { fg: palette.faint }], [c.kind ?? "", { fg: kindColor[c.kind ?? ""] ?? palette.dim }]);
    if (o.showPlace || c.origin === "owner") head.push([` · ${o.thread?.title || c.from.title || "its thread"}`, { fg: palette.dim }]);
    head.push([` · ${ageOf(now, c.created)}`, { fg: palette.dim }]);
    if (o.threadState === "gone") head.push([" · thread gone", { fg: palette.warm, bold: true }]);
    if (c.blocks) head.push([" · blocks: ", { fg: palette.magenta }], [c.blocks, { fg: palette.fg }]);
    para(head, 2);
    if (c.objected_at && c.pick) para([[`you objected to what it shipped (${c.pick.label}); your words go as an objection`, { fg: palette.warm }]]);
  }

  const choices = c ? currentChoices(c) : { options: [], pick: null };
  if (c) drawCardText(out, c, o, inner, now, false);

  // The dispatcher's proposals.
  if (o.proposals.length) {
    blank();
    o.proposals.forEach((p, i) => {
      const sel = i === u.proposal;
      const segs: Seg[] = [[sel ? "▸ " : "  ", { fg: palette.magenta, bold: true }]];
      if (p.kind === "new_thread") {
        const preset = o.presetFor(i, p);
        segs.push([p.topic?.join ? `Start a thread on ${printable(p.topic.title)}` : p.topic ? `Start a new topic in ${p.workspace.name}` : `Start a thread in ${p.workspace.name}`, { fg: palette.cyan, bold: sel }]);
        segs.push([`  ‹ ${preset?.name ?? "no preset"} ›`, { fg: palette.magenta, bold: sel }]);
      } else if (p.kind === "forward") segs.push([`Send to ${printable(p.title)}`, { fg: palette.fg, bold: sel }]);
      else segs.push([`Reopen "${p.question || p.card}" and send it there`, { fg: palette.fg, bold: sel }]);
      if (p.reason) segs.push([`   ${p.reason}`, { fg: palette.dim }]);
      para(segs, 2, `proposal:${i}`);
      if (sel && p.kind === "new_thread") {
        // What starts, exactly, before anything does.
        const preset = o.presetFor(i, p);
        const what = preset ? `${preset.model}, effort ${preset.effort}${preset.agent === "claude" ? "" : ` (${preset.agent})`}` : "no preset: nothing can start";
        para([["    " + what + (p.workspace.cwd ? ` · in ${p.workspace.cwd}` : ""), { fg: palette.faint }]], 4, `proposal:${i}`);
      }
      // A new topic's title shows on every proposal for one: it is the one thing a model may have written.
      if (p.kind === "new_thread" && p.topic && !p.topic.join) para([["    titled ", { fg: palette.faint }], [printable(p.topic.title), { fg: palette.fg, bold: true }]], 4, `proposal:${i}`);
      if (sel && p.kind === "new_thread" && p.topic) {
        // What the new session is told, written by Whistle: shown for the highlighted proposal, cut when long, and sent
        // whole. The others keep to their own line, so several proposals with briefs do not push each other off the screen.
        if (p.topic.join) para([[`    it joins the topic in ${p.workspace.name}, whose sessions are gone; the topic's open cards become its own`, { fg: palette.faint }]], 4, `proposal:${i}`);
        para([["    the brief it gets:", { fg: palette.faint }]], 4, `proposal:${i}`);
        const brief = p.text.split("\n").flatMap(l => wrap(l, Math.max(1, inner - 6)));
        let shown = brief.length > briefRows ? brief.slice(0, briefRows - 1) : brief;
        // A cut brief does not end on a heading or an empty row.
        if (shown.length < brief.length) while (shown.length > 1 && /(^|:)\s*$/.test(shown[shown.length - 1])) shown = shown.slice(0, -1);
        for (const r of shown) add([["      " + r, { fg: palette.dim }]], `proposal:${i}`);
        const rest = brief.length - shown.length;
        if (rest) add([[truncate(`      … ${rest} more line${rest === 1 ? "" : "s"}, all of it is sent`, inner), { fg: palette.faint }]], `proposal:${i}`);
        briefDrawn += shown.length + (rest ? 1 : 0);
      }
      if (sel && (!p.verbatim || c?.party === "thread") && !(p.kind === "new_thread" && p.topic)) {
        para([["    " + (p.verbatim ? "sends your words: " : "sends the dispatcher's words: "), { fg: palette.faint }], [p.text, { fg: palette.dim }]], 4, `proposal:${i}`);
      }
      const n = sel && c ? carriedPictures(c, p).length : 0;
      if (n) para([[`    and your ${n === 1 ? "picture" : `${n} pictures`}`, { fg: palette.faint }]], 4, `proposal:${i}`);
    });
  }

  if (o.looking !== null) {
    blank();
    const tail = o.lookingModel ? `  ${o.lookingModel} · Esc cancels` : "  Esc cancels";
    para([[`${spinFrame(now)} ${activityWords(o.activity)}… ${Math.round(o.looking / 1000)} s`, { fg: palette.cyan, bold: true }], [tail, { fg: palette.dim }]]);
  }

  // The input.
  blank();
  let cursor: CardRows["cursor"] = null;
  const m = u.mode;
  if (m.kind === "confirm") {
    const p = o.proposals[m.index];
    para([["This exact text goes, in the dispatcher's words:", { fg: palette.warm, bold: true }]]);
    if (p) for (const r of wrap(withPictures(p.text, c ? carriedPictures(c, p) : []), inner - 2)) add([["  " + r, { fg: palette.fg }]]);
    blank();
    para([["Enter send it · Esc back", { fg: palette.dim }]]);
    return { rows, cursor, message };
  }
  if (u.pick !== null && choices.options[u.pick]) {
    const opt = choices.options[u.pick];
    para([[`picked ${u.pick + 1}: `, { fg: palette.dim }], [opt.label, { fg: palette.magenta, bold: true }], [opt.line ? ` ${opt.line}` : "", { fg: palette.fg }], ["  (Backspace drops it)", { fg: palette.faint }]], 2);
  }
  // Pictures pasted into the input, not sent yet: directly above it.
  pictureRows(u.pictures, i => `attached:${o.key}:${i}`);
  const prompt = "> ";
  const pw = width(prompt);
  const ed = u.editor;
  ed.width = Math.max(4, inner - pw - 1);
  const recipient = o.topic && o.topic.liveCount > 1 && o.model
    ? `${o.thread?.title || o.thread?.key} · ${o.model}` : o.model || o.thread?.title || o.thread?.key;
  const placeholder = o.topic ? (o.thread ? `write to this topic (goes to ${recipient})`
    : o.topic.starting ? "write here; your words can go to the new thread once it shows" : "write here; Enter proposes a new thread on this topic, no model call") :
    o.threadState === "dispatcher" || o.proposals.length
      ? o.proposals.length
        ? "type to talk to the dispatcher, or Enter takes the highlighted proposal"
        : "type to talk to the dispatcher"
      : o.threadState === "gone"
        ? o.noAgent ? "type your answer; Enter proposes a new thread on this topic with it" : "type your answer; the dispatcher proposes where it goes"
        : choices.options.length
          ? `1–${choices.options.length} picks · or type an answer`
          : c && seenCloses(c)
            ? "type to reply, or Enter to close it as seen"
            : "type an answer";
  if (ed.empty) {
    if (m.kind === "edit") cursor = { row: rows.length, x: pw };
    para([[prompt, { fg: palette.warm, bold: true }], [placeholder, { fg: palette.faint }]], pw);
  } else {
    const lay = ed.layout();
    if (m.kind === "edit") cursor = { row: rows.length + lay.cursor.row, x: pw + lay.cursor.x };
    lay.rows.forEach((r, i) => add([[i === 0 ? prompt : " ".repeat(pw), { fg: palette.warm, bold: true }], [r, { fg: m.kind === "edit" ? palette.fg : palette.dim }]]));
  }
  blank();

  // What happened, and the keys.
  if (m.kind === "sending") para([[`${spinFrame(now)} sending…`, { fg: palette.cyan }]]);
  else if (m.kind === "failed") {
    para([["✗ " + m.outcome.message, { fg: palette.warm, bold: true }]], 2);
    para([[`Esc back to your text · nothing is resent${o.thread ? " · Tab go to the thread" : ""}`, { fg: palette.dim }]]);
    return { rows, cursor, message };
  }
  if (naming) cursor = naming;
  if (u.note) para([[u.note, { fg: palette.violet }]]);
  let hint = hintFor(o, choices.options.length);
  if (o.fromTopic) hint = hint.replace("back to the list", "back to the topic");
  if (o.back) hint = hint.replace("back to the list", `back to the ${o.back}`);
  if (o.topic && o.thread && (!ed.empty || u.pictures.length) && !commandHint(o)) hint = `to ${recipient} · ${hint}`;
  para([[hint + (o.ui.pictures.length ? " · Backspace on an empty line removes a picture" : ""), { fg: palette.dim }]]);
  return { rows, cursor, message, brief: briefDrawn };
}

/** Rows of a new topic's brief shown on its proposal, at most and (on a short screen) at least; the rest is sent, not drawn. */
const BRIEF_ROWS = 24;
const BRIEF_ROWS_MIN = 6;

/** What Enter does with `/new` or `//new` in an agent's card or an open topic's input; null for anything else. */
function commandHint(o: OpenCard): string | null {
  const command = cardCommand(o.ui.editor.text);
  if (!command) return null;
  if ("name" in command && command.name === "merge")
    return o.topic ? "Enter twice merges · edit or Esc cancels confirmation" : "open a topic to merge it";
  if ("name" in command && command.name === "move")
    return o.topic ? "open a card to move it" : o.card?.party === "dispatcher" ? "a card of yours to the dispatcher cannot be moved" : "Enter moves this card to the named topic";
  if (!o.topic && (!o.card || o.card.party !== "thread" || o.proposals.length)) return null;
  if (o.topic && !o.thread)
    return "literal" in command
      ? `Enter proposes a new thread on this topic, with "${truncate(printable(command.literal.split("\n")[0]), 24)}" as your words, the first slash taken off`
      : "no agent is on this topic, so /new has no last message to start a new topic from · Enter without /new proposes a new thread on this topic";
  if ("literal" in command) return `Enter sends "${truncate(printable(command.literal.split("\n")[0]), 24)}" to the agent, the first slash taken off · it is not Whistle's ${command.literal.split(/\s/)[0]}`;
  const { preset } = newThreadArgs(command.args, o.presets);
  if (!o.topic && o.card && o.card.origin === "agent" && untakenOffer(o.card))
    return `Enter proposes the new topic this card offers, on ${preset?.name ?? "no preset"}, your words going with it, for you to confirm · nothing is sent to the agent · ← → on the proposal change the preset`;
  const from = o.topic ? "this topic's last message" : "this card";
  return `Enter proposes a new topic from ${from} on ${preset?.name ?? "no preset"}, for you to confirm · nothing is sent to the agent · ← → on the proposal change the preset`;
}

function hintFor(o: OpenCard, options: number): string {
  const u = o.ui;
  const p = o.proposals[u.proposal];
  if (o.topic && o.naming) return NAMING_HINT;
  const command = commandHint(o);
  if (command) return command;
  if (o.topic && !o.thread && o.topic.starting) {
    // A thread was started on it and is not seen yet: nothing more is proposed meanwhile.
    const lines = o.topic.history.length || o.topic.cards.length;
    return (lines && u.editor.empty && !u.pictures.length ? "↑ ↓ choose · Enter open · " : "") + "the new thread shows here in a moment · Ctrl+N name · Esc back to the list";
  }
  if (o.topic && !o.thread) {
    // No agent is on it: what you write goes in the brief of a new thread on it, and nothing starts before Enter on the proposal.
    if (!u.editor.empty || u.pictures.length) return "Enter proposes a new thread on this topic, your words in its brief · nothing starts until Enter on the proposal · Ctrl+J new line · Esc back to the list";
    const lines = o.topic.history.length || o.topic.cards.length;
    return (lines ? "↑ ↓ choose · Enter open · type, then Enter proposes a new thread on this topic" : "Enter proposes a new thread on this topic · type to give it your words")
      + " · Ctrl+N name · Ctrl+D close the topic · Esc back to the list";
  }
  if (o.topic && u.editor.empty && !u.pictures.length)
    return (o.topic.history.length || o.topic.cards.length ? "↑ ↓ choose · Enter open · " : "") + "type to write · Tab go to the thread · Ctrl+N name · Ctrl+D close the topic · Esc back to the list";
  if (!o.card) return "Enter send and close · Alt+Enter or Ctrl+S send and keep open, a reply wanted · Tab go to the thread · Ctrl+J new line · Esc back to the list";
  // Words typed on a card with proposals go to the dispatcher: Enter takes a proposal only with the input empty.
  if (o.proposals.length && (!u.editor.empty || u.pictures.length))
    return "Enter send your words to the dispatcher · Ctrl+J new line · with the input empty, Enter takes the highlighted proposal · Esc back to the list";
  if (o.proposals.length) {
    const verb = !p ? "" : p.kind === "forward" ? "send it there" : p.kind === "reopen" ? "reopen it and send" : "start it";
    const presets = p?.kind === "new_thread" ? ` · ← → preset: ${o.presets.presets.map(x => x.name).join(", ")}` : "";
    // Proposals Whistle made itself (`/new`, a new thread on a topic no agent is on): the dispatcher was not asked yet.
    const asked = o.card.messages.some(m => m.from === "dispatcher" && !!m.model);
    return `Enter ${verb}${presets} · ↑ ↓ choose · Ctrl+O ${asked ? "ask again" : "ask the dispatcher"} on ${o.escalate} · Ctrl+D close · Esc back to the list`;
  }
  if (o.threadState === "dispatcher")
    return `Enter send to the dispatcher · Ctrl+J new line · Ctrl+O ask again on ${o.escalate} · Ctrl+D close · Esc back to the list`;
  // An offer of a new topic not taken yet: Ctrl+T takes it (what is typed goes with it as your words).
  const offer = o.card.origin === "agent" && untakenOffer(o.card) ? " · Ctrl+T start it as a new topic" : "";
  // Your words to the dispatcher about this card, sent nowhere else: they become a card of yours.
  const ask = " · Ctrl+O ask the dispatcher about this card";
  // A report with nothing typed: Enter closes it as seen, and sends nothing.
  if (seenCloses(o.card) && u.editor.empty && !u.pictures.length)
    return `Enter seen, close${offer} · type to reply, or type and Ctrl+O to ask the dispatcher about it${o.threadState === "gone" ? "" : " · Tab go to the thread"} · Esc back to the list`;
  if (o.threadState === "gone") return o.noAgent
    ? `the thread is gone and no agent is on its topic: Enter proposes a new thread on the topic with your answer, then Ctrl+O there asks the dispatcher${offer} · Ctrl+D close · Esc back to the list`
    : `the thread is gone: Enter asks the dispatcher where your answer should go${offer}${ask} · Ctrl+D close · Esc back to the list`;
  const pick = options ? "digit pick · " : "";
  // Ctrl+D is named only where it works: not on a question its thread still waits on.
  const close = closable(o.card, true) ? " · Ctrl+D close, nothing sent" : "";
  return `${pick}Enter send and resolve${offer} · Alt+Enter or Ctrl+S send and keep open${ask} · Ctrl+J new line · Tab go to the thread${close} · Esc back to the list`;
}

/** The open card in its box, at most `maxH` lines; a taller card scrolls inside itself, newest part showing. */
function cardBox(o: OpenCard, w: number, maxH: number, now: number): BodyLine[] {
  const margin = Math.min(3, Math.max(0, w - 3));
  const edge = Math.min(2, Math.max(0, w - margin - 1));
  const inner = w - margin - edge;
  const room = Math.max(1, maxH - 2);
  let drawn = cardRows(o, inner, now);
  const topic = o.topic;
  if (topic?.cards.length && !topic.reading.fullMessage && drawn.message && drawn.rows.length > room) {
    // A long last message would push the cards that wait off the screen: show its end, and say how much is above.
    const keep = Math.max(3, room - (drawn.rows.length - drawn.message) - 1);
    if (keep < drawn.message) drawn = cardRows(o, inner, now, keep);
  }
  if (drawn.brief && drawn.rows.length > room) {
    // A long brief would push the proposal's own lines (what starts, where, on which preset) off the screen:
    // its first rows are shown, as many as fit. They hold where it came from and your words.
    const keep = Math.max(BRIEF_ROWS_MIN, drawn.brief - (drawn.rows.length - room));
    if (keep < drawn.brief) drawn = cardRows(o, inner, now, undefined, keep);
  }
  const { rows, cursor } = drawn;
  let start = 0,
    end = rows.length;
  let above = false,
    below = false;
  if (rows.length > room) {
    const win = Math.max(1, room - 2);
    const maxScroll = rows.length - win;
    if (o.topic?.reading.showInput && cursor) {
      // On a short screen the hint alone can fill the last page.
      o.ui.scroll = Math.max(0, maxScroll - cursor.row);
    }
    if (o.topic?.reading.reveal) {
      const selected = rows.findIndex(r => r.hit === "topic-line:" + o.topic!.reading.selected);
      if (selected >= 0) {
        const start = maxScroll - Math.min(o.ui.scroll, maxScroll);
        if (selected < start) o.ui.scroll = maxScroll - selected;
        if (selected >= start + win) o.ui.scroll = rows.length - selected - 1;
      }
    }
    if (!o.topic && o.proposals.length) {
      // A card with proposals that is taller than the screen: the highlighted proposal's own line (what would be
      // sent or started, and where) is brought into view, and the input once you type. Only when that changes:
      // in between, PgUp and PgDn scroll as you like.
      const own = rows.findIndex(r => r.hit === `proposal:${o.ui.proposal}`);
      const typing = !o.ui.editor.empty || o.ui.pictures.length > 0;
      const want = typing || own < 0 ? "input" : `${o.ui.proposal}@${own}`;
      if (o.ui.shown !== want) {
        o.ui.shown = want;
        const first = maxScroll - Math.min(o.ui.scroll, maxScroll);
        if (want === "input") o.ui.scroll = 0;
        else if (own < first) o.ui.scroll = maxScroll - own;
        else if (own >= first + win) o.ui.scroll = rows.length - own - 1;
      }
    }
    const scroll = Math.min(o.ui.scroll, maxScroll);
    o.ui.scroll = scroll;
    start = rows.length - win - scroll;
    end = start + win;
    above = start > 0;
    below = end < rows.length;
  } else {
    o.ui.scroll = 0;
    delete o.ui.shown;
  }
  if (o.topic) o.topic.reading.reveal = false;
  const border = palette.indigo;
  const out: BodyLine[] = [];
  const key = o.key;
  out.push({ text: line([[" ┌" + "─".repeat(Math.max(0, w - 3)) + "┐", { fg: border }]], w), key });
  const framed = (segs: Seg[], hit?: string, cursorX?: number, text = true) => {
    const body = line(segs, inner);
    out.push({
      text: line([[" │ ", { fg: border }]], margin).replace(/\x1b\[0m$/, "") + body.replace(/\x1b\[0m$/, "") + line([[" │", { fg: border }]], edge),
      key,
      hits: hit ? [{ x0: 0, x1: w, key: hit }] : [{ x0: 0, x1: w, key: `in:${key}` }],
      cursorX: cursorX === undefined ? undefined : Math.min(w - 1, margin + cursorX),
      ...(text ? { inner: [margin, margin + inner] as [number, number] } : {}),
    });
  };
  if (above) framed([[`↑ ${start} more line${start === 1 ? "" : "s"} above · PgUp`, { fg: palette.faint }]], undefined, undefined, false);
  for (let i = start; i < end; i++) framed(rows[i].segs, rows[i].hit, cursor && cursor.row === i ? cursor.x : undefined);
  if (below) framed([[`↓ ${rows.length - end} more below · PgDn`, { fg: palette.faint }]], undefined, undefined, false);
  out.push({ text: line([[" └" + "─".repeat(Math.max(0, w - 3)) + "┘", { fg: border }]], w), key });
  return out;
}

// ---- the whole screen ----

function renderHelp(w: number, h: number, offset: number): Frame {
  const content: string[] = [];
  const add = (text: string, heading = false) => {
    for (const r of wrapSegs([[" " + text, { fg: heading ? palette.magenta : palette.fg, bold: heading }]], w, 3)) content.push(line(r, w));
  };
  add("Commands", true);
  for (const c of commands) add("/" + c.name + (c.args ? " " + c.args : "") + "   " + c.description);
  for (const text of keyHelp) add(text, !text.includes(" "));
  const room = Math.max(1, h - 2);
  const scroll = Math.min(offset, Math.max(0, content.length - room));
  const lines = [line([[" Whistle help", { fg: palette.magenta, bold: true }]], w), ...content.slice(scroll, scroll + room)];
  while (lines.length < h - 1) lines.push(line([], w));
  lines.push(line([[" ↑ ↓ or PgUp PgDn scroll · Esc back", { fg: palette.dim }]], w));
  return { lines, hits: new Map(), cursor: null, card: null, scroll };
}

export function render(v: View, w: number, h: number): Frame {
  if (v.helpScroll != null) return renderHelp(w, h, v.helpScroll);
  const lines: string[] = [];
  const hits = new Map<number, Hit[]>();
  let cursor: Frame["cursor"] = null;

  // The header: name, view, sort; the counts at the right, or on a second line when they do not fit.
  const vl = `view: ${v.viewLabel}`,
    sl = `sort: ${v.sortLabel}`;
  const left: Seg[] = [
    [" Whistle", { fg: palette.magenta, bold: true }],
    ["   "],
    [vl, { fg: palette.violet }],
    ["   "],
    [sl, { fg: palette.violet }],
  ];
  const headHits: Hit[] = [
    { x0: 11, x1: 11 + width(vl), key: "head:view" },
    { x0: 14 + width(vl), x1: 14 + width(vl) + width(sl), key: "head:sort" },
  ];
  const counts =
    `${v.counts.open} open` +
    (v.counts.high ? ` · ${v.counts.high} high` : "") +
    (v.counts.oldest !== null ? ` · oldest ${ago(v.now - v.counts.oldest)}` : "") +
    " ";
  const lw = segsWidth(left);
  if (lw + width(counts) + 2 <= w) {
    lines.push(line([...left, [" ".repeat(w - lw - width(counts))], [counts, { fg: palette.dim }]], w));
    hits.set(0, headHits);
  } else {
    for (const r of wrapSegs(left, w, 1)) {
      if (!hits.size) hits.set(lines.length, headHits);
      lines.push(line(r, w));
    }
    lines.push(line([[" " + counts, { fg: palette.dim }]], w));
  }
  const rule = line([["─".repeat(w), { fg: palette.faint }]], w);
  lines.push(rule);
  const top = lines.length;

  // The bottom: the new card's line (it grows), the @ matches, the hints and the status.
  const bot: { text: string; hit?: string; cursorX?: number }[] = [];
  bot.push({ text: rule });
  if (!v.open?.topic) {
    const b = v.bottom;
    if (v.naming) {
      // A topic's title, typed from the list, in place of the bottom line.
      const prompt = " name the topic › ";
      const pw = width(prompt);
      v.naming.width = Math.max(4, w - pw - 1);
      const lay = v.naming.layout();
      lay.rows.forEach((r, i) => bot.push({
        text: line([[i === 0 ? prompt : " ".repeat(pw), { fg: palette.warm, bold: true }], [r, { fg: palette.fg, bold: true }]], w),
        cursorX: i === lay.cursor.row ? pw + lay.cursor.x : undefined,
      }));
    } else {
      if (b.commands?.length) {
        const selected = b.commandMatch ?? 0;
        const count = Math.max(1, Math.min(6, Math.floor(h / 3)));
        const first = Math.max(0, selected - count + 1);
        b.commands.slice(first, first + count).forEach((item, i) => {
          const sel = first + i === selected;
          const bg = sel ? palette.selBg : palette.bg;
          bot.push({ text: row([[sel ? " ▸ " : "   ", { fg: palette.magenta, bg }], [item.label, { fg: palette.fg, bold: sel, bg }],
            ["   " + item.description, { fg: palette.dim, bg }]], [], w, bg) });
        });
      }
      if (b.matches.length) {
        b.matches.slice(0, 4).forEach((t, i) => {
          const sel = i === b.match;
          const bg = sel ? palette.selBg : palette.bg;
          const where = [t.workspace, t.lead ? threadState(t.lead) : "no agent on it"].filter(Boolean).join(" · ");
          bot.push({
            text: row([[sel ? " ▸ " : "   ", { fg: palette.magenta, bg }], [t.title, { fg: palette.fg, bold: sel, bg }], [`  ${where}`, { fg: palette.dim, bg }]], [], w, bg),
          });
        });
        if (b.matches.length > 4) bot.push({ text: line([[`   … ${b.matches.length - 4} more; type more of the title`, { fg: palette.faint }]], w) });
      }
      // Pictures pasted into the bottom line, not sent yet: directly above it, drawn as a card's are.
      (b.pictures ?? []).forEach((p, i) => {
        for (const r of wrapSegs([["   picture ", { fg: palette.dim }], [p, { fg: palette.cyan }]], w, 11)) bot.push({ text: line(r, w), hit: `attached:bottom:${i}` });
      });
      const prompt = " + ";
      const pw = width(prompt);
      b.editor.width = Math.max(4, w - pw - 1);
      if (b.editor.empty) {
        bot.push({
          text: line([[prompt, { fg: b.focused ? palette.magenta : palette.faint, bold: true }], [w >= 72 ? "type to ask a question, send to a topic (@name), or start one" : w >= 44 ? "type to ask, @name a topic, or start one" : "type to ask", { fg: palette.faint }]], w),
          hit: "bottom",
          cursorX: b.focused ? pw : undefined,
        });
      } else {
        const lay = b.editor.layout();
        const maxRows = Math.max(1, Math.floor(h / 4));
        const first = Math.max(0, Math.min(lay.cursor.row - maxRows + 1, lay.rows.length - maxRows));
        lay.rows.slice(first, first + maxRows).forEach((r, i) => {
          const ri = first + i;
          bot.push({
            text: line([[ri === 0 ? prompt : " ".repeat(pw), { fg: b.focused ? palette.magenta : palette.faint, bold: true }], [r, { fg: b.focused ? palette.fg : palette.dim }]], w),
            hit: "bottom",
            cursorX: b.focused && ri === lay.cursor.row ? pw + lay.cursor.x : undefined,
          });
        });
        if (b.addressed && !b.matches.length) bot.push({ text: line([["   no topic's title matches", { fg: palette.warm }]], w) });
      }
    }
    bot.push({ text: rule });
    for (const r of wrapSegs([[" " + v.hint, { fg: palette.dim }]], w, 1)) bot.push({ text: line(r, w) });
  }
  const status = (v.connected ? "" : "not connected to Corgi · ") + v.status;
  for (const r of wrapSegs([[" " + status, { fg: v.connected ? palette.dim : palette.warm }]], w, 1)) bot.push({ text: line(r, w) });

  const room = Math.max(3, h - top - bot.length);

  // The body.
  const body: BodyLine[] = [];
  const folds: Record<string, boolean> = {};
  if (v.open?.topic || v.open?.fromTopic) body.push(...cardBox(v.open, w, room, v.now));
  else for (const e of v.entries) {
    switch (e.t) {
      case "gap":
        body.push({ text: line([], w), key: null });
        break;
      case "empty":
        body.push({ text: line([["   " + e.text, { fg: palette.faint }]], w), key: null });
        break;
      case "group":
        // A header that is not a stop of its own still opens its topic on a click.
        body.push({ text: groupLine(e, v, w), key: e.key, ...(!e.key && e.thread ? { hits: [{ x0: 0, x1: w, key: `thread:${e.thread.key}` }] } : {}) });
        break;
      case "card":
        if (v.open?.key === e.key) body.push(...cardBox(v.open, w, room, v.now));
        else body.push({ text: cardLine(e, v, w), key: e.key });
        break;
      case "lastmsg": {
        const sel = v.selected === e.key;
        const bg = sel ? palette.selBg : palette.bg;
        body.push({
          text: row(
            [[sel ? " ▌ " : "   ", { fg: palette.magenta, bg }], ["its last message   ", { fg: palette.dim, bg }], [e.text || "(no summary yet)", { fg: palette.violet, bg }]],
            [[(e.since !== null ? ago(v.now - e.since) : "") + " ", { fg: palette.dim, bg }]],
            w,
            bg,
          ),
          key: e.key,
        });
        break;
      }
      case "folds":
        for (const it of e.items) folds[it.key] = false;
        body.push(...foldsLine(e, v, w, foldState(v.entries)));
        break;
      case "shipped": {
        const sel = v.selected === e.key;
        const bg = sel ? palette.selBg : palette.bg;
        const c = e.card;
        const pick = c.pick ? c.options.find(o => o.label === c.pick!.label) : undefined;
        body.push({
          text: row(
            [
              [sel ? " ▌ " : "   ", { fg: palette.cyan, bg }],
              [pad(c.kind ?? "", 8), { fg: kindColor[c.kind ?? ""] ?? palette.dim, bg }],
              [(c.from?.title ?? "") + " · ", { fg: palette.dim, bg }],
              [c.question, { fg: palette.fg, bg }],
              [`  → ${c.pick?.label ?? ""}${pick?.line ? ": " + pick.line : ""}`, { fg: palette.cyan, bg }],
            ],
            [[ageOf(v.now, c.created) + " ", { fg: palette.dim, bg }]],
            w,
            bg,
          ),
          key: e.key,
        });
        break;
      }
      case "other":
      case "pinned":
        body.push({ text: threadRow(e, v, w), key: e.key });
        break;
      case "sent":
        body.push({ text: sentRow(e, v, w), key: e.key });
        break;
      case "heading":
        body.push({ text: line([[" " + e.text, { fg: palette.dim }]], w), key: null });
        break;
    }
  }

  // Scroll: keep the focus in view unless the owner scrolled by hand.
  const focusKey = v.open?.key ?? v.selected;
  let scroll = v.scroll;
  if (v.follow && focusKey) {
    const first = body.findIndex(l => l.key === focusKey);
    let last = first;
    for (let i = first; i >= 0 && i < body.length && body[i].key === focusKey; i++) last = i;
    // On an opened fold, show the rows it opened: as many of the lines under it as fit.
    if (first >= 0 && focusKey.startsWith("fold:") && foldState(v.entries)[focusKey]) last = Math.min(body.length - 1, first + room - 1);
    if (first >= 0) {
      // Show the line above the card too (its thread), when it fits.
      const want = first > 0 && body[first - 1].key !== null && last - first + 2 <= room ? first - 1 : first;
      if (want < scroll) scroll = want;
      if (last >= scroll + room) scroll = Math.max(want > first ? first : want, last - room + 1);
      if (last - first + 1 > room) scroll = first;
    }
  }
  scroll = Math.max(0, Math.min(scroll, Math.max(0, body.length - room)));
  let cardRange: Frame["card"] = null;
  let cardText = null as Frame["cardText"];
  for (let i = 0; i < room; i++) {
    const l = body[scroll + i];
    const y = lines.length;
    if (l) {
      if (l.hits) hits.set(y, l.hits);
      else if (l.key) hits.set(y, [{ x0: 0, x1: w, key: l.key }]);
      if (l.cursorX !== undefined) cursor = { x: l.cursorX, y };
      if (v.open && l.key === v.open.key) cardRange = cardRange ? { y0: cardRange.y0, y1: y } : { y0: y, y1: y };
      if (v.open && l.key === v.open.key && l.inner) cardText = { y0: cardText?.y0 ?? y, y1: y, x0: l.inner[0], x1: Math.min(w, l.inner[1]) };
    }
    lines.push(l ? l.text : line([], w));
  }
  for (const l of bot) {
    const y = lines.length;
    if (l.hit) hits.set(y, [{ x0: 0, x1: w, key: l.hit }]);
    if (l.cursorX !== undefined && !v.open) cursor = { x: l.cursorX, y };
    lines.push(l.text);
  }
  return { lines: lines.slice(0, h), hits, cursor: cursor && cursor.y < h ? cursor : null, scroll, card: cardRange, cardText };
}

/** Which folds are open, from what the entries list under them. */
function foldState(entries: Entry[]): Record<string, boolean> {
  return {
    "fold:shipped": entries.some(e => e.t === "shipped"),
    "fold:working": entries.some(e => e.t === "other" && (e.thread.status === "working" || e.thread.status === "blocked") && !e.thread.dormant),
    "fold:quiet": entries.some(e => e.t === "other" && !((e.thread.status === "working" || e.thread.status === "blocked") && !e.thread.dormant)),
  };
}

/** Writes only the lines that changed, inside synchronized output. */
export function diff(prev: string[], next: string[], cursor: Frame["cursor"]): string {
  let out = "\x1b[?2026h";
  for (let i = 0; i < next.length; i++) if (prev[i] !== next[i]) out += `\x1b[${i + 1};1H${next[i]}`;
  out += cursor ? `\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25h` : "\x1b[?25l";
  return out + "\x1b[?2026l";
}

export { layout };
