// Independent tests of POP, from docs/reference.md ("A new card opens by itself" under "Screen", the Ctrl+G row
// under "Keys", `WHISTLE_POP` under "Settings"), not from the code:
// - a card that came in (new from an agent, or back to you with an agent's reply) opens by itself once the list has
//   sat untouched for the idle time; the best of several opens; never with a card or topic open, words on the bottom
//   line, after a key on the list since it came in, twice, for a pick that ships unless you object, outside the view,
//   or with the setting off;
// - the guard: for `POP_GUARD_MS` after a card opened by itself, keys are dropped (no answer, no pick, no close);
// - Ctrl+G: the best waiting card from the list, the next in rank in a card, round again; notes when there is no
//   other; typed words stay; never a card on its agent's turn; from a topic;
// - `popIdleFrom`, the reading of `WHISTLE_POP`.
// Driven through `App` with raw bytes (test/indep_harness.ts) on a clock the test sets by hand, and calling
// `loadCards()` as the folder watch does; one test runs the real tick on the real clock.
import { afterEach, describe, expect, test } from "bun:test";
import { ALT_ENTER, cleanAll, DEFAULT_THREADS, DOWN, ENTER, ESC, harness, settle, until, type Harness, type LiveThread } from "../test/indep_harness";
import { POP_GUARD_MS, POP_IDLE_MS, popIdleFrom } from "./app";

afterEach(cleanAll);

const CTRL_G = "\x07";
const CTRL_F = "\x06";

const T0 = Math.floor(Date.now() / 60_000) * 60_000;
let clock = T0;
const at = (ms: number) => (clock = T0 + ms);

/** A tab on the hand clock, set to T0; the auto-open on with `popIdleMs` (the exported default when not given). */
function tab(o: { popIdleMs?: number | null; threads?: LiveThread[] } = {}) {
  clock = T0;
  return harness({ now: () => clock, popIdleMs: o.popIdleMs === undefined ? POP_IDLE_MS : o.popIdleMs, ...(o.threads ? { threads: o.threads } : {}) });
}

/** The tab ready with the list showing: Esc out of the card it opened at start, at the current clock. */
async function onList(h: Harness) {
  await h.ready();
  if (h.openId()) await h.keys(ESC);
  expect(h.openId()).toBeNull();
  expect(topicKey(h)).toBeNull();
}

/** What the folder watch does when a card file changes. */
async function load(h: Harness) {
  h.app.loadCards();
  await settle();
  h.app.draw();
}

const topicKey = (h: Harness) => h.app.view().open?.topic?.key ?? null;
const high = { priority: "high" as const, blocks: "the drawdown schedule" };

