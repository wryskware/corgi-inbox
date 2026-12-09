// Independent tests of the order and views (docs/design/PLAN-redesign.md, "Decided" →
// "The next card stays with the thread", and "# Build contract" → "Order and
// views"). Pure functions over hand-made cards; the expected orders are worked
// out by hand from the rank: priority, then kind (approval, chore, direction,
// look, none), then the oldest `created`, then id.
import { describe, expect, test } from "bun:test";
import type { Asker, Card, Kind, Priority } from "./cards";
import { YOU_ASKED, groupKey, groups, inView, nextCard } from "./order";

const asker = (pane: number, ws: { id: number; name: string } | null): Asker => ({
  pane,
  headless: null,
  provider: "claude",
  session: `s-${pane}`,
  workspace: ws,
  cwd: "/w",
  title: `thread ${pane}`,
});
const MAIN = { id: 1, name: "main" };
const SIDE = { id: 2, name: "side" };

const t = (min: number) => new Date(Date.UTC(2026, 11, 8, 9, min)).toISOString();

function card(id: string, o: { pane: number | null; priority: Priority; kind: Kind | null; min: number; ws?: { id: number; name: string } | null }): Card {
  const owners = o.pane === null;
  return {
    id,
    created: t(o.min),
    origin: owners ? "owner" : "agent",
    party: owners ? "dispatcher" : "thread",
    from: owners ? null : asker(o.pane!, o.ws === undefined ? MAIN : o.ws),
    kind: o.kind,
    priority: o.priority,
    priority_by: "agent",
    question: `${id}?`,
    options: [],
    pick: null,
    blocks: "",
    pictures: [],
    ships_unless: false,
    messages: [],
    turn: "owner",
  };
}

// Thread A (pane 1, main), thread B (pane 2, main), thread C (pane 3, side), and one card the owner opened.
const a1 = card("a1", { pane: 1, priority: "normal", kind: "look", min: 10 });
const a2 = card("a2", { pane: 1, priority: "low", kind: "approval", min: 1 });
const b1 = card("b1", { pane: 2, priority: "normal", kind: "approval", min: 20 });
const b2 = card("b2", { pane: 2, priority: "high", kind: "look", min: 30 });
const c1 = card("c1", { pane: 3, priority: "normal", kind: "direction", min: 5, ws: SIDE });
const c2 = card("c2", { pane: 3, priority: "normal", kind: "direction", min: 2, ws: SIDE });
const c3 = card("c3", { pane: 3, priority: "normal", kind: "chore", min: 50, ws: SIDE });
const y1 = card("y1", { pane: null, priority: "normal", kind: null, min: 0 });
const ALL = [a2, y1, c1, b1, a1, c3, b2, c2]; // shuffled on purpose

const ids = (cs: Card[]) => cs.map(c => c.id);
const flat = (gs: { cards: Card[] }[]) => gs.flatMap(g => g.cards);

describe("groups by thread (the default sort)", () => {
  test("groups ordered by their best card, cards ranked within each, the owner's cards in You asked", () => {
    const gs = groups(ALL, "thread");
    // Best cards: B's b2 (high) > C's c3 (normal chore) > A's a1 (normal look) > You asked's y1 (normal, no kind).
    expect(gs.map(g => ids(g.cards))).toEqual([
      ["b2", "b1"], // high before normal, even though b1 is an approval
      ["c3", "c2", "c1"], // chore before direction; then the older direction first
      ["a1", "a2"], // normal look before low approval
      ["y1"], // no kind ranks after look, even as the oldest card of all
    ]);
    expect(gs[3].key).toBe(YOU_ASKED);
    expect(gs[0].key).toBe(groupKey(b1));
    expect(new Set(gs.map(g => g.key)).size).toBe(4);
  });

  test("the same priority, kind and time fall back to the id", () => {
    const x = card("x-b", { pane: 1, priority: "normal", kind: "look", min: 3 });
    const y = card("x-a", { pane: 1, priority: "normal", kind: "look", min: 3 });
    expect(ids(flat(groups([x, y], "thread")))).toEqual(["x-a", "x-b"]);
  });

  test("no cards, no groups", () => {
    expect(groups([], "thread")).toEqual([]);
  });
});

