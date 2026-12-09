import { describe, expect, test } from "bun:test";
import type { Card, Kind, Priority } from "./cards";
import { YOU_ASKED, groupKey, groups, inView, nextCard, rankCompare, waitsOnOwner } from "./order";

const T0 = Date.parse("2026-12-08T12:00:00Z");
let n = 0;
/** A card from thread `t` (session s-t, pane = t, workspace ws) filed `min` minutes before T0. */
function c(t: number | null, prio: Priority, kind: Kind | null, min: number, over: Partial<Card> = {}): Card {
  const id = over.id ?? `c${String(++n).padStart(3, "0")}`;
  const ws = t === null ? null : t < 10 ? { id: 1, name: "cubarium" } : { id: 2, name: "atlas" };
  return {
    id,
    created: new Date(T0 - min * 60_000).toISOString(),
    origin: t === null ? "owner" : "agent",
    party: t === null ? "dispatcher" : "thread",
    from: t === null ? null : { pane: t, headless: null, provider: "claude", session: `s-${t}`, workspace: ws, cwd: "/w", title: `thread ${t}` },
    kind,
    priority: prio,
    priority_by: "agent",
    question: id,
    options: [],
    pick: null,
    blocks: "",
    pictures: [],
    ships_unless: false,
    messages: [],
    turn: "owner",
    ...over,
  };
}
const ids = (cs: Card[]) => cs.map(x => x.id);

describe("rank", () => {
  test("priority, then kind (no kind last), then the oldest, then id", () => {
    const cards = [
      c(1, "normal", "look", 300, { id: "look-old" }),
      c(1, "low", "approval", 999, { id: "low" }),
      c(1, "normal", null, 999, { id: "nokind" }),
      c(1, "high", "look", 1, { id: "high" }),
      c(1, "normal", "chore", 1, { id: "chore" }),
      c(1, "normal", "look", 5, { id: "look-new-b" }),
      c(1, "normal", "look", 5, { id: "look-new-a" }),
      c(1, "normal", "direction", 2, { id: "direction" }),
    ];
    expect(ids([...cards].sort(rankCompare))).toEqual(["high", "chore", "direction", "look-old", "look-new-a", "look-new-b", "nokind", "low"]);
  });

  test("what waits on the owner: the owner's turn, and not a shipped pick", () => {
    expect(waitsOnOwner(c(1, "normal", "look", 1))).toBe(true);
    expect(waitsOnOwner(c(1, "normal", "look", 1, { turn: "agent" }))).toBe(false);
    expect(waitsOnOwner(c(1, "normal", "look", 1, { ships_unless: true }))).toBe(false);
  });
});

describe("groups", () => {
  const a1 = c(1, "normal", "look", 10, { id: "a1" }),
    a2 = c(1, "high", "direction", 5, { id: "a2" }),
    b1 = c(2, "normal", "chore", 30, { id: "b1" }),
    x1 = c(12, "low", "look", 90, { id: "x1" }),
    you = c(null, "normal", null, 1, { id: "you" });
  const all = [a1, b1, x1, you, a2];

  test("by thread: groups ordered by their best card, cards ranked within; the owner's cards are You asked", () => {
    const g = groups(all);
    expect(g.map(x => x.key)).toEqual(["claude:s-1", "claude:s-2", YOU_ASKED, "claude:s-12"]);
    expect(g.map(x => ids(x.cards))).toEqual([["a2", "a1"], ["b1"], ["you"], ["x1"]]);
    expect(g[2].label).toBe("You asked");
    expect(g[0]).toMatchObject({ label: "thread 1", workspace: { id: 1, name: "cubarium" } });
  });

  test("flat sorts: priority, kind, age", () => {
    expect(groups(all, "priority").map(x => ids(x.cards))).toEqual([["a2", "b1", "a1", "you", "x1"]]);
    expect(groups(all, "kind").map(x => ids(x.cards))).toEqual([["b1", "a2", "a1", "x1", "you"]]);
    expect(groups(all, "age").map(x => ids(x.cards))).toEqual([["x1", "b1", "a1", "a2", "you"]]);
  });

  test("by workspace (by name, none last), then thread", () => {
    const g = groups(all, "workspace");
    expect(g.map(x => [x.workspace?.name ?? null, ids(x.cards)])).toEqual([
      ["atlas", ["x1"]],
      ["cubarium", ["a2", "a1"]],
      ["cubarium", ["b1"]],
      [null, ["you"]],
    ]);
  });

  test("no cards, no groups; a caller's key function groups by it", () => {
    expect(groups([])).toEqual([]);
    expect(groups(all, "thread", x => (x.from?.workspace?.name ?? "none")).map(x => x.key)).toEqual(["cubarium", "none", "atlas"]);
  });
});

describe("the next card", () => {
  test("stays with the thread until it has none; a high card elsewhere cuts in", () => {
    const a1 = c(1, "normal", "look", 10, { id: "a1" }),
      a2 = c(1, "low", "look", 99, { id: "a2" }),
      b1 = c(2, "normal", "approval", 300, { id: "b1" }),
      waitingOnAgent = c(1, "high", "look", 999, { id: "w", turn: "agent" });
    const k1 = groupKey(a1);
    expect(nextCard([a1, a2, b1, waitingOnAgent], k1)?.id).toBe("a1"); // b1 ranks higher, but the thread's run continues
    expect(nextCard([a2, b1], k1)?.id).toBe("a2");
    expect(nextCard([b1, c(3, "normal", "look", 1, { id: "z" })], k1)?.id).toBe("b1"); // nothing left here: the best group
    const h = c(2, "high", "look", 1, { id: "h" });
    expect(nextCard([a1, h], k1)?.id).toBe("h");
    // The current thread's own high card is not cut in on by a younger high elsewhere...
    const ah = c(1, "high", "look", 5, { id: "ah" });
    expect(nextCard([ah, h], k1)?.id).toBe("ah");
    // ...but is by an older one, which outranks it.
    expect(nextCard([ah, c(2, "high", "look", 50, { id: "older" })], k1)?.id).toBe("older");
    expect(nextCard([waitingOnAgent], k1)).toBeNull();
    expect(nextCard([a1, b1], null)?.id).toBe("b1"); // no current thread: the best card
  });
});

describe("views", () => {
  test("everything, a workspace, a thread", () => {
    const a = c(1, "normal", "look", 1),
      x = c(12, "normal", "look", 1),
      you = c(null, "normal", null, 1);
    expect([a, x, you].map(k => inView(k, { all: true }))).toEqual([true, true, true]);
    expect([a, x, you].map(k => inView(k, { workspace: 2 }))).toEqual([false, true, false]);
    expect([a, x, you].map(k => inView(k, { thread: "claude:s-1" }))).toEqual([true, false, false]);
    expect(inView(you, { thread: YOU_ASKED })).toBe(true);
  });
});