describe("a new card opens by itself on an idle list", () => {
  test("with the default idle time: a card filed 1 s after Esc is closed at 2.9 s and open at 3.1 s", async () => {
    const h = tab();
    // The setting not given at all: the exported default applies (not "off").
    delete (h.app.d as any).popIdleMs;
    await onList(h); // Esc at T0
    at(1000);
    const c = h.file(7);
    await load(h);
    expect(h.openId()).toBeNull();
    at(POP_IDLE_MS - 100);
    await load(h);
    expect(h.openId()).toBeNull();
    at(POP_IDLE_MS + 100);
    await load(h);
    expect(h.openId()).toBe(c.id);
  });

  test("a card that comes back to you with an agent's reply opens by itself too", async () => {
    const h = tab();
    h.corgi.hold = false;
    const c = h.file(7, { options: [], pick: null, kind: "chore" });
    await h.ready();
    expect(h.openId()).toBe(c.id);
    await h.keys("which bucket?" + ALT_ENTER);
    await until("the card to wait on the agent", () => h.store.get(c.id)?.turn === "agent");
    if (h.openId()) await h.keys(ESC);
    expect(h.openId()).toBeNull();
    at(1000);
    h.store.reply(c.id, { text: "The blue one." }, h.asker(7));
    await load(h);
    expect(h.store.get(c.id)?.turn).toBe("owner");
    expect(h.openId()).toBeNull(); // not idle long enough yet
    at(POP_IDLE_MS + 500);
    await load(h);
    expect(h.openId()).toBe(c.id);
  });

  test("of several new cards, the high one opens, though it was filed after a normal one", async () => {
    const h = tab();
    await onList(h);
    at(500);
    h.file(7, { question: "Normal one?" });
    await load(h);
    at(1000);
    const hi = h.file(8, { question: "High one?", ...high });
    at(POP_IDLE_MS + 1000);
    await load(h);
    expect(h.openId()).toBe(hi.id);
  });

  test("never while a card or a topic is open, whatever comes in, however long", async () => {
    // A card open: the one the tab opened at start.
    const h = tab();
    const a = h.file(7, { question: "Open one?" });
    await h.ready();
    expect(h.openId()).toBe(a.id);
    at(1000);
    h.file(8, { question: "High newcomer?", ...high });
    for (const t of [1000, POP_IDLE_MS * 10, 3_600_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBe(a.id);
    }
    // A topic open: typing on a session's row with no card opens its topic.
    const g = tab();
    await onList(g);
    g.app.screen.select("thread:pane:8");
    await g.keys("w");
    const topic = topicKey(g);
    expect(topic).not.toBeNull();
    at(1000);
    g.file(7, { question: "While the topic is open?" });
    for (const t of [1000, POP_IDLE_MS * 10, 3_600_000]) {
      at(t);
      await load(g);
      expect(g.openId()).toBeNull();
      expect(topicKey(g)).toBe(topic);
    }
  });

  test("never while words are typed on the list's bottom line", async () => {
    const h = tab();
    await onList(h);
    await h.keys("half a thought");
    at(1000);
    h.file(7);
    for (const t of [POP_IDLE_MS + 1000, 3_600_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBeNull();
    }
    expect(h.sink.text()).toContain("half a thought");
  });

  test("a Down-arrow on the list after a card came in keeps it a line for good; a later new card still opens", async () => {
    const h = tab();
    await onList(h);
    at(1000);
    const seen = h.file(7, { question: "Seen in the list?" });
    await load(h);
    at(2000);
    await h.keys(DOWN);
    for (const t of [2000 + POP_IDLE_MS + 1000, 3_600_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBeNull();
    }
    expect(h.where(seen.id)).toBe("open");
    // The key made that card seen; it did not turn the opening off.
    at(3_601_000);
    const later = h.file(8, { question: "Came in later?" });
    await load(h);
    expect(h.openId()).toBe(later.id);
  });

  test("a card that came in while another card was open does not open after you Esc back to the list", async () => {
    const h = tab();
    const a = h.file(7, { question: "Open one?" });
    await h.ready();
    expect(h.openId()).toBe(a.id);
    at(1000);
    h.file(8, { question: "Came in under the open card?" });
    await load(h);
    at(2000);
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    for (const t of [2000 + POP_IDLE_MS + 1000, 3_600_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBeNull();
    }
  });

  test("at most once: after Esc out of a card that opened by itself, it does not open again", async () => {
    const h = tab();
    await onList(h);
    at(1000);
    const c = h.file(7);
    at(POP_IDLE_MS + 1000);
    await load(h);
    expect(h.openId()).toBe(c.id);
    at(POP_IDLE_MS + 1000 + POP_GUARD_MS + 500);
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    for (const t of [POP_IDLE_MS * 10, 3_600_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBeNull();
    }
    expect(h.where(c.id)).toBe("open"); // still waiting on you, as a line
  });

  test("a pick that ships unless you object never opens by itself; a normal card after it does", async () => {
    const h = tab();
    await onList(h);
    at(1000);
    h.file(7, { kind: "look", ships_unless: true, question: "Ships unless?" });
    for (const t of [POP_IDLE_MS + 1000, 3_600_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBeNull();
    }
    const normal = h.file(8, { question: "A normal one?" });
    await load(h);
    expect(h.openId()).toBe(normal.id);
  });

  test("a card outside the current view does not open; one inside it does", async () => {
    const h = tab({ threads: [{ pane: 7, title: "Lake drawdown" }, { pane: 8, title: "Weekly check-in", workspace: 2 }] });
    const a = h.file(7, { question: "In the main workspace?" });
    await h.ready();
    expect(h.openId()).toBe(a.id);
    await h.keys(ESC); // the card's row selected
    await h.keys(CTRL_F); // the view: the selected row's workspace (main; pane 8 is in the second)
    at(1000);
    h.file(8, { question: "In the second workspace?", ...high });
    at(POP_IDLE_MS + 1000);
    await load(h);
    expect(h.openId()).toBeNull();
    const inside = h.file(7, { question: "Also in main?" });
    await load(h);
    expect(h.openId()).toBe(inside.id);
  });

  test("with popIdleMs null nothing ever opens by itself", async () => {
    const h = tab({ popIdleMs: null });
    await onList(h);
    at(1000);
    h.file(7, high);
    for (const t of [POP_IDLE_MS + 1000, 3_600_000, 86_400_000]) {
      at(t);
      await load(h);
      expect(h.openId()).toBeNull();
    }
  });

  test("the real tick opens it when the idle time ends with no card file changing", async () => {
    // The real clock for this one: the tick is a real interval.
    const h = harness({ popIdleMs: 600 });
    h.app.d.stdin = { on() {}, off() {}, isTTY: false } as any;
    (h.app.d as any).corgiBin = "/bin/true";
    h.app.start();
    try {
      await onList(h);
      const c = h.file(7);
      await load(h);
      expect(h.openId()).toBeNull(); // a few ms after Esc
      await until("the card to open on the tick", () => h.openId() === c.id, 3000);
    } finally {
      (h.app as any).stop();
    }
  });
});

describe("the guard after a card opened by itself", () => {
  /** On the list, a card filed and opened by itself; returns the card and when it opened. */
  async function popped(h: Harness, over: Parameters<Harness["file"]>[1] = {}) {
    await onList(h);
    at(1000);
    const c = h.file(7, over);
    const when = at(POP_IDLE_MS + 1000);
    await load(h);
    expect(h.openId()).toBe(c.id);
    return { c, when };
  }

  test("a digit, Enter and Esc within the guard do nothing; after it, keys work again", async () => {
    const h = tab();
    const { c, when } = await popped(h);
    clock = when + 100;
    await h.keys("1");
    clock = when + 300;
    await h.keys(ENTER);
    clock = when + 500;
    await h.keys(ESC);
    clock = when + POP_GUARD_MS - 1;
    await h.keys(ESC);
    expect(h.openId()).toBe(c.id);
    expect(h.where(c.id)).toBe("open");
    expect(h.corgi.messages()).toHaveLength(0);
    clock = when + POP_GUARD_MS + 1;
    // The "1" was not taken as a pick: Enter on the card has nothing to send.
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(0);
    expect(h.where(c.id)).toBe("open");
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
  });

  test("Enter within the guard does not close a report as seen; after the guard it does", async () => {
    const h = tab();
    const { c, when } = await popped(h, { kind: "report", options: [], pick: null, question: "Drawdown finished." });
    clock = when + 500;
    await h.keys(ENTER);
    expect(h.where(c.id)).toBe("open");
    expect(h.openId()).toBe(c.id);
    clock = when + POP_GUARD_MS + 1;
    await h.keys(ENTER);
    await until("the report to close as seen", () => h.where(c.id) !== "open");
    expect(h.corgi.messages()).toHaveLength(0);
  });
});

describe("Ctrl+G", () => {
  /** Three waiting cards, the high one filed second: rank order is high, then the older normal, then the younger. */
  function three(h: Harness) {
    const n1 = h.file(7, { question: "Older normal?" });
    const hi = h.file(7, { question: "The high one?", ...high });
    const n2 = h.file(8, { question: "Younger normal?" });
    return { n1, hi, n2 };
  }

  test("from the list it opens the card the tab opens at start; again, the next in rank, and round to the first", async () => {
    const h = tab({ popIdleMs: null });
    const { n1, hi, n2 } = three(h);
    await h.ready();
    const atStart = h.openId();
    expect(atStart).toBe(hi.id);
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    const visited: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      await h.keys(CTRL_G);
      visited.push(h.openId());
    }
    expect(visited).toEqual([atStart, n1.id, n2.id, hi.id]);
  });

  test("with the only waiting card open it changes nothing and says no other waits; with none it says none waits", async () => {
    const h = tab({ popIdleMs: null });
    const only = h.file(7);
    await h.ready();
    expect(h.openId()).toBe(only.id);
    await h.keys(CTRL_G);
    expect(h.openId()).toBe(only.id);
    expect(h.sink.text()).toContain("no other card waits on you");

    const g = tab({ popIdleMs: null });
    await onList(g);
    await g.keys(CTRL_G);
    expect(g.openId()).toBeNull();
    expect(g.sink.text()).toContain("no card waits on you");
  });

  test("words typed in a card stay with that card, and words on the list's bottom line stay there", async () => {
    const h = tab({ popIdleMs: null });
    const { n1, hi } = three(h);
    await h.ready();
    expect(h.openId()).toBe(hi.id);
    await h.keys("draft for the high one");
    await h.keys(CTRL_G);
    expect(h.openId()).toBe(n1.id);
    expect(h.sink.text()).not.toContain("draft for the high one"); // not carried into the next card's input
    await h.keys(CTRL_G + CTRL_G);
    expect(h.openId()).toBe(hi.id);
    expect(h.sink.text()).toContain("draft for the high one");
    expect(h.corgi.messages()).toHaveLength(0);

    const g = tab({ popIdleMs: null });
    three(g);
    await onList(g);
    await g.keys("words on the list");
    await g.keys(CTRL_G);
    expect(g.openId()).not.toBeNull();
    await g.keys(ESC);
    expect(g.openId()).toBeNull();
    expect(g.sink.text()).toContain("words on the list");
  });

  test("it never opens a card that waits on its agent", async () => {
    const h = tab({ popIdleMs: null });
    const { n1, hi, n2 } = three(h);
    h.corgi.hold = false;
    await h.ready();
    expect(h.openId()).toBe(hi.id);
    await h.keys("what does it cost?" + ALT_ENTER);
    await until("the high card to wait on the agent", () => h.store.get(hi.id)?.turn === "agent");
    if (h.openId()) await h.keys(ESC);
    expect(h.openId()).toBeNull();
    const visited: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      await h.keys(CTRL_G);
      visited.push(h.openId());
    }
    expect(visited).toEqual([n1.id, n2.id, n1.id]);
  });

  test("with a topic open it opens the best waiting card", async () => {
    const h = tab({ popIdleMs: null, threads: [...DEFAULT_THREADS, { pane: 9, title: "Lakebed survey" }] });
    const { hi } = three(h);
    await onList(h);
    h.app.screen.select("thread:pane:9"); // a session with no card: typing on its row opens its topic
    await h.keys("w");
    expect(topicKey(h)).not.toBeNull();
    await h.keys(CTRL_G);
    expect(h.openId()).toBe(hi.id);
  });
});

describe("popIdleFrom, the reading of WHISTLE_POP", () => {
  test("unset or empty is the default; off words and 0 are off; a positive number is seconds; anything else is the default", () => {
    expect(popIdleFrom(undefined)).toBeUndefined();
    expect(popIdleFrom("")).toBeUndefined();
    for (const off of ["off", "OFF", " Off ", "no", "No", "false", "FALSE", "0", " 0 "]) expect([off, popIdleFrom(off)]).toEqual([off, null]);
    expect(popIdleFrom("10")).toBe(10_000);
    expect(popIdleFrom("2.5")).toBe(2500);
    expect(popIdleFrom(" 4 ")).toBe(4000);
    for (const bad of ["-1", "-2.5", "soon", "ten", "3s"]) expect([bad, popIdleFrom(bad)]).toEqual([bad, undefined]);
  });
});
