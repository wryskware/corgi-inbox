//! The queue as the screen lists it: topics are the groups, cards are the
//! lines, then threads that wait with no card, then one line of folds
//! (shipped without you, working, idle or asleep). A pure function of the
//! cards, the threads and the owner's view and sort; nothing here reads a
//! file or the clock.
import { askerOf, threadFor, type Card } from "./cards";
import { askerKey, groups, inView, rankCompare, waitsOnOwner, YOU_ASKED, type CardView, type Sort } from "./order";
import { resolveTopic, topicForCard, topicForThread, topicLeads, topicTitle, type Topic } from "./topics";
import type { TopicContent } from "./topic_view";
import type { TopicName } from "./screen";
import type { Summary } from "./summaries";
import type { Start } from "./sent";
import { isActive, isWaiting, waitingThreads, type Thread } from "./threads";

export type Entry =
  | {
      t: "group";
      /** `thread:KEY` for a live thread, the topic's key when no session is live, else null: a header above
       * a row that stands for the same session is not a stop of its own (a click on it still opens the topic). */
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
      sent?: { at: number; seen: boolean; pending?: string };
      /** The thread is pinned. */
      pinned?: boolean;
      /** Its topic is closed: it shows only for its open cards. */
      closed?: boolean;
    }
  | { t: "card"; key: string; card: Card; group: string; thread: Thread | null; place: string | null }
  | { t: "lastmsg"; key: string; thread: Thread; text: string; since: number | null }
  | { t: "folds"; items: { key: string; label: string; n: number }[] }
  | { t: "shipped"; key: string; card: Card; thread: Thread | null }
  | { t: "other"; key: string; thread: Thread; about: string }
  /** The line under a thread you sent words to, until it has finished with them. */
  | { t: "sent"; key: string; thread: Thread | null; started?: true; words: string; at: number; seen: boolean }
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
  topics?: Topic[];
  /** The tab includes closed cards when choosing among live sessions. */
  leads?: Map<string, Thread>;
  threads: Thread[];
  /** Whether the threads are known yet (the first `corgi list` has come back). */
  known: boolean;
  since: Map<string, number>;
  summary: (t: Thread) => Summary | null;
  view: CardView;
  sort: Sort;
  /** Topics whose input holds words or pictures you have not sent, by key: a session of theirs that would be
   * folded away keeps a header in the list, which says so. */
  kept?: string[];
  open: { shipped: boolean; working: boolean; quiet: boolean };
  /** Sends in flight whose card closed: each shows as a "sent" trace. */
  traces?: QueueTrace[];
  /** Whether a thread is pinned. */
  pinned?: (t: Thread) => boolean;
}

export interface QueueTrace {
  start?: Start;
  /** The thread's key. */
  thread: string;
  /** What the trace's line shows of the words. */
  words: string;
  at: number;
  seen: boolean;
}

