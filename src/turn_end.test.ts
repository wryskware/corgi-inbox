import { describe, expect, test } from "bun:test";
import type { Card } from "./cards";
import { endedTurnWithoutReply, lastReachedSend, restingNow } from "./turn_end";
import { thread } from "../test/helpers";

const SENT = Date.parse("2026-12-08T10:00:00Z");
function card(over: Partial<Card> = {}, msgs: Card["messages"] = [{ at: new Date(SENT).toISOString(), from: "owner", text: "why?", reached: true, wants_reply: true }]): Card {
  return {
    id: "c1",
    created: "2026-12-08T09:00:00Z",
    origin: "agent",
    party: "thread",
    from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "ws" }, cwd: "/w", title: "t" },
    kind: "direction",
    priority: "normal",
    priority_by: "agent",
    question: "q",
    options: [],
    pick: null,
    blocks: "",
    pictures: [],
    ships_unless: false,
    messages: msgs,
    turn: "agent",
    ...over,
  };
}

describe("a thread that ends its turn without replying", () => {
  test("idle after Corgi's state change came after the send: ended", () => {
    expect(endedTurnWithoutReply(card(), thread({ status: "idle", changedAt: SENT + 5000 }), null)).toBe(true);
  });
  test("seen working after the send and resting now: ended, even with no state-change time", () => {
    expect(endedTurnWithoutReply(card(), thread({ status: "idle", changedAt: null }), SENT + 1000)).toBe(true);
    expect(endedTurnWithoutReply(card(), thread({ status: "done", dormant: true, changedAt: null }), SENT + 1000)).toBe(true);
  });
  test("still idle from before the send (it has not picked the message up): not ended", () => {
    expect(endedTurnWithoutReply(card(), thread({ status: "idle", changedAt: SENT - 5000 }), SENT - 5000)).toBe(false);
  });
  test("working, blocked, or on a prompt: not ended", () => {
    expect(endedTurnWithoutReply(card(), thread({ status: "working", changedAt: SENT + 5000 }), SENT + 5000)).toBe(false);
    expect(endedTurnWithoutReply(card(), thread({ status: "blocked", changedAt: SENT + 5000 }), null)).toBe(false);
    expect(endedTurnWithoutReply(card(), thread({ status: "idle", needsInput: true, changedAt: SENT + 5000 }), null)).toBe(false);
  });
  test("a message that did not reach it, a reply since, the owner's move, or no thread: never", () => {
    const t = thread({ status: "idle", changedAt: SENT + 5000 });
    expect(endedTurnWithoutReply(card({}, [{ at: new Date(SENT).toISOString(), from: "owner", text: "x", reached: false }]), t, null)).toBe(false);
    expect(
      endedTurnWithoutReply(
        card({}, [
          { at: new Date(SENT).toISOString(), from: "owner", text: "x", reached: true },
          { at: new Date(SENT + 1000).toISOString(), from: "agent", text: "y" },
        ]),
        t,
        null,
      ),
    ).toBe(false);
    expect(endedTurnWithoutReply(card({ turn: "owner" }), t, null)).toBe(false);
    expect(endedTurnWithoutReply(card(), null, SENT + 1000)).toBe(false);
  });
  test("a note after the owner's message does not hide the send", () => {
    const c = card({}, [
      { at: new Date(SENT).toISOString(), from: "owner", text: "x", reached: true },
      { at: new Date(SENT + 1).toISOString(), from: "note", text: "n" },
    ]);
    expect(lastReachedSend(c)).toBe(SENT);
  });
  test("resting: idle, done and asleep rest; working, blocked and a prompt do not", () => {
    expect(restingNow({ status: "idle", needsInput: false, dormant: false })).toBe(true);
    expect(restingNow({ status: "working", needsInput: false, dormant: true })).toBe(true);
    expect(restingNow({ status: "working", needsInput: false, dormant: false })).toBe(false);
    expect(restingNow({ status: "idle", needsInput: true, dormant: false })).toBe(false);
  });
});
