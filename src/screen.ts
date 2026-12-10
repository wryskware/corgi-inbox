//! The screen's keys: a state machine that returns effects, as the router box
//! and the decision box did. It holds what is on screen (which row is
//! selected, which card is open, each card's draft, the view and the sort) and
//! never sends anything itself: `App` runs the effects it returns.
//!
//! The rules it keeps:
//! - Nothing goes to a thread, and no thread starts, without the owner's key:
//!   Enter (or Alt+Enter, Ctrl+S) in a card, or Enter on a dispatcher proposal.
//! - A send in flight takes no second Enter; a failed send keeps the text and
//!   is never sent again by itself.
//! - The open card changes only on the owner's key or after a send: cards that
//!   arrive are lines in the list, and a reply on the open card leaves the draft alone.
import { closable, composeAnswer, currentChoices, PRIORITIES, seenCloses, type Card, type Priority } from "./cards";
import { cardCommand, completions, parseCommand, type Command, type FilterTarget, type GroupCommand } from "./commands";
import { rankCompare, SORTS, waitsOnOwner, type CardView, type Sort } from "./order";
import type { Preset, PresetFile } from "./presets";
import { activeProposals, beforeLastOwner, lastOwnerPictures, lastOwnerWords, standingProposals, type Shown } from "./proposals";
import { FOLD_QUIET, FOLD_SHIPPED, FOLD_WORKING, type Queue } from "./queue";
import { topicLines, type HistoryLine, type TopicContent, type TopicReading } from "./topic_view";
import type { Outcome } from "./send";
import type { Thread } from "./threads";
import type { Key } from "./tui/input";
import { Editor } from "./tui/text";
import { cleanTitle } from "./topics";

type TopicFocus = { kind: "topic"; key: string; reading: TopicReading };
/** `back`: where Esc, and a start, return from a new topic's proposal: the card or topic `/new` was typed in. */
export type Focus = { kind: "list"; key: string | null } | TopicFocus | { kind: "card"; key: string; parent?: TopicFocus; back?: Focus };

export type CardMode =
  | { kind: "edit" }
  | { kind: "sending" }
  | { kind: "failed"; outcome: Extract<Outcome, { ok: false }> }
  /** A proposal whose text is not the owner's own words, shown in full before it goes. */
  | { kind: "confirm"; index: number };

/** What the screen keeps for one card, or for one topic's input. */
export interface CardUi {
  editor: Editor;
  /** The picked option's index among `currentChoices`. */
  pick: number | null;
  /** The option labels the pick was made among; a new set drops the pick. */
  choicesSig: string;
  mode: CardMode;
  /** The highlighted proposal. */
  proposal: number;
  /** A new-thread proposal's preset, as the owner changed it with ← →: proposal index → preset index. */
  presets: Map<number, number>;
  /** Lines scrolled up from the newest part, when the card is taller than the screen. */
  scroll: number;
  /** On a card with proposals that is taller than the screen: what the drawing last brought into view (the
   * highlighted proposal's own line, or the input once you type). It is brought into view again only when that
   * changes, so PgUp and PgDn stay yours in between. Set by the drawing. */
  shown?: string;
  note: string;
  /** Pictures pasted into the input, oldest first; they go with its words. */
  pictures: string[];
}

/** `pictures` on an effect: the pictures that go with the words, left out when there are none. */
export type Effect =
  /** The owner's words to the card's live thread. */
  | { type: "send"; id: string; words: string; wantsReply: boolean; resolve: boolean; pictures?: string[] }
  /** Words from an open topic's input (`source`, its key) to its lead session: a card of yours is filed, then they are sent. */
  | { type: "send-new"; thread: string; source: string; words: string; wantsReply: boolean; resolve: boolean; pictures?: string[] }
  /** The bottom line: file an owner's card and ask the dispatcher. */
  | { type: "ask"; text: string; pictures?: string[] }
  /** Ask the dispatcher on a card. `record`: the words are the owner's new message, stored first.
   * `before`: the card as the dispatcher is to see it (without the words). */
  | { type: "dispatch"; id: string; text: string; record: boolean; escalate: boolean; before: Card | null; pictures?: string[] }
  /** Ctrl+O in an agent's card `id` with words typed: a card of yours with those words, about that card, and the
   * dispatcher asked on it. Nothing goes to the card's agent. */
  | { type: "ask-about"; id: string; text: string; pictures?: string[] }
  | { type: "cancel"; id: string }
  | { type: "carry"; id: string; proposal: Shown; preset: Preset | null }
  | { type: "close"; id: string }
  | { type: "retag"; id: string; priority: Priority }
  | { type: "object"; id: string }
  | { type: "goto"; thread: string }
  /** Pin the thread, or unpin it when it is pinned. */
  | { type: "pin"; thread: string }
  /** Name a topic (by its key, `topic:ID` or `topic:~SESSION`): the title becomes yours. */
  | { type: "rename"; topic: string; title: string }
  /** Close a topic until it has something new. */
  | { type: "close-topic"; topic: string }
  | { type: "picture"; path: string }
  | { type: "command"; command: Command; args: string }
  | { type: "regroup"; command: GroupCommand; args: string }
  /** `/new [PRESET] [WORDS]` in a card or an open topic (`source`, its key): propose a new topic from it. Nothing starts yet.
   * `offer`: Ctrl+T, which takes the card's offer or nothing; `plain`: `args` are your words alone, with no preset in them. */
  | { type: "spawn"; source: string; args: string; pictures?: string[]; offer?: true; plain?: true }
  /** A topic no agent is on (`source`, the topic's key), or an answer on a card whose session is gone in such a topic
   * (`source`, the card's key): propose a new thread on that topic, with `words` in its brief. No model call; nothing starts yet. */
  | { type: "continue"; source: string; words: string; pictures?: string[] }
  | { type: "quit" };

/** What the screen needs to know of the world to take a key. */
export interface World {
  queue: Queue;
  history?: HistoryLine[];
  /** An open card by id. */
  card(id: string): Card | null;
  /** The card's live thread; null when it is gone or not known. */
  threadOf(card: Card): Thread | null;
  /** Whether the threads are known yet. */
  known: boolean;
  threads: Thread[];
  /** Cards whose dispatcher call is running. */
  looking(id: string): boolean;
  presets: PresetFile;
  filters?(): FilterTarget[];
  /** A paste: the kept copies of the pictures it names, a refusal, or null when it is text. Without it every paste is text. */
  attach?(text: string): { pictures: string[] } | { error: string } | null;
  /** Ctrl+V: the kept copies of the clipboard's pictures, or why nothing was attached. Without it Ctrl+V does nothing. */
  clipboard?(): { pictures: string[] } | { error: string };
}

const withPics = (p: readonly string[]) => (p.length ? { pictures: [...p] } : {});

/** The key an older tab saved an unsent card to a thread under, in a /restart file. */
const OLD_DRAFT = "draft:";
export const CARD = "card:";
export const THREAD = "thread:";
export const TOPIC = "topic:";

function topicRow(key: string) {
  return key.startsWith(THREAD) || key.startsWith(TOPIC);
}

const VIEW_NAMES = ["all", "workspace", "topic"] as const;

