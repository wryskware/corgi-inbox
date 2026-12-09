// The queue as it was before topics (src/queue.ts at d12b06f, the commit before TOPICS-STORE),
// kept unchanged but for its import paths. The independent tests use it as the reference for
// "old state keeps working": a state folder with no topics must give what this gave. Not a test file.
// Its imports are today's modules. threadFor and the threads functions are unchanged since then;
// order.ts's `groups` gained a last parameter whose default is the old behaviour.
//! The queue as the screen lists it: threads are the groups, cards are the
//! lines, then threads that wait with no card, then one line of folds
//! (shipped without you, working, idle or asleep). A pure function of the
//! cards, the threads and the owner's view and sort; nothing here reads a
//! file or the clock.
import { threadFor, type Card } from "../../src/cards";
import { groupKey, groups, inView, rankCompare, waitsOnOwner, YOU_ASKED, type CardView, type Sort } from "../../src/order";
import type { Summary } from "../../src/summaries";
import { isActive, isWaiting, waitingThreads, type Thread } from "../../src/threads";

export type Entry =
  | {
      t: "group";
      /** `thread:KEY` for a live thread (Enter opens its card), else null: not selectable. */
      key: string | null;
      group: string;
      title: string;
      thread: Thread | null;
      /** The card's thread is no longer live. */
      gone: boolean;
      /** Open cards under it. */
      cards: number;
      /** The workspace, for the workspace sort's headers. */
      workspace: string | null;
      /** A waiting thread with no card: its header says so. */
      noCard: boolean;
      /** Words you sent it are in flight (a "sent" trace is under it): its header shows its live state. */
      sent?: { at: number; seen: boolean };
      /** The thread is pinned. */
      pinned?: boolean;
    }
  | { t: "card"; key: string; card: Card; group: string; thread: Thread | null; place: string | null }
  | { t: "draft"; key: string; thread: Thread }
  | { t: "lastmsg"; key: string; thread: Thread; text: string; since: number | null }
  | { t: "folds"; items: { key: string; label: string; n: number }[] }
  | { t: "shipped"; key: string; card: Card; thread: Thread | null }
  | { t: "other"; key: string; thread: Thread; about: string }
  /** The line under a thread you sent words to, until it has finished with them. */
  | { t: "sent"; key: string; thread: Thread; words: string; at: number; seen: boolean }
  /** A pinned thread that would otherwise be folded away. */
  | { t: "pinned"; key: string; thread: Thread; about: string }
  | { t: "heading"; text: string }
  | { t: "gap" }
  | { t: "empty"; text: string };

export const FOLD_SHIPPED = "fold:shipped";
export const FOLD_WORKING = "fold:working";
export const FOLD_QUIET = "fold:quiet";

export interface QueueInput {
  cards: Card[];
  threads: Thread[];
  /** Whether the threads are known yet (the first `corgi list` has come back). */
  known: boolean;
  since: Map<string, number>;
  summary: (t: Thread) => Summary | null;
  view: CardView;
  sort: Sort;
  /** Threads with an unfiled card the owner is writing, by thread key. */
  drafts: string[];
  open: { shipped: boolean; working: boolean; quiet: boolean };
  /** Sends in flight whose card closed: each shows as a "sent" trace. */
  traces?: QueueTrace[];
  /** Whether a thread is pinned. */
  pinned?: (t: Thread) => boolean;
}

export interface QueueTrace {
  /** The thread's key. */
  thread: string;
  /** What the trace's line shows of the words. */
  words: string;
  at: number;
  seen: boolean;
}

export interface Queue {
  /** The card a thread's row opens: its most pressing card in view, one that is yours to answer first.
   * None when it has no card there. A shipped pick is not one: it has its own fold, and Enter there objects. */
  bestForThread(key: string): Card | undefined;
  entries: Entry[];
  /** The selectable keys, top to bottom. */
  order: string[];
  /** Open cards in view that wait on the owner. */
  waiting: Card[];
  /** The group of each card in view, by id. */
  groupOf: Map<string, string>;
  keyOf: (c: Card) => string;
}

/** A card's group: its live thread's key, else its own (`groupKey`). */
export function keyFor(threads: Thread[]): (c: Card) => string {
  return c => {
    if (c.party === "dispatcher" || !c.from) return YOU_ASKED;
    const t = threadFor(c, threads);
    return t ? t.key : groupKey(c);
  };
}

