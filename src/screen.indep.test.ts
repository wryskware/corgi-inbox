// Independent tests of the screen's keys (src/screen.ts: keys in, effects out)
// for rules the plan states and the App-level tests do not reach cheaply:
// the newest set of choices is the one a digit picks from ("The card":
// Message.options), a paste never sends, Ctrl+J is a new line, and nothing is
// carried out while a dispatcher call is in flight. Expectations come from
// PLAN-redesign.md, not from the code. The World is built from the real queue
// over small fixture cards (test/cards_fixture.ts).
import { describe, expect, test } from "bun:test";
import { threadFor, type Card } from "./cards";
import { buildQueue } from "./queue";
import { Screen, type Effect, type World } from "./screen";
import type { Key } from "./tui/input";
import type { Thread } from "./threads";
import { agentCard, ownerCard, t7, t8, t9 } from "../test/cards_fixture";
import { PRESETS } from "../test/indep_harness";

function world(cards: Card[], s: Screen, o: { threads?: Thread[]; looking?: string[] } = {}): World {
  const threads = o.threads ?? [t7, t8, t9];
  return {
    queue: buildQueue({
      cards,
      threads,
      known: true,
      since: new Map(),
      summary: () => null,
      view: s.view,
      sort: s.sort,
      kept: s.keptTopics(),
      open: s.folds,
    }),
    card: id => cards.find(c => c.id === id) ?? null,
    threadOf: c => threadFor(c, threads),
    known: true,
    threads,
    looking: id => (o.looking ?? []).includes(id),
    presets: PRESETS,
  };
}
const K = (name: any): Key => ({ name });
const press = (s: Screen, w: World, ...keys: (Key | string)[]): Effect[] => keys.flatMap(k => s.key(typeof k === "string" ? { text: k } : k, w));
const goes = (e: Effect[]) => e.filter(x => ["send", "send-new", "ask", "dispatch", "carry"].includes(x.type));

describe("the newest set of choices is the one a digit picks from", () => {
  test("after the agent sends a new set, a digit picks from the new set", () => {
    const c = agentCard(t7); // options A, B
    const s = new Screen();
    s.openCard(c.id);
    const replied: Card = {
      ...c,
      messages: [
        {
          at: "2026-12-08T10:00:00Z",
          from: "agent",
          text: "New facts. Pick again.",
          options: [
            { label: "X", line: "keep the marsh" },
            { label: "Y", line: "drain the marsh" },
            { label: "Z", line: "drain half" },
          ],
          pick: { label: "Z", why: "a middle way" },
        },
      ],
    };
    const w = world([replied], s);
    s.reconcile(w);
    // (That a stale pick is not sent as a new choice is checked through the app: app.indep.test.ts.)
    const fresh = press(s, w, "3", K("enter"));
    const sent = fresh.filter(e => e.type === "send");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: c.id, resolve: true, wantsReply: false });
    expect((sent[0] as any).words).toMatch(/^Z\b/);
  });
});

describe("a paste never sends, and Ctrl+J is a new line", () => {
  const pasted = "first line\rsecond line\r\nthird line\n";

  test("on an agent's card: the pasted text goes into the input, carriage returns and all; nothing is sent", () => {
    const c = agentCard(t7);
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], s);
    expect(goes(press(s, w, pasted))).toEqual([]);
    expect(s.ui(`card:${c.id}`).editor.text).toContain("first line");
    expect(s.ui(`card:${c.id}`).editor.text).toContain("third line");
  });

  test("on the bottom line and on your card with a proposal showing: a paste asks nothing and carries out nothing", () => {
    const s = new Screen();
    expect(goes(press(s, world([], s), pasted))).toEqual([]);

    const o = ownerCard({
      messages: [
        {
          at: "2026-12-08T09:10:00Z",
          from: "dispatcher",
          text: "Send it on?",
          proposals: [{ kind: "forward", thread: "pane:8", title: "Weekly check-in", text: "where does this go?", verbatim: true, reason: "it holds the list" }] as any,
        },
      ],
    });
    const s2 = new Screen();
    s2.openCard(o.id);
    expect(goes(press(s2, world([o], s2), pasted))).toEqual([]);
  });

  test("Ctrl+J between two lines, then Enter: the words go with the new line in them", () => {
    const c = agentCard(t7, { options: [], pick: null });
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], s);
    expect(goes(press(s, w, "line one", K("newline"), "line two"))).toEqual([]);
    const out = goes(press(s, w, K("enter")));
    expect(out).toEqual([{ type: "send", id: c.id, words: "line one\nline two", wantsReply: false, resolve: true }]);
  });
});

describe("nothing is carried out while a dispatcher call is in flight", () => {
  test("your follow-up is with the dispatcher: Enter does not carry out the proposal from before it", () => {
    const o = ownerCard({
      messages: [
        {
          at: "2026-12-08T09:10:00Z",
          from: "dispatcher",
          text: "Send it on?",
          proposals: [{ kind: "forward", thread: "pane:8", title: "Weekly check-in", text: "where does this go?", verbatim: true, reason: "" }] as any,
        },
        { at: "2026-12-08T09:11:00Z", from: "owner", text: "no, the other one" },
      ],
      turn: "dispatcher",
    });
    const s = new Screen();
    s.openCard(o.id);
    const w = world([o], s, { looking: [o.id] });
    expect(goes(press(s, w, K("enter"), K("enter"), K("alt-enter"), K("ctrl-s")))).toEqual([]);
  });
});