/** A topic `@name` can point at: the row that opens it, its title as the list shows it, and its live lead session. */
export interface TopicName {
  /** `thread:KEY` for a topic with a live session, else `topic:ID`. */
  row: string;
  title: string;
  /** Null when no agent is on it. */
  lead: Thread | null;
  workspace: string | null;
}

/** The topics an `@name` at the start of the bottom line points at: titles that contain the letters typed,
 * those with a live session first, then titles that start with them, then by title. */
export function atMatches(text: string, topics: () => TopicName[]): { name: string; rest: string; topics: TopicName[] } | null {
  const m = /^@(\S*)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return null;
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const n = squash(m[1]);
  const hits = topics().filter(t => t.title && (!n || squash(t.title).includes(n)));
  const starts = (t: TopicName) => squash(t.title).startsWith(n);
  hits.sort((a, b) => Number(!a.lead) - Number(!b.lead) || Number(!starts(a)) - Number(!starts(b)) || a.title.localeCompare(b.title));
  return { name: m[1], rest: m[2] ?? "", topics: hits };
}

/** Names the set of choices a card shows now, so a pick can be tied to the set it was made among. */
function choicesSig(c: Card): string {
  return currentChoices(c).options.map(o => o.label).join("\u0000");
}

export class Screen {
  focus: Focus = { kind: "list", key: null };
  /** The line at the bottom: typing with no card open goes here. */
  bottom = new Editor();
  /** Pictures pasted into the bottom line. */
  bottomPictures: string[] = [];
  /** The highlighted `@` match. */
  match = 0;
  commandMatch = 0;
  pendingMerge: { source: string; target: string; text: string; editor: Editor } | null = null;
  private dismissed: string | null = null;
  helpScroll: number | null = null;
  /** A topic's title being typed (Ctrl+N): its topic's key, and whether it was started inside the open topic. */
  naming: { key: string; editor: Editor; inTopic: boolean } | null = null;

  commandMenu(w: World) {
    const parsed = parseCommand(this.bottom.text);
    if (this.openKey || !parsed || this.dismissed === this.bottom.text) return null;
    const rows = completions(parsed, w);
    this.commandMatch = Math.max(0, Math.min(this.commandMatch, rows.length - 1));
    return rows;
  }

  view: CardView = { all: true };
  sort: Sort = "thread";
  folds = { shipped: false, working: false, quiet: false };
  note = "";
  /** Lines the list is scrolled by; `follow` keeps the focus in view. */
  scroll = 0;
  follow = true;
  private uis = new Map<string, CardUi>();
  /** Topic inputs brought back by /restart, until the sessions are known (`settleRestored`). */
  private restored = new Set<CardUi>();

  /** The editable text, picks and pictures that belong to this tab. */
  restartDrafts() {
    const cards = [...this.uis].filter(([, u]) => u.mode.kind !== "sending" && (!u.editor.empty || u.pictures.length || u.pick !== null))
      .map(([key, u]) => ({ key, text: u.editor.text, pictures: u.pictures, pick: u.pick, choicesSig: u.choicesSig }));
    return { bottom: this.bottom.text, pictures: this.bottomPictures, cards };
  }

  /** Brings back what `restartDrafts` saved. A file from an older tab may hold an unsent card to a thread
   * (`draft:THREAD`): its words come back in that session's topic, after any words kept there. */
  restoreDrafts(saved: ReturnType<Screen["restartDrafts"]>) {
    this.bottom.set(saved.bottom);
    this.bottomPictures = saved.pictures;
    for (const d of saved.cards) {
      const key = d.key.startsWith(OLD_DRAFT) ? "topic:~" + d.key.slice(OLD_DRAFT.length) : d.key;
      const u = this.ui(key);
      if (key.startsWith(TOPIC)) {
        addWords(u, d.text, d.pictures);
        this.restored.add(u);
        continue;
      }
      u.editor.set(d.text);
      u.pictures = d.pictures;
      u.pick = d.pick;
      u.choicesSig = d.choicesSig;
    }
    this.select(null);
  }

  /** Once the sessions are known (and again with each update): words kept in a topic's input stay there, whether an
   * agent is on it or not, /restart's included. Only words for a topic that has nowhere to be shown (a session that is
   * gone, with no topic file and no card) go to the bottom line, and the status line says so: no row would lead to them. */
  settleRestored(queue: Queue) {
    let moved = 0;
    for (const [key, u] of [...this.uis]) {
      if (!key.startsWith(TOPIC) || u.mode.kind !== "edit") continue;
      const restored = this.restored.has(u);
      // An input that is open stays where it is: you are reading it.
      if (!restored && (this.openKey === key || (u.editor.empty && !u.pictures.length))) continue;
      const topic = queue.topicAt(key);
      if (topic && (topic.lead || topic.topic || topic.cards.length)) continue;
      if (!u.editor.empty || u.pictures.length) {
        this.bottom.set(this.bottom.empty ? u.editor.text : joinWords(this.bottom.text, u.editor.text));
        for (const p of u.pictures) if (!this.bottomPictures.includes(p)) this.bottomPictures.push(p);
        moved++;
      }
      if (this.openKey !== key) this.dropUi(key);
      else {
        u.editor.clear();
        u.pictures = [];
      }
    }
    this.restored.clear();
    if (moved) this.note = `words you had not sent to ${moved === 1 ? "a session that is gone are" : `${moved} sessions that are gone are`} on the bottom line`;
  }

  /** A card's or a topic's screen state, by its key (`card:ID`, `topic:ID` or `topic:~SESSION`). */
  ui(key: string): CardUi {
    let u = this.uis.get(key);
    if (!u) {
      u = { editor: new Editor(), pick: null, choicesSig: "", mode: { kind: "edit" }, proposal: 0, presets: new Map(), scroll: 0, note: "", pictures: [] };
      this.uis.set(key, u);
    }
    return u;
  }
  hasUi(key: string) {
    return this.uis.has(key);
  }
  dropUi(key: string) {
    this.uis.delete(key);
  }
  /** Whether a send is in flight on any card. */
  anySending(): boolean {
    for (const u of this.uis.values()) if (u.mode.kind === "sending") return true;
    return false;
  }

  get openKey(): string | null {
    return this.focus.kind === "list" ? null : this.focus.key;
  }
  get reading() {
    return this.focus.kind === "topic" ? this.focus.reading : null;
  }
  get parentTopic() {
    return this.focus.kind === "card" ? this.focus.parent : undefined;
  }
  get selectedKey(): string | null {
    return this.focus.key;
  }

  open(key: string) {
    this.focus = { kind: "card", key };
    this.follow = true;
    this.note = "";
  }
  select(key: string | null) {
    if (this.focus.kind === "topic") {
      const u = this.ui(this.focus.key);
      if (u.editor.empty && !u.pictures.length && u.mode.kind === "edit") this.dropUi(this.focus.key);
    }
    this.focus = { kind: "list", key };
    this.follow = true;
  }

  /** The topics whose input holds words or pictures you have not sent. */
  keptTopics(): string[] {
    return [...this.uis].filter(([k, u]) => k.startsWith(TOPIC) && (!u.editor.empty || u.pictures.length > 0)).map(([k]) => k);
  }

