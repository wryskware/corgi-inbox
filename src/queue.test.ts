import { describe, expect, test } from "bun:test";
import type { Topic } from "./topics";
import { buildQueue, FOLD_QUIET, FOLD_SHIPPED, FOLD_WORKING, type QueueInput } from "./queue";
import { agentCard, ownerCard, t10, t7, t8, t9 } from "../test/cards_fixture";
import { thread } from "../test/helpers";

const input = (over: Partial<QueueInput>): QueueInput => ({
  cards: [],
  threads: [t7, t8, t9, t10],
  known: true,
  since: new Map(),
  summary: () => null,
  view: { all: true },
  sort: "thread",
  open: { shipped: false, working: false, quiet: false },
  ...over,
});

describe("the queue", () => {
  test("threads are the groups, a high card's group first; waiting-on-the-thread cards last within it", () => {
    const a = agentCard(t7);
    const theirs = agentCard(t7, { turn: "agent" });
    const high = agentCard(t8, { priority: "high", blocks: "x" });
    const q = buildQueue(input({ cards: [a, theirs, high] }));
    const shape = q.entries.filter(e => (e.t === "group" && !e.noCard) || e.t === "card").map(e => (e.t === "group" ? `# ${e.title}` : (e as any).card.id));
    expect(shape).toEqual(["# Weekly check-in", high.id, "# Lake drawdown", a.id, theirs.id]);
    expect(q.waiting.map(c => c.id).sort()).toEqual([a.id, high.id].sort());
  });

  test("a thread that waits with no card has its own group with its last message", () => {
    const q = buildQueue(input({ summary: t => (t.key === "pane:9" ? { about: "rigs", inflight: "", needs: { kind: "question", line: "start walk cycles?" } } : null) }));
    const last = q.entries.find(e => e.t === "lastmsg");
    expect(last).toMatchObject({ key: "thread:pane:9", text: "start walk cycles?" });
    expect(q.order).toContain("thread:pane:9");
  });

  test("a thread's row opens its card in view; a shipped pick, or a card outside the view, is not one", () => {
    const shipped = agentCard(t9, { ships_unless: true });
    expect(buildQueue(input({ cards: [shipped] })).bestForThread(t9.key)).toBeUndefined();
    const asked = agentCard(t9);
    expect(buildQueue(input({ cards: [shipped, asked] })).bestForThread(t9.key)?.id).toBe(asked.id);
    // The thread moved to another workspace after it filed: the card is not in that workspace's view.
    const moved = { ...t9, workspace: t8.workspace };
    const q = buildQueue(input({ threads: [moved], view: { workspace: moved.workspace.id }, cards: [asked] }));
    expect(q.order).toContain(`thread:${moved.key}`);
    expect(q.bestForThread(moved.key)).toBeUndefined();
  });

  test("cards the owner opened sit under You asked; ships-unless cards only under the fold", () => {
    const o = ownerCard();
    const s = agentCard(t7, { kind: "look", ships_unless: true });
    const q = buildQueue(input({ cards: [o, s] }));
    const g = q.entries.find(e => e.t === "group" && e.title === "You asked");
    expect(g).toBeTruthy();
    expect(q.entries.some(e => e.t === "card" && e.card.id === s.id)).toBe(false);
    const folds = q.entries.find(e => e.t === "folds") as any;
    expect(folds.items.map((i: any) => i.key)).toEqual([FOLD_SHIPPED, FOLD_WORKING, FOLD_QUIET]);
    const open = buildQueue(input({ cards: [o, s], open: { shipped: true, working: true, quiet: true } }));
    expect(open.order).toContain(`shipped:${s.id}`);
    expect(open.order).toContain("thread:pane:10"); // working, no card
    expect(open.order).toContain("thread:pane:8"); // idle, no card
  });

  test("the view narrows cards and threads to a workspace or one thread", () => {
    const a = agentCard(t7),
      b = agentCard(t8);
    const ws = buildQueue(input({ cards: [a, b], view: { workspace: 2 } }));
    expect(ws.waiting.map(c => c.id)).toEqual([b.id]);
    const one = buildQueue(input({ cards: [a, b], view: { thread: "pane:7" } }));
    expect(one.waiting.map(c => c.id)).toEqual([a.id]);
    expect(one.entries.some(e => e.t === "folds")).toBe(false); // every other thread is out of view
  });

  test("a flat sort has no thread headers and names each card's thread", () => {
    const a = agentCard(t7, { kind: "look" }),
      b = agentCard(t8, { kind: "approval", priority: "high" });
    const q = buildQueue(input({ cards: [a, b], sort: "kind" }));
    const cards = q.entries.filter(e => e.t === "card") as any[];
    expect(cards.map(c => c.card.id)).toEqual([b.id, a.id]);
    expect(cards[0].place).toBe("Weekly check-in");
    expect(q.entries.some(e => e.t === "group" && e.cards > 0)).toBe(false);
  });

  test("a card whose thread is gone stays in a group that says so", () => {
    const gone = agentCard(thread({ key: "pane:99", pane: 99, session: "s-99", title: "Old thread" }));
    const q = buildQueue(input({ cards: [gone] }));
    // With no live session the header is the topic's own row: Enter on it opens the topic.
    expect(q.entries.find(e => e.t === "group")).toMatchObject({ title: "Old thread", gone: true, key: expect.stringMatching(/^topic:/) });
  });

  test("a session whose topic holds words you have not sent keeps its header in the list, with no row of its own", () => {
    const q = buildQueue(input({ kept: ["topic:~claude:s-8"] }));
    expect(q.order).toContain("thread:pane:8");
    expect(q.entries.filter(e => "thread" in e && e.thread?.key === "pane:8").map(e => e.t)).toEqual(["group"]);
    expect(q.order.some(k => k.startsWith("draft:"))).toBe(false);
  });
});

test("one topic header follows the last live recipient, even with a gone filer", () => {
  const first = agentCard(t7);
  const second = agentCard(t8);
  const topic: Topic = {
    id: "lake", created: first.created, title: "Stored", title_by: "auto",
    sessions: [first, second].map(c => ({ ...c.from!, joined: c.created })),
  };
  const options = { topics: [topic], cards: [first, second], threads: [t7, t8] };
  const headers = (q: ReturnType<typeof buildQueue>) => q.entries.filter(e => e.t === "group");
  expect(headers(buildQueue(input(options)))).toMatchObject([{ cards: 2, title: t8.title, thread: t8 }]);
  first.messages.push({ from: "owner", text: "yes", reached: true, at: "2027-01-01T00:00:00Z" });
  const q = buildQueue(input(options));
  expect(headers(q)).toMatchObject([{ cards: 2, title: t7.title, thread: t7, key: "thread:pane:7" }]);
  expect(q.entries.find(e => e.t === "card" && e.card === second)).toMatchObject({ thread: t8 });
  expect(q.bestForThread(t7.key)).toBe(first);
  expect(headers(buildQueue(input({ ...options, sort: "workspace" })))).toHaveLength(1);
  topic.title_by = "owner";
  const gone = buildQueue(input({ ...options, threads: [t8] }));
  expect(headers(gone)).toMatchObject([{ title: "Stored", thread: t8, gone: false, cards: 2 }]);
  expect(gone.entries.find(e => e.t === "card" && e.card === first)).toMatchObject({ thread: null });
  expect(headers(buildQueue(input({ ...options, threads: [] })))).toMatchObject([{ title: "Stored", key: "topic:lake", gone: true }]);
});