function threadInView(t: Thread, view: CardView): boolean {
  if ("all" in view) return true;
  if ("workspace" in view) return t.workspace.id === view.workspace;
  return t.key === view.thread;
}

/** A card's thread as the screen names it. */
export function cardPlace(c: Card, t: Thread | null): string {
  if (c.party === "dispatcher" || !c.from) return "You asked";
  return t?.title || c.from.title?.trim() || (c.from.pane !== null ? `pane ${c.from.pane}` : c.from.cwd);
}

export function buildQueue(q: QueueInput): Queue {
  const keyOf = keyFor(q.threads);
  const byKey = new Map(q.threads.map(t => [t.key, t]));
  const live = (c: Card) => (q.known ? threadFor(c, q.threads) : null);
  const inV = (c: Card) => inView(c, q.view, keyOf);
  const visible = q.cards.filter(c => !c.ships_unless && inV(c));
  const waiting = visible.filter(waitsOnOwner);
  const entries: Entry[] = [];
  const order: string[] = [];
  const groupOf = new Map<string, string>();
  const push = (e: Entry) => {
    entries.push(e);
    if ("key" in e && e.key) order.push(e.key);
  };

  // Groups with a card that waits on the owner first, in rank order; then those whose cards all wait on others.
  const gs = groups(visible, q.sort, keyOf);
  const hasWaiting = (cs: Card[]) => cs.some(waitsOnOwner);
  const ordered = [...gs.filter(g => hasWaiting(g.cards)), ...gs.filter(g => !hasWaiting(g.cards))];
  const flat = q.sort === "priority" || q.sort === "kind" || q.sort === "age";
  const shownThreads = new Set<string>();
  const draftsLeft = new Set(q.drafts.filter(k => byKey.has(k) && threadInView(byKey.get(k)!, q.view)));
  const pinned = (t: Thread | null) => !!t && !!q.pinned?.(t);
  const traces = new Map((q.traces ?? []).filter(x => byKey.has(x.thread) && threadInView(byKey.get(x.thread)!, q.view)).map(x => [x.thread, x]));
  /** Threads whose trace line went under their own group's header. */
  const traced = new Set<string>();
  const sentLine = (x: QueueTrace, t: Thread) => {
    traced.add(t.key);
    // The trace line is the thread's row: its header above it is not selectable while it shows.
    push({ t: "sent", key: `thread:${t.key}`, thread: t, words: x.words, at: x.at, seen: x.seen });
  };

  for (const g of ordered) {
    const cards = [...g.cards.filter(waitsOnOwner), ...g.cards.filter(c => !waitsOnOwner(c))];
    if (!flat) {
      const tk = q.sort === "workspace" ? g.key.slice(g.key.indexOf("/") + 1) : g.key;
      const t = byKey.get(tk) ?? null;
      if (t) shownThreads.add(t.key);
      const tr = t ? traces.get(t.key) : undefined;
      if (entries.length) push({ t: "gap" });
      push({
        t: "group",
        key: t && !tr ? `thread:${t.key}` : null,
        group: g.key,
        title: tk === YOU_ASKED ? "You asked" : t?.title || g.label,
        thread: t,
        gone: tk !== YOU_ASKED && q.known && !t,
        cards: cards.length,
        workspace: q.sort === "workspace" ? (g.workspace?.name ?? "no workspace") : null,
        noCard: false,
        ...(tr ? { sent: { at: tr.at, seen: tr.seen } } : {}),
        ...(pinned(t) ? { pinned: true } : {}),
      });
      if (t && tr) sentLine(tr, t);
    }
    for (const c of cards) {
      const t = live(c);
      groupOf.set(c.id, g.key);
      push({ t: "card", key: `card:${c.id}`, card: c, group: g.key, thread: t, place: flat ? cardPlace(c, t) : null });
    }
    if (!flat) {
      const tk = q.sort === "workspace" ? g.key.slice(g.key.indexOf("/") + 1) : g.key;
      if (draftsLeft.has(tk)) {
        draftsLeft.delete(tk);
        push({ t: "draft", key: `draft:${tk}`, thread: byKey.get(tk)! });
      }
    }
  }
  if (flat) for (const c of visible) {
    const t = live(c);
    if (t) shownThreads.add(t.key);
  }

  // Sent traces with no group of their own come after what waits on the owner; their threads are not listed twice.
  const lone = [...traces.values()].filter(x => !traced.has(x.thread));
  const loneDrafts = new Set<string>();
  for (const x of lone) {
    shownThreads.add(x.thread);
    if (draftsLeft.delete(x.thread)) loneDrafts.add(x.thread);
  }

  // Threads that wait on the owner but filed no card, and threads with a card being written.
  const viewThreads = q.threads.filter(t => threadInView(t, q.view));
  const noCard = waitingThreads(viewThreads, q.since).filter(t => !shownThreads.has(t.key));
  for (const t of noCard) {
    shownThreads.add(t.key);
    if (entries.length) push({ t: "gap" });
    push({ t: "group", key: null, group: t.key, title: t.title || t.key, thread: t, gone: false, cards: 0, workspace: q.sort === "workspace" ? t.workspace.name : null, noCard: true, ...(pinned(t) ? { pinned: true } : {}) });
    const s = q.summary(t);
    push({ t: "lastmsg", key: `thread:${t.key}`, thread: t, text: s ? s.needs.line || s.inflight || s.about : "", since: q.since.get(t.key) ?? null });
    if (draftsLeft.has(t.key)) {
      draftsLeft.delete(t.key);
      push({ t: "draft", key: `draft:${t.key}`, thread: t });
    }
  }
  for (const k of draftsLeft) {
    const t = byKey.get(k)!;
    shownThreads.add(t.key);
    if (entries.length) push({ t: "gap" });
    push({ t: "group", key: `thread:${t.key}`, group: t.key, title: t.title || t.key, thread: t, gone: false, cards: 0, workspace: null, noCard: false, ...(pinned(t) ? { pinned: true } : {}) });
    push({ t: "draft", key: `draft:${t.key}`, thread: t });
  }

  if (!entries.length) push({ t: "empty", text: q.known || q.cards.length ? "nothing waits on you" : "reading Corgi…" });

  for (const x of lone) {
    const t = byKey.get(x.thread)!;
    push({ t: "gap" });
    push({ t: "group", key: null, group: t.key, title: t.title || t.key, thread: t, gone: false, cards: 0, workspace: q.sort === "workspace" ? t.workspace.name : null, noCard: false, sent: { at: x.at, seen: x.seen }, ...(pinned(t) ? { pinned: true } : {}) });
    sentLine(x, t);
    if (loneDrafts.has(t.key)) push({ t: "draft", key: `draft:${t.key}`, thread: t });
  }

  // The folds.
  const shipped = q.cards
    .filter(c => c.ships_unless && c.from !== null && inV(c))
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.id < b.id ? 1 : -1));
  const about = (t: Thread) => q.summary(t)?.about ?? "";
  // Pinned threads that would be folded away get a block of their own above the folds, which do not count them.
  const pins = viewThreads.filter(t => !shownThreads.has(t.key) && !isWaiting(t) && pinned(t));
  if (pins.length) {
    push({ t: "gap" });
    push({ t: "heading", text: "pinned" });
    for (const t of pins) {
      shownThreads.add(t.key);
      push({ t: "pinned", key: `thread:${t.key}`, thread: t, about: about(t) });
    }
  }
  const rest = viewThreads.filter(t => !shownThreads.has(t.key) && !isWaiting(t));
  const working = rest.filter(isActive),
    quiet = rest.filter(t => !isActive(t));
  const items = [
    { key: FOLD_SHIPPED, label: "shipped without you", n: shipped.length },
    { key: FOLD_WORKING, label: "working", n: working.length },
    { key: FOLD_QUIET, label: "idle or asleep", n: quiet.length },
  ].filter(i => i.n > 0);
  if (items.length) {
    push({ t: "gap" });
    entries.push({ t: "folds", items });
    order.push(...items.map(i => i.key));
    if (q.open.shipped && shipped.length) for (const c of shipped) push({ t: "shipped", key: `shipped:${c.id}`, card: c, thread: live(c) });
    if (q.open.working) for (const t of working) push({ t: "other", key: `thread:${t.key}`, thread: t, about: about(t) });
    if (q.open.quiet) for (const t of quiet) push({ t: "other", key: `thread:${t.key}`, thread: t, about: about(t) });
  }
  function bestForThread(key: string) {
    const cards = visible.filter(c => keyOf(c) === key).sort(rankCompare);
    return cards.find(waitsOnOwner) ?? cards[0];
  }
  return { entries, order, waiting, groupOf, keyOf, bestForThread };
}