  /** A session can gain its full identity, then a topic file, while its input is open or kept. */
  updateTopicKeys(queue: Queue) {
    for (const [old, ui] of this.uis) {
      if (!old.startsWith(TOPIC) || ui.mode.kind === "sending") continue;
      const key = queue.topicAt(old)?.key;
      if (!key || key === old) continue;
      // Words kept under both keys are one topic's: they join, the older ones first.
      const into = this.uis.get(key);
      if (into?.mode.kind === "sending") continue;
      this.uis.delete(old);
      if (into) {
        addWords(into, ui.editor.text, ui.pictures);
        if (this.restored.has(ui)) this.restored.add(into);
      } else this.uis.set(key, ui);
      if (this.focus.kind === "topic" && this.focus.key === old) this.focus.key = key;
      if (this.parentTopic?.key === old) this.parentTopic.key = key;
      const back = this.focus.kind === "card" ? this.focus.back : undefined;
      if (back?.kind === "topic" && back.key === old) back.key = key;
    }
  }

  /** After the cards change: forget drafts of cards that are gone, and leave a card that closed. */
  reconcile(w: World) {
    this.updateTopicKeys(w.queue);
    for (const k of [...this.uis.keys()]) {
      if (k.startsWith(CARD)) {
        const c = w.card(k.slice(CARD.length));
        if (!c) {
          // A send in flight keeps its state until its answer comes.
          if (this.uis.get(k)!.mode.kind !== "sending") this.uis.delete(k);
          continue;
        }
        const u = this.uis.get(k)!;
        // A pick belongs to the set of choices it was made among: a new set drops it.
        const sig = choicesSig(c);
        if (u.pick !== null && u.choicesSig !== sig) u.pick = null;
        u.choicesSig = sig;
        const n = activeProposals(c).length;
        if (u.proposal >= n) u.proposal = Math.max(0, n - 1);
      }
    }
    const k = this.openKey;
    if (k?.startsWith(CARD) && !w.card(k.slice(CARD.length)) && this.ui(k).mode.kind !== "sending") {
      this.focus = { kind: "list", key: null };
      this.note = "that card closed";
      this.dropUi(k);
    }
    if (this.focus.kind === "list" && this.focus.key && !w.queue.order.includes(this.focus.key)) this.focus = { kind: "list", key: null };
  }

  // ---- keys ----

  key(e: Key, w: World): Effect[] {
    const pending = this.pendingMerge;
    if (pending && "name" in e && e.name === "esc") this.cancelMerge();
    const focus = this.focus;
    const effects = this.handleKey(e, w);
    if (pending && (pending.text !== pending.editor.text || focus !== this.focus)) this.cancelMerge();
    return effects;
  }

  private cancelMerge() {
    if (!this.pendingMerge) return;
    for (const u of this.uis.values()) if (u.editor === this.pendingMerge.editor) u.note = "";
    this.pendingMerge = null;
    this.note = "merge cancelled";
  }

  private handleKey(e: Key, w: World): Effect[] {
    if (this.helpScroll !== null) {
      if ("name" in e) {
        if (e.name === "esc") this.helpScroll = null;
        else if (e.name === "down" || e.name === "up") this.helpScroll = Math.max(0, this.helpScroll + (e.name === "down" ? 1 : -1));
        else if (e.name === "pgdn" || e.name === "pgup") this.helpScroll = Math.max(0, this.helpScroll + (e.name === "pgdn" ? 10 : -10));
      }
      return [];
    }
    if (this.naming) return this.nameKey(e);
    if ("name" in e && e.name === "ctrl-g") return this.nextWaiting(w), [];
    const k = this.openKey;
    if (k) return this.cardKey(e, k, w);
    return this.listKey(e, w);
  }

  /** Ctrl+G, anywhere: the best card that waits on you opens. With a card that waits open, the next one in rank
   * after it, and round to the best again. What is typed stays where it was typed. */
  private nextWaiting(w: World) {
    const waiting = w.queue.waiting.filter(waitsOnOwner).sort(rankCompare);
    const open = this.openKey;
    const next = waiting[(waiting.findIndex(c => CARD + c.id === open) + 1) % Math.max(1, waiting.length)];
    if (next && CARD + next.id !== open) return this.open(CARD + next.id);
    const say = waiting.length ? "no other card waits on you" : "no card waits on you";
    if (open) this.ui(open).note = say;
    else this.note = say;
  }

  /** Ctrl+N: the topic's title becomes an input holding it, the cursor at its end. */
  private startNaming(row: string, w: World, inTopic: boolean): Effect[] {
    const topic = w.queue.topicAt(row);
    if (!topic) return [];
    // The title may be the session's own, which is the session's text: the input starts from it cleaned.
    this.naming = { key: topic.key, editor: new Editor(cleanTitle(topic.title)), inTopic };
    if (this.reading) this.reading.showInput = true;
    this.note = "";
    return [];
  }

  /** Keys while a title is typed: Enter keeps it, Esc leaves the old one; nothing else is reached. */
  private nameKey(e: Key): Effect[] {
    const n = this.naming!;
    // A title is one line.
    if ("text" in e) {
      n.editor.insert(e.text.replace(/[\x00-\x1f\x7f]+/g, " "));
      return [];
    }
    switch (e.name) {
      case "esc":
      case "ctrl-c":
        this.naming = null;
        this.note = "the topic's name is as it was";
        return [];
      case "enter": {
        this.naming = null;
        const title = n.editor.text.replace(/\s+/g, " ").trim();
        if (!title) {
          this.note = "an empty name keeps the old one";
          return [];
        }
        return [{ type: "rename", topic: n.key, title }];
      }
      case "left":
      case "right":
      case "home":
      case "end":
      case "backspace":
      case "delete":
      case "ctrl-u":
      case "ctrl-w":
        n.editor.key(e);
        return [];
      default:
        return [];
    }
  }

