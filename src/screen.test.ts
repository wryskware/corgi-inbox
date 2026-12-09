import { describe, expect, test } from "bun:test";
import { threadFor, type Card } from "./cards";
import { BUILTIN } from "./presets";
import { buildQueue } from "./queue";
import { Screen, type Effect, type World } from "./screen";
import type { Key } from "./tui/input";
import type { Thread } from "./threads";
import { agentCard, ownerCard, t7, t8, t9 } from "../test/cards_fixture";

function world(cards: Card[], threads: Thread[] = [t7, t8, t9], s?: Screen, looking = new Set<string>(), known = true): World {
  return {
    queue: buildQueue({
      cards,
      threads,
      known,
      since: new Map(),
      summary: () => null,
      view: s?.view ?? { all: true },
      sort: s?.sort ?? "thread",
      kept: s?.keptTopics() ?? [],
      open: s?.folds ?? { shipped: false, working: false, quiet: false },
    }),
    card: id => cards.find(c => c.id === id) ?? null,
    threadOf: c => (known ? threadFor(c, threads) : null),
    known,
    threads,
    looking: id => looking.has(id),
    presets: BUILTIN,
  };
}

const press = (s: Screen, w: World, ...keys: (Key | string)[]): Effect[] =>
  keys.flatMap(k => s.key(typeof k === "string" ? { text: k } : k, w));
const K = (name: any): Key => ({ name });

function proposalCard(verbatim = true): Card {
  return ownerCard({
    messages: [
      {
        at: "2026-12-08T09:10:00Z",
        from: "dispatcher",
        text: "I would start a thread.",
        proposals: [
          { kind: "new_thread", workspace: 1, workspace_name: "ws", cwd: "/w", preset: BUILTIN.presets[2], text: verbatim ? "where does this go?" : "Please plan a save system.", verbatim, reason: "new work" },
          { kind: "forward", thread: "pane:8", title: "Weekly check-in", text: "where does this go?", verbatim: true, reason: "it holds the list" },
        ] as any,
      },
    ],
  });
}

describe("an agent's card", () => {
  test("a digit picks while the input is empty; Enter sends once and resolves; no key sends again while it runs", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], undefined, s);
    expect(press(s, w, "2", " but later")).toEqual([]);
    const sent = press(s, w, K("enter"), K("enter"), K("alt-enter"), K("ctrl-s"));
    expect(sent).toEqual([{ type: "send", id: c.id, words: "B: second — but later", wantsReply: false, resolve: true }]);
  });

  test("Alt+Enter and Ctrl+S send and keep the card open with a reply wanted", () => {
    for (const k of ["alt-enter", "ctrl-s"]) {
      const c = agentCard(t7);
      const s = new Screen();
      s.openCard(c.id);
      const w = world([c], undefined, s);
      expect(press(s, w, "why?", K(k))).toEqual([{ type: "send", id: c.id, words: "why?", wantsReply: true, resolve: false }]);
    }
  });

  test("a failed send keeps the text, shows why, and no key sends it again by itself", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], undefined, s);
    press(s, w, "my answer", K("enter"));
    s.done(`card:${c.id}`, { ok: false, error: "DeliveryUnknown", message: "DeliveryUnknown: it may have arrived; read the thread before sending again", mayHaveArrived: true }, null);
    const u = s.ui(`card:${c.id}`);
    expect(u.mode.kind).toBe("failed");
    expect(u.editor.text).toBe("my answer");
    expect(press(s, w, K("enter"), K("enter"), "x", K("alt-enter"))).toEqual([]);
    expect(u.editor.text).toBe("my answer");
    // Tab goes to the thread; Esc back to the text, and only a fresh Enter sends.
    expect(press(s, w, K("tab"))).toEqual([{ type: "goto", thread: "pane:7" }]);
    press(s, w, K("esc"));
    expect(u.mode.kind).toBe("edit");
    expect(press(s, w, K("enter"))).toEqual([{ type: "send", id: c.id, words: "my answer", wantsReply: false, resolve: true }]);
  });

  test("Enter with nothing typed or picked sends nothing", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    expect(press(s, world([c], undefined, s), K("enter"))).toEqual([]);
  });

  test("a gone thread in a topic no agent is on: Enter proposes a new thread on the topic, asks no dispatcher, and sends nothing", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], [t8], s);
    const out = press(s, w, "keep it", K("enter"));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "continue", source: "card:" + c.id, words: "keep it" });
    expect(out.some(e => e.type === "send" || e.type === "dispatch")).toBe(false);
  });

  test("before the threads are known, nothing is sent", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    expect(press(s, world([c], [t7], s, new Set(), false), "x", K("enter"))).toEqual([]);
  });

  test("Ctrl+D does not close a live thread's question; it closes the owner's own card", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    expect(press(s, world([c], undefined, s), K("ctrl-d"))).toEqual([]);
    const o = ownerCard();
    s.openCard(o.id);
    expect(press(s, world([o], undefined, s), K("ctrl-d"))).toEqual([{ type: "close", id: o.id }]);
  });
});