describe("the other sorts", () => {
  const P = { high: 0, normal: 1, low: 2 } as const;
  const K = (k: Kind | null) => (k === null ? 4 : ["approval", "chore", "direction", "look"].indexOf(k));
  const nonDecreasing = (xs: number[]) => xs.every((x, i) => i === 0 || xs[i - 1] <= x);

  test("priority, kind and age are each one flat list of every card, led by that key", () => {
    for (const sort of ["priority", "kind", "age"] as const) {
      const gs = groups(ALL, sort);
      expect(gs).toHaveLength(1);
      expect(ids(gs[0].cards).sort()).toEqual(ids(ALL).sort());
    }
    expect(nonDecreasing(flat(groups(ALL, "priority")).map(c => P[c.priority]))).toBe(true);
    expect(nonDecreasing(flat(groups(ALL, "kind")).map(c => K(c.kind)))).toBe(true);
    // Age: the oldest first, whatever the priority.
    expect(ids(flat(groups(ALL, "age")))).toEqual(["y1", "a2", "c2", "c1", "a1", "b1", "b2", "c3"]);
  });

  test("workspace: each workspace's cards together, each thread's together inside it, none empty", () => {
    const gs = groups(ALL, "workspace");
    expect(gs.every(g => g.cards.length > 0)).toBe(true);
    const order = flat(gs);
    expect(ids(order).sort()).toEqual(ids(ALL).sort());
    const together = (keyOf: (c: Card) => string) => {
      const seen: string[] = [];
      for (const c of order) {
        const k = keyOf(c);
        if (seen.at(-1) !== k) {
          expect(seen).not.toContain(k); // a key that comes back later was split
          seen.push(k);
        }
      }
    };
    together(c => String(c.from?.workspace?.id ?? "none"));
    together(c => groupKey(c));
  });
});

describe("the next card after an answer", () => {
  const A = groupKey(a1);

  test("stays with the thread, even when a normal card elsewhere ranks higher", () => {
    // b1 (normal approval) and the c cards outrank a1 (normal look), but only a high card cuts in.
    const cards = [a1, a2, b1, c1, c2, c3, y1];
    expect(nextCard(cards, A)?.id).toBe("a1");
  });

  test("stays with the thread on its low card while normal ones wait elsewhere", () => {
    expect(nextCard([a2, b1, c3, y1], A)?.id).toBe("a2");
  });

  test("a high card from another thread cuts in", () => {
    expect(nextCard([a1, a2, b1, b2, c3], A)?.id).toBe("b2");
  });

  test("a high card elsewhere that does not outrank the thread's own high card does not cut in", () => {
    const aHigh = card("a-high", { pane: 1, priority: "high", kind: "approval", min: 40 });
    const bHigh = card("b-high", { pane: 2, priority: "high", kind: "look", min: 0 });
    expect(nextCard([aHigh, a1, bHigh, b1], A)?.id).toBe("a-high");
  });

  test("with nothing left in the thread, the best card of the best group", () => {
    expect(nextCard([b1, c1, c2, c3, y1], A)?.id).toBe("b1");
    expect(nextCard([b1, b2, c3], A)?.id).toBe("b2");
    expect(nextCard([y1, c1], null)?.id).toBe("c1");
  });

  test("nothing at all: no card", () => {
    expect(nextCard([], A)).toBeNull();
  });
});

describe("views", () => {
  test("everything, one workspace, or one thread", () => {
    expect(ALL.every(c => inView(c, { all: true }))).toBe(true);
    expect(ids(ALL.filter(c => inView(c, { workspace: 1 }))).sort()).toEqual(["a1", "a2", "b1", "b2"]);
    expect(ids(ALL.filter(c => inView(c, { workspace: 2 }))).sort()).toEqual(["c1", "c2", "c3"]);
    expect(ids(ALL.filter(c => inView(c, { thread: groupKey(c3) }))).sort()).toEqual(["c1", "c2", "c3"]);
    expect(ids(ALL.filter(c => inView(c, { thread: YOU_ASKED })))).toEqual(["y1"]);
  });
});