  /** A click: `hit` is what the screen drew at that place. */
  click(hit: string, w: World): Effect[] {
    this.cancelMerge();
    // While a title is typed, Enter or Esc ends it first.
    if (this.helpScroll !== null || this.naming) return [];
    if (hit === "head:view") return this.cycleView(w), [];
    if (hit === "head:sort") return this.cycleSort(), [];
    if (hit === "bottom") {
      this.select(null);
      return [];
    }
    if (hit.startsWith("picture:")) {
      const [, key, i] = /^picture:(.+):(\d+)$/.exec(hit) ?? [];
      const c = key?.startsWith(CARD) ? w.card(key.slice(CARD.length)) : null;
      const path = c ? allPictures(c)[Number(i)] : undefined;
      return path ? [{ type: "picture", path }] : [];
    }
    if (hit.startsWith("attached:")) {
      // A picture pasted into an input, not sent yet: `attached:bottom:I` or `attached:ROWKEY:I`.
      const [, key, i] = /^attached:(.+):(\d+)$/.exec(hit) ?? [];
      const list = key === "bottom" ? this.bottomPictures : key && this.hasUi(key) ? this.ui(key).pictures : [];
      const path = list[Number(i)];
      return path ? [{ type: "picture", path }] : [];
    }
    if (hit.startsWith("proposal:")) {
      const k = this.openKey;
      if (k) this.ui(k).proposal = Number(hit.slice(9));
      return [];
    }
    if (hit.startsWith("option:")) {
      const k = this.openKey;
      const c = k?.startsWith(CARD) ? w.card(k.slice(CARD.length)) : null;
      if (k && c && this.ui(k).editor.empty) {
        this.ui(k).pick = Number(hit.slice(7));
        this.ui(k).choicesSig = choicesSig(c);
      }
      return [];
    }
    if (hit === "topic-message" && this.reading) {
      this.reading.fullMessage = true;
      this.reading.showInput = false;
      return [];
    }
    if (hit.startsWith("topic-line:") && this.reading && this.openKey) {
      if (this.ui(this.openKey).mode.kind !== "edit") return [];
      return this.actOnLine(hit.slice(11), this.openKey, w);
    }
    if (hit.startsWith("in:")) return []; // inside the open card
    if (hit.startsWith(CARD)) {
      this.open(hit);
      return [];
    }
    if (topicRow(hit)) {
      this.openTopic(hit, w);
      return [];
    }
    if (hit.startsWith("fold:")) {
      this.select(hit);
      this.toggleFold(hit);
      return [];
    }
    this.select(hit);
    return [];
  }

  wheel(dir: -1 | 1, overCard: boolean) {
    if (this.helpScroll !== null) {
      this.helpScroll = Math.max(0, this.helpScroll + dir * 3);
      return;
    }
    const k = this.openKey;
    if (k && overCard) {
      if (this.reading) {
        this.reading.showInput = false;
        if (dir < 0) this.reading.fullMessage = true;
      }
      const u = this.ui(k);
      u.scroll = Math.max(0, u.scroll - dir * 3);
      return;
    }
    this.follow = false;
    this.scroll = Math.max(0, this.scroll + dir * 3);
  }

  private toggleFold(key: string) {
    if (key === FOLD_SHIPPED) this.folds.shipped = !this.folds.shipped;
    if (key === FOLD_WORKING) this.folds.working = !this.folds.working;
    if (key === FOLD_QUIET) this.folds.quiet = !this.folds.quiet;
  }

  /** The thread a row is about, for the view key and Tab. */
  private threadOfKey(key: string | null, w: World): Thread | null {
    if (!key) return null;
    if (key.startsWith(TOPIC)) return w.queue.topicAt(key)?.lead ?? null;
    if (key.startsWith(THREAD)) return w.threads.find(t => t.key === key.slice(THREAD.length)) ?? null;
    const c = key.startsWith(CARD) ? w.card(key.slice(CARD.length)) : key.startsWith("shipped:") ? w.card(key.slice(8)) : null;
    return c ? w.threadOf(c) : null;
  }

  focusedWorkspace(w: World) {
    const key = this.selectedKey;
    const card = key?.startsWith(CARD) ? w.card(key.slice(CARD.length)) : null;
    return this.threadOfKey(key, w)?.workspace.id ?? card?.from?.workspace?.id ?? null;
  }

  /** The view's key for the selected row's topic: its session's thread key, else its card's group. */
  private topicView(w: World): string | null {
    const key = this.selectedKey;
    const card = key?.startsWith(CARD) ? w.card(key.slice(CARD.length)) : null;
    if (card) return w.queue.keyOf(card);
    const topic = key && w.queue.topicAt(key);
    return topic ? (topic.topic ? topic.key : topic.lead?.key ?? topic.key) : this.threadOfKey(key, w)?.key ?? null;
  }

  /** Everything → this workspace → this topic → everything. */
  cycleView(w: World) {
    const ws = this.focusedWorkspace(w);
    const thread = this.topicView(w);
    if ("all" in this.view) this.view = ws !== null ? { workspace: ws } : thread ? { thread } : { all: true };
    else if ("workspace" in this.view) this.view = thread ? { thread } : { all: true };
    else this.view = { all: true };
    if ("all" in this.view && this.selectedKey === null) this.note = "select a card or a topic to narrow the view to it";
  }

  /** `/filter topic`: the view narrows to the selected row's topic. False when nothing is selected that has one. */
  narrowToTopic(w: World): boolean {
    const thread = this.topicView(w);
    if (thread) this.view = { thread };
    return !!thread;
  }
  cycleSort() {
    this.sort = SORTS[(SORTS.indexOf(this.sort) + 1) % SORTS.length];
  }
  viewName(): (typeof VIEW_NAMES)[number] {
    return "all" in this.view ? "all" : "workspace" in this.view ? "workspace" : "topic";
  }

  private retag(id: string, w: World): Effect[] {
    const c = w.card(id);
    if (!c) return [];
    const next = PRIORITIES[(PRIORITIES.indexOf(c.priority) + 1) % PRIORITIES.length];
    return [{ type: "retag", id, priority: next }];
  }