describe("an owner's card with the dispatcher", () => {
  test("with an empty input, Enter carries out the highlighted proposal; ↓ and ← → change which and on what", () => {
    const c = proposalCard();
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], undefined, s);
    const first = press(s, w, K("right"), K("enter"));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ type: "carry", id: c.id, proposal: { kind: "new_thread" }, preset: BUILTIN.presets[3] });
    const s2 = new Screen();
    s2.openCard(c.id);
    expect(press(s2, w, K("down"), K("enter"))[0]).toMatchObject({ type: "carry", proposal: { kind: "forward", thread: "pane:8" }, preset: null });
  });

  test("a proposal in the dispatcher's own words is shown in full first; only a second Enter carries it out", () => {
    const c = proposalCard(false);
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], undefined, s);
    expect(press(s, w, K("enter"))).toEqual([]);
    expect(s.ui(`card:${c.id}`).mode).toEqual({ kind: "confirm", index: 0 });
    expect(press(s, w, K("enter"))[0]).toMatchObject({ type: "carry", proposal: { text: "Please plan a save system." } });
  });

  test("with text, Enter sends the text to the dispatcher, stored first; the input empties", () => {
    const c = proposalCard();
    const s = new Screen();
    s.openCard(c.id);
    const out = press(s, world([c], undefined, s), "no, the check-in", K("enter"));
    expect(out).toEqual([{ type: "dispatch", id: c.id, text: "no, the check-in", record: true, escalate: false, before: c }]);
    expect(s.ui(`card:${c.id}`).editor.text).toBe("");
  });

  test("while the dispatcher looks, keys stay free, Enter does not send again, and Esc cancels the call", () => {
    const c = ownerCard({ turn: "dispatcher" });
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], undefined, s, new Set([c.id]));
    expect(press(s, w, "more", K("enter"))).toEqual([]);
    expect(s.ui(`card:${c.id}`).editor.text).toBe("more");
    expect(press(s, w, K("esc"))).toEqual([{ type: "cancel", id: c.id }]);
  });

  test("Ctrl+O asks the owner's last words again on the escalate model", () => {
    const c = proposalCard();
    const s = new Screen();
    s.openCard(c.id);
    const out = press(s, world([c], undefined, s), K("ctrl-o"));
    expect(out).toEqual([{ type: "dispatch", id: c.id, text: "where does this go?", record: false, escalate: true, before: null }]);
  });
});