export interface Queue {
  topicAt(key: string): TopicContent | null;
  topicKeyOf(c: Card): string;
  /** Every topic `@name` can point at: one per live session's topic, then each topic file no agent is on. */
  topicNames(includeFilelessCards?: boolean): TopicName[];
  /** The most pressing ordinary card in the list view for this thread, one that is yours to answer first.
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
  inView: (c: Card) => boolean;
}

/** Persisted topics have stable group keys. Unfiled topics retain the old thread keys. */
export function keyFor(threads: Thread[], topics: Topic[] = []): (c: Card) => string {
  return c => topicForCard(c, topics, threads).key;
}

/** A card's thread as the screen names it. */
export function cardPlace(c: Card, t: Thread | null): string {
  if (c.party === "dispatcher" || !c.from) return "You asked";
  return t?.title || c.from.title?.trim() || (c.from.pane !== null ? `pane ${c.from.pane}` : c.from.cwd);
}

export function buildQueue(q: QueueInput): Queue {
  const topics = q.topics ?? [];
  const leads = q.leads ?? topicLeads(topics, q.threads, q.cards);
  const byKey = new Map(q.threads.map(t => [t.key, t]));
  // A start can arrive before its session or its topic file. Its row keeps the pane's key throughout.
  const pending = new Map<string, { key: string; topic?: Topic }>();
  const pendingTopics = new Map<string, QueueTrace>();
  for (const tr of q.traces ?? []) {
    if (!tr.start || byKey.has(tr.thread)) continue;
    // Panes are reused: an older topic may still name this pane for a session that ended unmarked. The new pane's is the latest to join.
    const joinedHere = (t: Topic) => Math.max(-Infinity, ...t.sessions
      .filter(s => !s.left && s.pane !== null && `pane:${s.pane}` === tr.thread).map(s => Date.parse(s.joined)));
    const topic = resolveTopic(tr.start.join, topics)
      ?? topics.filter(t => joinedHere(t) > -Infinity).sort((a, b) => joinedHere(b) - joinedHere(a))[0];
    const key = topic ? "topic:" + topic.id : "topic:~" + tr.thread;
    pending.set(tr.thread, { key, topic });
    pendingTopics.set(key, tr);
  }
  const placements = new Map(q.threads.map(t => [t.key, topicForThread(t, topics)]));
  const cardPlaces = new Map(q.cards.map(c => [c, topicForCard(c, topics, q.threads)]));
  // nextAfter can ask for the group of a card that has just left the queue.
  const placeOf = (c: Card) => cardPlaces.get(c) ?? topicForCard(c, topics, q.threads);
  const keyOf = (c: Card) => placeOf(c).key;
  // Keep a fileless topic tied to the conversation, even if its pane is reused.
  const sessionKey = (t: Thread) => "topic:~" + askerKey(askerOf(t));
  const threadTopicKey = (t: Thread) => {
    const place = placements.get(t.key)!;
    return place.topic ? place.key : sessionKey(t);
  };
  const topicKeyOf = (c: Card) => {
    const place = placeOf(c);
    if (place.topic || !c.from || c.party === "dispatcher") return place.key;
    const t = byKey.get(place.key);
    return t ? sessionKey(t) : "topic:~" + askerKey(c.from);
  };
  function topicAt(row: string): TopicContent | null {
    // Before the first list arrives, only the pane or headless id is known.
    const threadKey = row.startsWith("thread:") || row.startsWith("topic:~") ? row.slice(7) : "";
    const thread = byKey.get(threadKey);
    let key = thread ? threadTopicKey(thread) : pending.get(threadKey)?.key ?? row;
    if (!key.startsWith("topic:")) return null;
    // A session may have filed its first card since this view or its input opened.
    const topic = key.startsWith("topic:~")
      ? topics.find(t => t.sessions.some(s => !s.left && "topic:~" + askerKey(s) === key))
      : resolveTopic(key.slice(6), topics);
    if (topic) key = "topic:" + topic.id;
    const members = q.threads.filter(t => threadTopicKey(t) === key);
    const lead = (topic ? leads.get(topic.id) : members[0]) ?? null;
    const cards = q.cards.filter(c => topicKeyOf(c) === key).sort((a, b) =>
      Number(a.ships_unless) - Number(b.ships_unless) || Number(waitsOnOwner(b)) - Number(waitsOnOwner(a)) || rankCompare(a, b));
    const start = pendingTopics.get(key)?.start;
    const title = topic ? topicTitle(topic, lead ?? undefined) : lead?.title || start?.title || cards[0]?.from?.title || key.slice(7);
    return { key, title, topic, lead, liveCount: members.length, cards, ...(start && { starting: true }) };
  }
  const threadTitle = (t: Thread) => {
    const topic = placements.get(t.key)?.topic;
    return topic ? topicTitle(topic, leads.get(topic.id)) : t.title || t.key;
  };
  const live = (c: Card) => (q.known ? threadFor(c, q.threads) : null);
  // A closed topic's sessions leave the list: their waiting lines, sent traces, pinned rows and fold rows.
  const closed = (t: Thread) => !!placements.get(t.key)?.topic?.closed_at;
  // An existing filter can name a session or an old topic id. Compare the current topic on both sides.
  let view = q.view;
  if ("thread" in view) {
    const key = view.thread;
    const topic = key.startsWith("topic:") ? resolveTopic(key.slice(6), topics) : placements.get(key)?.topic;
    if (topic) view = { thread: "topic:" + topic.id };
  }
  // An open card always shows, whatever its topic's state: closing a topic hides only the rows of its sessions.
  const inV = (c: Card) => inView(c, view, keyOf);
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
  const gs = groups(visible, q.sort, keyOf, c => {
    const topic = placeOf(c).topic;
    return topic && topic.sessions.length > 1
      ? leads.get(topic.id)?.workspace ?? topic.sessions.at(-1)?.workspace ?? null
      : c.from?.workspace ?? null;
  });
  const hasWaiting = (cs: Card[]) => cs.some(waitsOnOwner);
  const ordered = [...gs.filter(g => hasWaiting(g.cards)), ...gs.filter(g => !hasWaiting(g.cards))];
  const flat = q.sort === "priority" || q.sort === "kind" || q.sort === "age";
  const shownThreads = new Set<string>();
  const viewThreads = q.threads.filter(t => "all" in view || ("workspace" in view
    ? t.workspace.id === view.workspace : placements.get(t.key)?.key === view.thread));
  const viewKeys = new Set(viewThreads.map(t => t.key));
  const keptLeft = new Set((q.kept ?? []).map(k => topicAt(k)?.lead?.key).filter((k): k is string => !!k && viewKeys.has(k)));
  const pinned = (t: Thread | null) => !!t && !!q.pinned?.(t);
  const traces = new Map((q.traces ?? []).filter(x => {
    const t = byKey.get(x.thread);
    if (t) return viewKeys.has(t.key) && !closed(t);
    const place = pending.get(x.thread);
    if (!place || place.topic?.closed_at) return false;
    return "all" in view || ("workspace" in view ? x.start?.workspace.id === view.workspace : view.thread === place.key || view.thread === x.thread);
  }).map(x => [x.thread, x]));
  const traceState = (x: QueueTrace, t: Thread | null) => ({ at: x.at, seen: x.seen, ...(!t && { pending: x.thread }) });
  /** Threads whose trace line went under their own group's header. */
  const traced = new Set<string>();
  const sentLine = (x: QueueTrace, t: Thread | null) => {
    traced.add(x.thread);
    // The trace line is the thread's row: its header above it is not a stop while it shows.
    push({ t: "sent", key: `thread:${x.thread}`, thread: t, ...(x.start && { started: true }), words: x.words, at: x.at, seen: x.seen });
  };

  for (const g of ordered) {
    const cards = [...g.cards.filter(waitsOnOwner), ...g.cards.filter(c => !waitsOnOwner(c))];
    const tk = keyOf(cards[0]);
    const topic = placeOf(cards[0]).topic;
    const t = (topic ? leads.get(topic.id) : byKey.get(tk)) ?? null;
    if (!flat) {
      if (t) shownThreads.add(t.key);
      const tr = traces.get(t?.key ?? pendingTopics.get(tk)?.thread ?? "");
      if (entries.length) push({ t: "gap" });
      push({
        t: "group",
        key: tr ? null : t ? `thread:${t.key}` : tk === YOU_ASKED ? null : topicKeyOf(cards[0]),
        group: g.key,
        title: topic ? topicTitle(topic, t ?? undefined) : tk === YOU_ASKED ? "You asked" : t?.title || g.label,
        thread: t,
        gone: tk !== YOU_ASKED && q.known && !t && !tr,
        cards: cards.length,
        workspace: q.sort === "workspace" ? (g.workspace?.name ?? "no workspace") : null,
        noCard: false,
        ...(tr && { sent: traceState(tr, t) }),
        ...(pinned(t) ? { pinned: true } : {}),
        ...(topic?.closed_at ? { closed: true } : {}),
      });
      if (tr) sentLine(tr, t);
    }
    for (const c of cards) {
      const t = live(c);
      groupOf.set(c.id, g.key);
      let place = null;
      if (flat) {
        const topic = placeOf(c).topic;
        place = topic ? topicTitle(topic, leads.get(topic.id)) : cardPlace(c, t);
      }
      push({ t: "card", key: `card:${c.id}`, card: c, group: g.key, thread: t, place });
    }
    if (!flat) {
      const members = topic ? q.threads.filter(th => placements.get(th.key)?.topic === topic) : t ? [t] : [];
      for (const member of members) {
        shownThreads.add(member.key);
        const trace = traces.get(member.key);
        if (trace && !traced.has(member.key)) sentLine(trace, member);
      }
    }
  }
  if (flat) for (const c of visible) {
    const t = live(c);
    if (t) shownThreads.add(t.key);
  }

  // Sent traces with no group of their own come after what waits on the owner; their threads are not listed twice.
  const lone = [...traces.values()].filter(x => !traced.has(x.thread));
  for (const x of lone) shownThreads.add(x.thread);

  // Threads that wait on the owner but filed no card, then sessions whose topic holds words you have not sent.
  const noCard = waitingThreads(viewThreads, q.since).filter(t => !shownThreads.has(t.key) && !closed(t));
  for (const t of noCard) {
    shownThreads.add(t.key);
    if (entries.length) push({ t: "gap" });
    push({ t: "group", key: null, group: t.key, title: threadTitle(t), thread: t, gone: false, cards: 0, workspace: q.sort === "workspace" ? t.workspace.name : null, noCard: true, ...(pinned(t) ? { pinned: true } : {}) });
    const s = q.summary(t);
    push({ t: "lastmsg", key: `thread:${t.key}`, thread: t, text: s ? s.needs.line || s.inflight || s.about : "", since: q.since.get(t.key) ?? null });
  }
  for (const k of keptLeft) {
    const t = byKey.get(k)!;
    if (shownThreads.has(t.key) || closed(t)) continue;
    shownThreads.add(t.key);
    if (entries.length) push({ t: "gap" });
    push({ t: "group", key: `thread:${t.key}`, group: t.key, title: threadTitle(t), thread: t, gone: false, cards: 0, workspace: null, noCard: false, ...(pinned(t) ? { pinned: true } : {}) });
  }

  // A topic with neither a live session nor an ordinary open card still has a home.
  if (!flat) for (const topic of topics) {
    const key = "topic:" + topic.id;
    if (topic.closed_at || leads.has(topic.id) || pendingTopics.has(key) || visible.some(c => keyOf(c) === key)) continue;
    const ws = topic.sessions.at(-1)?.workspace;
    if ("workspace" in q.view && ws?.id !== q.view.workspace) continue;
    if ("thread" in view && view.thread !== key) continue;
    if (entries.length) push({ t: "gap" });
    push({ t: "group", key, group: key, title: topic.title, thread: null, gone: q.known, cards: 0,
      workspace: q.sort === "workspace" ? ws?.name ?? null : null, noCard: false });
  }

  if (!entries.length) push({ t: "empty", text: q.known || q.cards.length ? "nothing waits on you" : "reading Corgi…" });

  for (const x of lone) {
    const t = byKey.get(x.thread) ?? null;
    const title = t ? threadTitle(t) : pending.get(x.thread)?.topic?.title || x.start?.title || x.thread;
    const workspace = t?.workspace ?? x.start?.workspace;
    push({ t: "gap" });
    push({ t: "group", key: null, group: x.thread, title, thread: t, gone: false, cards: 0, workspace: q.sort === "workspace" ? workspace?.name ?? null : null, noCard: false, sent: traceState(x, t), ...(pinned(t) ? { pinned: true } : {}) });
    sentLine(x, t);
  }

  // The folds.
  const shipped = q.cards
    .filter(c => c.ships_unless && c.from !== null && inV(c))
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.id < b.id ? 1 : -1));
  const about = (t: Thread) => q.summary(t)?.about ?? "";
  // Pinned threads that would be folded away get a block of their own above the folds, which do not count them.
  const pins = viewThreads.filter(t => !shownThreads.has(t.key) && !isWaiting(t) && pinned(t) && !closed(t));
  if (pins.length) {
    push({ t: "gap" });
    push({ t: "heading", text: "pinned" });
    for (const t of pins) {
      shownThreads.add(t.key);
      push({ t: "pinned", key: `thread:${t.key}`, thread: t, about: about(t) });
    }
  }
  const rest = viewThreads.filter(t => !shownThreads.has(t.key) && !isWaiting(t) && !closed(t));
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
    const group = placements.get(key)?.key ?? key;
    const cards = visible.filter(c => keyOf(c) === group).sort(rankCompare);
    return cards.find(waitsOnOwner) ?? cards[0];
  }
  function topicNames(includeFilelessCards = false): TopicName[] {
    const out: TopicName[] = [];
    const seen = new Set<string>();
    for (const t of q.threads) {
      const topic = placements.get(t.key)?.topic;
      const key = topic ? "topic:" + topic.id : sessionKey(t);
      if (seen.has(key)) continue;
      seen.add(key);
      const lead = (topic && leads.get(topic.id)) || t;
      out.push({ row: `thread:${lead.key}`, title: topic ? topicTitle(topic, lead) : t.title || t.key, lead, workspace: lead.workspace.name });
    }
    for (const topic of topics) {
      if (seen.has("topic:" + topic.id)) continue;
      out.push({ row: "topic:" + topic.id, title: topic.title, lead: null, workspace: topic.sessions.at(-1)?.workspace?.name ?? null });
    }
    if (includeFilelessCards) for (const c of q.cards) {
      if (!c.from || c.party === "dispatcher" || placeOf(c).topic) continue;
      const key = topicKeyOf(c);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ row: key, title: placeOf(c).title, lead: null, workspace: c.from.workspace?.name ?? null });
    }
    return out;
  }
  return { entries, order, waiting, groupOf, keyOf, inView: inV, bestForThread, topicAt, topicKeyOf, topicNames };
}