  private move(dir: -1 | 1, w: World) {
    const order = w.queue.order;
    if (!order.length) return;
    const cur = this.focus.kind === "list" ? this.focus.key : null;
    const i = cur ? order.indexOf(cur) : -1;
    const next = i < 0 ? (dir > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, i + dir));
    this.select(order[next]);
  }

  /** Pictures into an input: they join `to`, each once; a refusal is said and attaches nothing. */
  private attach(r: { pictures: string[] } | { error: string }, to: string[], say: (note: string) => void) {
    if ("error" in r) say(r.error);
    else {
      for (const p of r.pictures) if (!to.includes(p)) to.push(p);
      say("");
    }
  }

  /** A paste of pictures into an input: they join `to` and true is returned; anything else is text (false). */
  private attached(e: Key, to: string[], w: World, say: (note: string) => void): boolean {
    if (!("text" in e) || !e.paste || !w.attach) return false;
    const r = w.attach(e.text);
    if (!r) return false;
    this.attach(r, to, say);
    return true;
  }

  /** The key a topic's input is kept under: its own, or the one a pending first send started with. */
  private inputKey(topic: TopicContent, w: World): string {
    for (const [old, ui] of this.uis) {
      if (ui.mode.kind === "sending" && old.startsWith("topic:~") && w.queue.topicAt(old)?.key === topic.key) return old;
    }
    return topic.key;
  }

  private openTopic(row: string, w: World) {
    const topic = w.queue.topicAt(row);
    if (!topic) return;
    // A pending first send still finishes under the key it started with.
    const key = this.inputKey(topic, w);
    this.ui(key).scroll = 0;
    const first = topic.cards.find(c => !c.ships_unless);
    this.focus = {
      kind: "topic", key,
      reading: { title: topic.title, selected: first ? CARD + first.id : null, earlier: false, expanded: new Set(), reveal: false, showInput: true, fullMessage: false },
    };
    this.follow = true;
    this.note = "";
  }

  /** Opens the topic of `row` with `text` and `pictures` in its input, after any words kept there, the cursor at their
   * end. Nothing is sent, whether an agent is on it or not. False, and nothing opens, when a send from it is on its way. */
  private intoTopic(row: string, w: World, text: string, pictures: readonly string[]): boolean {
    const topic = w.queue.topicAt(row);
    if (!topic || this.uis.get(this.inputKey(topic, w))?.mode.kind === "sending") return false;
    this.openTopic(row, w);
    const u = this.ui(this.openKey!);
    addWords(u, text, pictures);
    u.note = "";
    return true;
  }

  private actOnLine(line: string | null, key: string, w: World): Effect[] {
    if (!line || this.focus.kind !== "topic") return [];
    const reading = this.focus.reading;
    const topic = w.queue.topicAt(key)!;
    if (!topicLines(w.history ?? [], topic.cards, reading.earlier).includes(line)) return [];
    reading.showInput = false;
    reading.selected = line;
    reading.reveal = true;
    if (line === "earlier") reading.earlier = !reading.earlier;
    else if (line.startsWith("link:")) {
      // The other side of a link opens as any topic does; Esc from it goes back to the list.
      const link = w.history?.find(h => h.key === line);
      if (link && "link" in link && link.link) this.openTopic(link.link, w);
    } else if (line.startsWith("history:")) {
      if (!reading.expanded.delete(line)) reading.expanded.add(line);
    } else {
      const card = topic.cards.find(c => CARD + c.id === line)!;
      this.focus = { kind: "card", key: line, parent: this.focus };
      this.follow = true;
      if (card.ships_unless) return [{ type: "object", id: card.id }];
    }
    return [];
  }

  private listKey(e: Key, w: World): Effect[] {
    const sel = this.focus.kind === "list" ? this.focus.key : null;
    const b = this.bottom;
    const at = atMatches(b.text, () => w.queue.topicNames());
    const bottomEmpty = b.empty && !this.bottomPictures.length;
    // Typing (or pasting) on a session's row, or its topic's header, when the session has no card opens its topic,
    // the words in its input; so does typing on the header of a topic no agent is on, when it has no card in the list.
    const toTopic = !bottomEmpty || !sel ? null
      : sel.startsWith(THREAD) ? (!this.threadHasCard(sel.slice(THREAD.length), w) ? sel : null)
      : sel.startsWith(TOPIC) && this.typeOpensTopic(sel, w.queue) ? sel : null;
    if ("text" in e) {
      this.commandMatch = 0;
      this.dismissed = null;
      if (toTopic) {
        const pictures: string[] = [];
        let note = "";
        const picture = this.attached(e, pictures, w, n => (note = n));
        if ((picture || !e.text.startsWith("/")) && this.intoTopic(toTopic, w, picture ? "" : e.text, pictures)) {
          this.ui(this.openKey!).note = note;
          return [];
        }
        if (picture) {
          // A send from that topic is on its way: the pictures wait on the bottom line.
          this.attach(note ? { error: note } : { pictures }, this.bottomPictures, n => (this.note = n));
          return [];
        }
      }
      if (this.attached(e, this.bottomPictures, w, n => (this.note = n))) return [];
      b.insert(e.text);
      this.match = 0;
      this.note = "";
      return [];
    }
    const parsed = parseCommand(b.text);
    if (parsed) {
      const menu = this.commandMenu(w);
      if (menu?.length && (e.name === "up" || e.name === "down")) {
        this.commandMatch = Math.max(0, Math.min(menu.length - 1, this.commandMatch + (e.name === "up" ? -1 : 1)));
        return [];
      }
      if (e.name === "tab") {
        this.dismissed = null;
        const hit = this.commandMenu(w)?.[this.commandMatch];
        if (hit) b.set(hit.text);
        this.commandMatch = 0;
        return [];
      }
      if (e.name === "esc") {
        this.dismissed = b.text;
        return [];
      }
      if (e.name === "enter") {
        const command = parsed.command ?? (!parsed.hasArgs ? menu?.[this.commandMatch]?.command : undefined);
        if (!command) this.note = "unknown command · /help lists the commands";
        else if (!command.args && parsed.args.trim()) this.note = "/" + command.name + " takes no arguments";
        else return [{ type: "command", command, args: parsed.args }];
        return [];
      }
      if (["backspace", "delete", "ctrl-u", "ctrl-w", "ctrl-c", "newline"].includes(e.name)) {
        this.commandMatch = 0;
        this.dismissed = null;
      }
    }
    switch (e.name) {
      case "enter":
        if (b.text.trim() || this.bottomPictures.length) {
          if (at) return this.addressed(at, w);
          const text = b.text.startsWith("//") ? b.text.slice(1) : b.text.trim() ? b.text : "";
          const pictures = this.bottomPictures;
          b.clear();
          this.bottomPictures = [];
          return [{ type: "ask", text, ...withPics(pictures) }];
        }
        if (!sel) return [];
        if (sel.startsWith(CARD)) this.open(sel);
        else if (topicRow(sel)) this.openTopic(sel, w);
        else if (sel.startsWith("fold:")) this.toggleFold(sel);
        else if (sel.startsWith("shipped:")) return [{ type: "object", id: sel.slice(8) }];
        return [];
      case "tab": {
        const t = this.threadOfKey(sel, w);
        return t ? [{ type: "goto", thread: t.key }] : [];
      }
      case "up":
      case "down": {
        const dir = e.name === "up" ? -1 : 1;
        if (at && at.topics.length && !at.rest) {
          this.match = Math.max(0, Math.min(at.topics.length - 1, this.match + dir));
          return [];
        }
        if (!b.empty && b.vertical(dir)) return [];
        this.move(dir, w);
        return [];
      }
      case "esc":
        if (!bottomEmpty) return [];
        this.select(null);
        this.note = "";
        return [];
      case "ctrl-c":
        if (!bottomEmpty) {
          b.clear();
          this.bottomPictures = [];
          return [];
        }
        return [{ type: "quit" }];
      case "backspace":
        // On an empty line Backspace drops the newest picture.
        if (b.empty) this.bottomPictures.pop();
        else b.key(e);
        return [];
      case "ctrl-v": {
        // The clipboard's picture goes where a pasted one would. A clipboard without one opens nothing.
        const r = w.clipboard?.();
        if (!r) return [];
        if ("error" in r) this.note = r.error;
        else if (!toTopic || !this.intoTopic(toTopic, w, "", r.pictures)) this.attach(r, this.bottomPictures, n => (this.note = n));
        return [];
      }
      case "ctrl-f":
        this.cycleView(w);
        return [];
      case "ctrl-r":
        this.cycleSort();
        return [];
      case "ctrl-p":
        // On a card it is the priority; on a row that stands for a thread, the pin.
        if (sel?.startsWith(THREAD)) return [{ type: "pin", thread: sel.slice(THREAD.length) }];
        return sel?.startsWith(CARD) ? this.retag(sel.slice(CARD.length), w) : [];
      case "ctrl-d":
        if (sel?.startsWith(CARD)) return this.close(sel.slice(CARD.length), w, null);
        // On a topic's line or a session's row: the topic.
        if (sel && topicRow(sel)) {
          const topic = w.queue.topicAt(sel);
          return topic ? [{ type: "close-topic", topic: topic.key }] : [];
        }
        return [];
      case "ctrl-n":
        return sel && topicRow(sel) ? this.startNaming(sel, w, false) : [];
      case "pgup":
      case "pgdn":
        this.follow = false;
        this.scroll = Math.max(0, this.scroll + (e.name === "pgup" ? -10 : 10));
        return [];
      default:
        if (!b.empty) b.key(e);
        return [];
    }
  }

  private threadHasCard(tk: string, w: World): boolean {
    return w.queue.entries.some(x => x.t === "card" && x.thread?.key === tk);
  }

  /** Whether typing on a topic's header (`topic:…`) opens it: no agent is on it, and no card of it is in the list. */
  typeOpensTopic(row: string, queue: Queue): boolean {
    const topic = queue.topicAt(row);
    return !!topic && !topic.lead && !queue.entries.some(x => x.t === "card" && queue.topicKeyOf(x.card) === topic.key);
  }

  /** `@name words` on the bottom line: that topic opens with the words and the bottom line's pictures in its input,
   * whether an agent is on it or not; nothing is sent yet. */
  private addressed(at: NonNullable<ReturnType<typeof atMatches>>, w: World): Effect[] {
    const t = at.topics[Math.min(this.match, at.topics.length - 1)];
    if (!t) {
      this.note = `no topic's title matches "${at.name}"`;
      return [];
    }
    if (this.intoTopic(t.row, w, at.rest, this.bottomPictures)) {
      this.bottomPictures = [];
      this.bottom.clear();
      this.match = 0;
      return [];
    }
    this.note = "a send from that topic is on its way: your words stay here until it is done";
    return [];
  }

  private close(id: string, w: World, u: CardUi | null): Effect[] {
    const c = w.card(id);
    if (!c) return [];
    // A question a live thread still waits on is answered, not closed: the agent would never hear of it.
    // Until the threads are known, none of them counts as gone.
    if (!closable(c, !w.known || !!w.threadOf(c))) {
      const msg = "its thread is waiting for an answer: answer it, and Ctrl+D closes it after that";
      if (u) u.note = msg;
      else this.note = msg;
      return [];
    }
    return [{ type: "close", id }];
  }

  private cardKey(e: Key, key: string, w: World): Effect[] {
    const u = this.ui(key);
    const isTopic = key.startsWith(TOPIC);
    const card = isTopic ? null : w.card(key.slice(CARD.length));
    if (!isTopic && !card && u.mode.kind !== "sending") {
      this.select(null);
      return [];
    }
    const id = card?.id ?? "";
    const m = u.mode;
    const name = "name" in e ? e.name : null;
    // Keys that work in every mode.
    if (name === "pgup" || name === "pgdn") {
      if (this.reading) {
        this.reading.showInput = false;
        if (name === "pgup") this.reading.fullMessage = true;
      }
      u.scroll = Math.max(0, u.scroll + (name === "pgup" ? 10 : -10));
      return [];
    }
    if (name === "ctrl-p" && card) return this.retag(id, w);
    if (name === "ctrl-f") return this.cycleView(w), [];
    if (name === "ctrl-r") return this.cycleSort(), [];
    if (m.kind === "sending") {
      if (name === "esc") this.leave(key);
      return [];
    }
    if (m.kind === "failed") {
      if (name === "esc") {
        u.mode = { kind: "edit" };
        u.note = "nothing was resent; your text is kept";
      } else if (name === "tab" && card) {
        const t = w.threadOf(card);
        if (t) return [{ type: "goto", thread: t.key }];
      } else if (name === "ctrl-c") u.mode = { kind: "edit" };
      return [];
    }
    if (m.kind === "confirm") {
      if (name === "esc") u.mode = { kind: "edit" };
      else if (name === "enter" && card) return this.carry(card, u, m.index, w, true);
      return [];
    }
    if (card && w.looking(id) && name === "esc") return [{ type: "cancel", id }];
    if (name === "enter" || name === "alt-enter" || name === "ctrl-s") {
      const command = cardCommand(u.editor.text);
      if (command && "name" in command && command.name !== "new") {
        if (command.name === "merge" && name !== "enter") {
          u.note = "use Enter to confirm a merge";
          return [];
        }
        return [{ type: "regroup", command: command.name, args: command.args }];
      }
    }
    if (isTopic && this.reading) {
      const topic = w.queue.topicAt(key)!;
      if (name === "esc") { this.leave(key); return []; }
      if (name === "ctrl-n" || name === "ctrl-d") {
        // Words or pictures in the input are yours to send or clear first.
        if (!u.editor.empty || u.pictures.length) {
          this.note = name === "ctrl-d" ? "nothing was closed: send or clear your words first" : "send or clear your words first, then Ctrl+N names the topic";
          return [];
        }
        return name === "ctrl-n" ? this.startNaming(key, w, true) : [{ type: "close-topic", topic: topic.key }];
      }
      if (u.editor.empty && !u.pictures.length) {
        // With no agent on the topic and no line selected, Enter proposes a new thread on it, with no words.
        if (name === "enter" && (topic.lead || this.reading.selected)) return this.actOnLine(this.reading.selected, key, w);
        if (name === "up" || name === "down") {
          const lines = topicLines(w.history ?? [], topic.cards, this.reading.earlier);
          const i = lines.indexOf(this.reading.selected ?? "");
          const next = i < 0 ? (name === "up" ? lines.length - 1 : 0) : i + (name === "up" ? -1 : 1);
          this.reading.selected = lines[Math.max(0, Math.min(lines.length - 1, next))] ?? null;
          this.reading.showInput = false;
          this.reading.reveal = true;
          return [];
        }
      }
      if ("text" in e) {
        u.scroll = 0;
        this.reading.showInput = true;
      }
      return this.topicInput(e, key, u, w, topic.lead?.key ?? null);
    }
    if (!card) return [];
    if (name === "ctrl-t") return this.takeOffer(card, u);
    const proposals = standingProposals(card, !!w.threadOf(card));
    const withDispatcher = card.party === "dispatcher" || proposals.length > 0;
    if (withDispatcher) return this.ownerKey(e, card, u, proposals, w);
    return this.agentKey(e, card, u, w);
  }

  /** Esc out of a card or a topic: back to where it was opened from, else to the list, a card's row selected. */
  private leave(key: string) {
    if (this.goBack()) return;
    if (this.parentTopic) {
      this.focus = { ...this.parentTopic };
      this.follow = true;
      return;
    }
    this.select(key.startsWith(TOPIC) ? null : key);
  }

  /** Keys every card's input shares. Returns null when the key is not one of them. */
  private common(e: Key, key: string, u: CardUi, card: Card | null, w: World): Effect[] | null {
    if ("text" in e) {
      if (this.attached(e, u.pictures, w, n => (u.note = n))) return [];
      u.editor.insert(e.text);
      u.note = "";
      return [];
    }
    switch (e.name) {
      case "esc":
        this.leave(key);
        return [];
      case "backspace":
        // On an empty input Backspace drops the newest picture first (then, on an agent's card, the pick).
        if (u.editor.empty && u.pictures.length) {
          u.pictures.pop();
          return [];
        }
        break;
      case "ctrl-v": {
        const r = w.clipboard?.();
        if (r) this.attach(r, u.pictures, n => (u.note = n));
        return [];
      }
      case "ctrl-c":
        if (!u.editor.empty || u.pictures.length) {
          u.editor.clear();
          u.pictures = [];
          return [];
        }
        if (u.pick !== null) {
          u.pick = null;
          return [];
        }
        return [{ type: "quit" }];
      case "tab": {
        const t = card ? w.threadOf(card) : this.threadOfKey(key, w);
        if (t) return [{ type: "goto", thread: t.key }];
        u.note = card?.party === "dispatcher" ? "this card is with the dispatcher, not a thread" : "its thread is gone";
        return [];
      }
      case "ctrl-d":
        if (!card) return [];
        return this.close(card.id, w, u);
    }
    return null;
  }

  /** The open topic's input: its words go to the lead session `tk`. With no agent on the topic (`tk` null), Enter,
   * Alt+Enter and Ctrl+S propose a new thread on it, the words in its brief; the words stay in the input until it starts. */
  private topicInput(e: Key, key: string, u: CardUi, w: World, tk: string | null): Effect[] {
    const c = this.common(e, key, u, null, w);
    if (c) return c;
    if (!("name" in e)) return [];
    if (e.name === "enter" || e.name === "alt-enter" || e.name === "ctrl-s") {
      // In an open topic, `/new` proposes a new topic from it, and `//new` sends a literal `/new`.
      const command = cardCommand(u.editor.text);
      if (command && "name" in command) {
        // A new topic starts from the session's last message, and no session is on this one.
        if (!tk) {
          u.note = "no agent is on this topic, so /new has no last message to start a new topic from; nothing was started · Enter without /new proposes a new thread on this topic";
          return [];
        }
        return this.spawn(key, command.args, u);
      }
      const typed = command ? command.literal : u.editor.text;
      // The words go exactly as typed; only an input of nothing but spaces counts as empty.
      const words = typed.trim() ? typed : "";
      if (!tk) {
        if (!w.known) {
          u.note = "the sessions are not known yet; nothing was proposed";
          return [];
        }
        u.note = "";
        return [{ type: "continue", source: key, words, ...withPics(u.pictures) }];
      }
      if (!words && !u.pictures.length) {
        u.note = "type what to send";
        return [];
      }
      if (!w.threads.some(t => t.key === tk)) {
        u.note = "that thread is gone; nothing was sent";
        return [];
      }
      u.mode = { kind: "sending" };
      u.note = "";
      const keep = e.name !== "enter";
      return [{ type: "send-new", thread: tk, source: key, words, wantsReply: keep, resolve: !keep, ...withPics(u.pictures) }];
    }
    u.editor.key(e);
    return [];
  }

  private agentKey(e: Key, card: Card, u: CardUi, w: World): Effect[] {
    const key = CARD + card.id;
    const choices = currentChoices(card);
    if ("text" in e) {
      const digit = /^[1-9]$/.test(e.text) ? Number(e.text) : 0;
      if (digit && u.editor.empty && choices.options.length) {
        if (digit > choices.options.length) u.note = `there is no option ${digit}`;
        else {
          u.pick = digit - 1;
          u.choicesSig = choicesSig(card);
          u.note = "";
        }
        return [];
      }
    }
    const c = this.common(e, key, u, card, w);
    if (c) return c;
    if (!("name" in e)) return [];
    switch (e.name) {
      case "enter":
      case "alt-enter":
      case "ctrl-s": {
        // `/new` proposes a new topic from this card and sends nothing; `//new` sends a literal `/new`.
        const command = cardCommand(u.editor.text);
        if (command && "name" in command) return this.spawn(key, command.args, u);
        // Never send a pick made among other choices than the card shows now.
        if (u.pick !== null && u.choicesSig !== choicesSig(card)) u.pick = null;
        const words = composeAnswer(card, u.pick, command ? command.literal : u.editor.text);
        if (!words && !u.pictures.length) {
          // A report with nothing typed: Enter closes it as seen, and nothing is sent.
          if (e.name === "enter" && seenCloses(card)) return this.close(card.id, w, u);
          u.note = choices.options.length ? `pick an option (1–${choices.options.length}) or type an answer` : "type an answer";
          return [];
        }
        if (!w.known) {
          u.note = "the threads are not known yet; nothing was sent";
          return [];
        }
        const t = w.threadOf(card);
        if (!t) {
          if (w.looking(card.id)) {
            u.note = "the dispatcher is still looking; Esc cancels";
            return [];
          }
          // The thread is gone and no agent is on its topic: a new thread on the topic is proposed on this card, with
          // your answer in its brief. No model call; the input is cleared once the proposal is on the card.
          if (!w.queue.topicAt(w.queue.topicKeyOf(card))?.lead) {
            u.note = "";
            return [{ type: "continue", source: key, words, ...withPics(u.pictures) }];
          }
          // Another session is on its topic: the dispatcher proposes where it goes. Nothing is sent.
          const pictures = u.pictures;
          u.editor.clear();
          u.pick = null;
          u.pictures = [];
          return [{ type: "dispatch", id: card.id, text: words, record: false, escalate: false, before: card, ...withPics(pictures) }];
        }
        u.mode = { kind: "sending" };
        u.note = "";
        const keep = e.name !== "enter";
        return [{ type: "send", id: card.id, words, wantsReply: keep, resolve: !keep, ...withPics(u.pictures) }];
      }
      case "backspace":
        if (u.editor.empty && u.pick !== null) u.pick = null;
        else u.editor.key(e);
        return [];
      case "ctrl-o": {
        // Your words to the dispatcher, about this card: nothing goes to its agent, and the card is not answered.
        const text = u.editor.text;
        if (!text.trim()) {
          u.note = "type what you want done about this card, then Ctrl+O asks the dispatcher; nothing goes to its agent";
          return [];
        }
        u.note = "";
        return [{ type: "ask-about", id: card.id, text, ...withPics(u.pictures) }];
      }
      default:
        u.editor.key(e);
        return [];
    }
  }

  private ownerKey(e: Key, card: Card, u: CardUi, proposals: Shown[], w: World): Effect[] {
    const key = CARD + card.id;
    const c = this.common(e, key, u, card, w);
    if (c) return c;
    if (!("name" in e)) return [];
    const p = proposals[u.proposal];
    switch (e.name) {
      case "enter":
      case "alt-enter":
      case "ctrl-s": {
        if (!u.editor.empty || u.pictures.length) {
          if (w.looking(card.id)) {
            u.note = "the dispatcher is still looking; Esc cancels it";
            return [];
          }
          const command = cardCommand(u.editor.text, ["merge", "move"]);
          const text = command && "literal" in command ? command.literal : u.editor.text;
          const pics = withPics(u.pictures);
          u.editor.clear();
          u.pictures = [];
          u.note = "";
          // A card whose thread is gone: the words are its answer, not a message to store.
          if (card.party === "thread") return [{ type: "dispatch", id: card.id, text, record: false, escalate: false, before: card, ...pics }];
          return [{ type: "dispatch", id: card.id, text, record: true, escalate: false, before: card, ...pics }];
        }
        if (w.looking(card.id)) {
          u.note = "the dispatcher is still looking; Esc cancels it";
          return [];
        }
        // Only plain Enter carries out a proposal: the other send keys do nothing on an empty input.
        if (e.name !== "enter") {
          u.note = p ? "Enter takes the highlighted proposal" : "type to talk to the dispatcher";
          return [];
        }
        if (p) return this.carry(card, u, u.proposal, w, false);
        // No proposal: the newest words were never answered (a failed or cancelled call): ask again.
        const words = lastOwnerWords(card);
        const pictures = lastOwnerPictures(card);
        if ((words || pictures.length) && card.turn !== "owner")
          return [{ type: "dispatch", id: card.id, text: words ?? "", record: false, escalate: false, before: beforeLastOwner(card), ...withPics(pictures) }];
        u.note = "type to talk to the dispatcher";
        return [];
      }
      case "ctrl-o": {
        if (w.looking(card.id)) {
          u.note = "the dispatcher is still looking; Esc cancels it";
          return [];
        }
        // A gone thread's answer is not stored: its words and pictures are the proposal's (a new thread on its topic
        // keeps your words apart from its brief).
        const last = lastOwnerWords(card);
        const first = proposals[0];
        const words = last ?? (first?.kind === "new_thread" && first.topic?.join ? first.topic.words ?? "" : first?.text) ?? null;
        const pictures = last !== null ? lastOwnerPictures(card) : (proposals[0]?.pictures ?? []);
        if (!words && !pictures.length) {
          u.note = "nothing to ask again yet";
          return [];
        }
        const before = card.party === "thread" ? card : beforeLastOwner(card);
        return [{ type: "dispatch", id: card.id, text: words ?? "", record: false, escalate: true, before, ...withPics(pictures) }];
      }
      case "up":
      case "down":
        if (u.editor.empty && proposals.length) {
          u.proposal = (u.proposal + (e.name === "up" ? -1 : 1) + proposals.length) % proposals.length;
          return [];
        }
        u.editor.key(e);
        return [];
      case "left":
      case "right":
        if (u.editor.empty && p?.kind === "new_thread") {
          const list = w.presets.presets;
          const cur = u.presets.get(u.proposal) ?? Math.max(0, list.findIndex(x => x.name === p.preset.name));
          u.presets.set(u.proposal, (cur + (e.name === "left" ? -1 : 1) + list.length) % list.length);
          return [];
        }
        u.editor.key(e);
        return [];
      default:
        u.editor.key(e);
        return [];
    }
  }

  /** The preset a new-thread proposal starts on: the owner's ← → choice, else the dispatcher's. */
  presetFor(u: CardUi, index: number, p: Shown, pf: PresetFile): Preset | null {
    if (p.kind !== "new_thread") return null;
    const i = u.presets.get(index);
    return i !== undefined ? (pf.presets[i] ?? p.preset) : (pf.presets.find(x => x.name === p.preset.name) ?? p.preset);
  }

  private carry(card: Card, u: CardUi, index: number, w: World, confirmed: boolean): Effect[] {
    const p = standingProposals(card, !!w.threadOf(card))[index];
    if (!p) {
      u.mode = { kind: "edit" };
      return [];
    }
    if (!p.verbatim && !confirmed) {
      u.mode = { kind: "confirm", index };
      return [];
    }
    u.mode = { kind: "sending" };
    u.note = "";
    return [{ type: "carry", id: card.id, proposal: p, preset: this.presetFor(u, index, p, w.presets) }];
  }

  // ---- outcomes ----

  /** A send or a carried proposal came back. On success the screen moves to `next` (opened) or the list. */
  done(key: string, outcome: Outcome, next: string | null, note?: string) {
    const u = this.ui(key);
    if (outcome.ok) {
      this.dropUi(key);
      if (this.openKey === key || (this.focus.kind === "list" && this.focus.key === key)) {
        // A new topic's proposal returns to the card or topic it was made from.
        if (!(this.openKey === key && this.goBack())) {
          if (next) this.open(next);
          else this.select(null);
        }
      }
      this.note = note ?? outcome.reply;
    } else {
      u.mode = { kind: "failed", outcome };
      u.note = "";
    }
  }

  /** A card filed from a topic's input whose send failed: the input's state moves to the card. */
  rekey(from: string, to: string) {
    const u = this.uis.get(from);
    if (u) {
      this.uis.delete(from);
      this.uis.set(to, u);
    }
    if (this.openKey === from) this.focus = { kind: "card", key: to };
  }

  /** A card opened at start, after a send, or by the program (a reopened card). */
  openCard(id: string) {
    this.open(CARD + id);
  }

  /** `/new` typed in a card or an open topic: the effect that proposes a new topic from it. The input is
   * cleared by the program once the proposal is filed, and kept when it cannot be. */
  private spawn(source: string, args: string, u: CardUi): Effect[] {
    u.note = "";
    return [{ type: "spawn", source, args, ...withPics(u.pictures) }];
  }

  /** Ctrl+T in a card: the agent's offer of a new topic, through the same confirm step as `/new`, with what is typed as
   * your words. Nothing is sent to the agent. A card with no offer, or one started already, says so and does nothing. */
  private takeOffer(card: Card, u: CardUi): Effect[] {
    if (card.origin !== "agent" || !card.offer) {
      u.note = "this card offers no new topic" + (card.origin === "agent" && card.party === "thread" ? " · /new starts one from it" : "");
      return [];
    }
    if (card.offer.started) {
      u.note = `its offered topic was started already, as "${cleanTitle(card.offer.started.title)}" · /new starts another from this card`;
      return [];
    }
    const source = CARD + card.id;
    const command = cardCommand(u.editor.text);
    u.note = "";
    // `/new [PRESET] [WORDS]` typed before Ctrl+T reads as it would with Enter; anything else is your words, as typed.
    if (command && "name" in command && command.name === "new") return [{ type: "spawn", source, args: command.args, offer: true, ...withPics(u.pictures) }];
    return [{ type: "spawn", source, args: command && "literal" in command ? command.literal : u.editor.text, offer: true, plain: true, ...withPics(u.pictures) }];
  }

  /** A new topic's proposal, opened at once; Esc, and a start, come back to `back`. */
  openProposal(id: string, back: Focus) {
    this.focus = { kind: "card", key: CARD + id, back };
    this.follow = true;
    this.note = "";
  }

  /** Back to where a new topic's proposal was made from, as it was (a fresh focus, so the topic is read again). */
  private goBack(): boolean {
    const back = this.focus.kind === "card" ? this.focus.back : undefined;
    if (!back) return false;
    this.focus = { ...back };
    this.follow = true;
    return true;
  }
}

/** Words after an input's own: on a line of their own, unless what is there ends in a space or a line break. */
function joinWords(before: string, after: string): string {
  return !before ? after : !after ? before : before + (/\s$/.test(before) ? "" : "\n") + after;
}

/** Words and pictures added to an input after what it holds, the cursor at the end; each picture once. */
function addWords(u: CardUi, text: string, pictures: readonly string[]) {
  u.editor.set(joinWords(u.editor.text, text));
  for (const p of pictures) if (!u.pictures.includes(p)) u.pictures.push(p);
}

/** Every picture on a card, the question's first, then each message's. */
export function allPictures(c: Card): string[] {
  return [...c.pictures, ...c.messages.flatMap(m => m.pictures ?? [])];
}