describe("the list and the bottom line", () => {
  test("typing with no card open goes to the bottom line; Enter files it for the dispatcher", () => {
    const s = new Screen();
    const w = world([], undefined, s);
    expect(press(s, w, "save system?", K("enter"))).toEqual([{ type: "ask", text: "save system?" }]);
    expect(s.bottom.text).toBe("");
    expect(press(s, w, K("enter"))).toEqual([]);
  });

  test("@name at the start opens that topic, its words in the input, nothing sent; Enter in it sends", () => {
    const s = new Screen();
    let w = world([], undefined, s);
    expect(press(s, w, "@weekly please look", K("enter"))).toEqual([]);
    expect(s.openKey).toBe("topic:~claude:s-8");
    expect(s.ui("topic:~claude:s-8").editor.text).toBe("please look");
    w = world([], undefined, s);
    expect(press(s, w, K("enter"))).toEqual([{ type: "send-new", thread: "pane:8", source: "topic:~claude:s-8", words: "please look", wantsReply: false, resolve: true }]);
  });

  test("typing on a thread's line that has no card opens its topic with the words in its input", () => {
    const s = new Screen();
    s.select("thread:pane:9");
    press(s, world([], undefined, s), "h");
    expect(s.openKey).toBe("topic:~claude:s-9");
    expect(s.ui("topic:~claude:s-9").editor.text).toBe("h");
  });

  test("Enter on a thread without a card opens its topic; on a shipped pick it objects", () => {
    const shipped = agentCard(t7, { kind: "look", ships_unless: true });
    const s = new Screen();
    s.folds.shipped = true;
    s.select("thread:pane:9");
    const w = world([shipped], undefined, s);
    expect(press(s, w, K("tab"))).toEqual([{ type: "goto", thread: "pane:9" }]);
    expect(press(s, w, K("enter"))).toEqual([]);
    expect(s.openKey).toBe("topic:~claude:s-9");
    expect(press(s, w, K("tab"))).toEqual([{ type: "goto", thread: "pane:9" }]);
    expect(press(s, w, K("esc"))).toEqual([]);
    expect(s.keptTopics()).toEqual([]);
    s.select(`shipped:${shipped.id}`);
    expect(press(s, world([shipped], undefined, s), K("enter"))).toEqual([{ type: "object", id: shipped.id }]);
  });

  test("Enter and click select the best card in the topic, with your turn first even under a different sort", () => {
    const agent = agentCard(t7, { turn: "agent", priority: "high" });
    const low = agentCard(t7, { priority: "low" });
    const best = agentCard(t7);
    const other = agentCard(t8, { priority: "high" });
    const s = new Screen();
    s.sort = "age";
    for (const [cards, expected] of [[[agent, low, best, other], best], [[other, agent], agent]] as const) {
      const w = world([...cards], undefined, s);
      s.select("thread:pane:7");
      expect(press(s, w, K("enter"))).toEqual([]);
      expect(s.reading?.selected).toBe(`card:${expected.id}`);
      s.select(null);
      expect(s.click("thread:pane:7", w)).toEqual([]);
      expect(s.reading?.selected).toBe(`card:${expected.id}`);
    }
  });

  test("the view, the sort and the priority each change with one key", () => {
    const c = agentCard(t8);
    const s = new Screen();
    s.select(`card:${c.id}`);
    const w = world([c], undefined, s);
    press(s, w, K("ctrl-f"));
    expect(s.view).toEqual({ workspace: 2 });
    press(s, w, K("ctrl-f"));
    expect(s.view).toEqual({ thread: "pane:8" });
    press(s, w, K("ctrl-f"));
    expect(s.view).toEqual({ all: true });
    press(s, w, K("ctrl-r"));
    expect(s.sort).toBe("priority");
    expect(press(s, w, K("ctrl-p"))).toEqual([{ type: "retag", id: c.id, priority: "low" }]);
  });
});

describe("the open card never changes under the owner", () => {
  test("a new card arriving is a line; the open card and its draft stay", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    press(s, world([c], undefined, s), "half an ans");
    const arrived = agentCard(t7, { priority: "high", blocks: "x" });
    const w = world([c, arrived], undefined, s);
    s.reconcile(w);
    expect(s.openKey).toBe(`card:${c.id}`);
    press(s, w, "wer");
    expect(s.ui(`card:${c.id}`).editor.text).toBe("half an answer");
  });

  test("a reply arriving on the open card leaves the draft alone", () => {
    const c = agentCard(t7, { options: [], pick: null });
    const s = new Screen();
    s.openCard(c.id);
    press(s, world([c], undefined, s), "draft");
    const replied = { ...c, messages: [{ at: "2026-12-08T10:00:00Z", from: "agent" as const, text: "also this" }] };
    s.reconcile(world([replied], undefined, s));
    expect(s.openKey).toBe(`card:${c.id}`);
    expect(s.ui(`card:${c.id}`).editor.text).toBe("draft");
  });

  test("after a send the next card opens; with none, the list", () => {
    const c = agentCard(t7),
      d = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    press(s, world([c, d], undefined, s), "ok", K("enter"));
    s.done(`card:${c.id}`, { ok: true, reply: "sent" }, `card:${d.id}`);
    expect(s.openKey).toBe(`card:${d.id}`);
    expect(s.ui(`card:${d.id}`).editor.text).toBe("");
    s.done(`card:${d.id}`, { ok: true, reply: "sent" }, null);
    expect(s.focus).toEqual({ kind: "list", key: null });
  });
});
