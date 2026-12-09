// Independent tests of Ctrl+D closing a card without sending anything.
// Expectations come from the requirements, not from the code: Ctrl+D closes the
// owner's own cards, cards with the dispatcher and cards whose thread is gone;
// on an agent's card with a live thread it closes only once an answer has
// reached the thread (an owner's message with `reached: true`) and no new set of
// choices came after that answer; otherwise it does nothing and leaves a note,
// where the key was pressed, that speaks of an answer. Until the threads are
// known none counts as gone. The hints name Ctrl+D only where it works. In the
// running tab a close sends nothing, moves the card to the resolved ones and
// takes it off the drawn list. The screen is driven directly with a hand-built
// World (keys in, effects out); the tab through `App` (test/indep_harness.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { threadFor, type Card, type Message } from "./cards";
import { buildQueue } from "./queue";
import { Screen, type Effect, type World } from "./screen";
import type { Thread } from "./threads";
import { agentCard, askerFor, ownerCard, t7, t8, t9, t10 } from "../test/cards_fixture";
import { ESC, PRESETS, cleanAll, harness } from "../test/indep_harness";

const CTRL_D = "\x04";

function world(cards: Card[], s: Screen, known = true): World {
  const threads: Thread[] = [t7, t8, t9]; // t10 is not among them: its thread is gone
  return {
    queue: buildQueue({ cards, threads, known, since: new Map(), summary: () => null, view: s.view, sort: s.sort, kept: s.keptTopics(), open: s.folds }),
    card: id => cards.find(c => c.id === id) ?? null,
    threadOf: c => threadFor(c, threads),
    known,
    threads,
    looking: () => false,
    presets: PRESETS,
  };
}

let minute = 0;
const at = () => `2026-12-08T10:${String(++minute % 60).padStart(2, "0")}:00Z`;
const answer = (reached?: boolean): Message => ({ at: at(), from: "owner", text: "an answer", ...(reached === undefined ? {} : { reached }) });
const agentSays = (options = false): Message => ({
  at: at(),
  from: "agent",
  text: "a reply",
  ...(options ? { options: [{ label: "X", line: "this" }, { label: "Y", line: "that" }], pick: { label: "X", why: "simpler" } } : {}),
});
const ctrlD = { name: "ctrl-d" } as const;

/** Ctrl+D on `c` with the card selected in the list, and then with it open (two fresh screens). */
function pressBoth(c: Card, known = true) {
  const list = new Screen();
  list.select(`card:${c.id}`);
  const fromList = list.key(ctrlD, world([c], list, known));
  const open = new Screen();
  open.openCard(c.id);
  const fromCard = open.key(ctrlD, world([c], open, known));
  return { list, open, fromList, fromCard };
}
const closes = (c: Card, known = true) => {
  const r = pressBoth(c, known);
  expect(r.fromList).toEqual([{ type: "close", id: c.id }]);
  expect(r.fromCard).toEqual([{ type: "close", id: c.id }]);
};
const refuses = (c: Card, known = true) => {
  const r = pressBoth(c, known);
  expect(r.fromList).toEqual([] as Effect[]);
  expect(r.fromCard).toEqual([] as Effect[]);
  return r;
};

describe("Ctrl+D on the screen", () => {
  test("the owner's own card closes even when forwarded to a live thread that has since put choices on it", () => {
    const c = ownerCard({ party: "thread", from: askerFor(t7), messages: [answer(true), agentSays(true)] });
    closes(c);
  });

  test("a card with the dispatcher closes, also an agent's unanswered card handed to it", () => {
    closes(ownerCard());
    closes(agentCard(t7, { party: "dispatcher" }));
  });

  test("an agent's unanswered card closes once its thread is gone", () => {
    closes(agentCard(t10));
  });

  test.each<[string, () => Message[]]>([
    ["an answer that reached the thread", () => [answer(true)]],
    ["an answer, then a reply without options", () => [answer(true), agentSays()]],
    ["choices, then an answer that reached the thread", () => [agentSays(true), answer(true)]],
    ["choices, an answer, new choices, a later answer that reached the thread", () => [answer(true), agentSays(true), answer(true), agentSays()]],
  ])("an agent's card on a live thread closes after %s", (_n, msgs) => {
    closes(agentCard(t7, { messages: msgs() }));
  });

  test.each<[string, () => Message[]]>([
    ["no messages at all", () => []],
    ["an owner's message that did not reach the thread", () => [answer(false)]],
    ["an owner's message with no word on reaching", () => [answer()]],
    ["an answer, then new choices", () => [answer(true), agentSays(true)]],
    ["an answer, new choices, then a reply without options", () => [answer(true), agentSays(true), agentSays()]],
    ["an answer, new choices, then a message that did not reach", () => [answer(true), agentSays(true), answer(false)]],
  ])("an agent's card on a live thread is refused after %s", (_n, msgs) => {
    refuses(agentCard(t7, { messages: msgs() }));
  });

  test("a refusal's note speaks of an answer and is shown where the key was pressed", () => {
    const c = agentCard(t8, { messages: [answer(false)] });
    const { list, open } = refuses(c);
    expect(list.note).toMatch(/answer/i);
    expect(list.ui(`card:${c.id}`).note).toBe("");
    expect(open.ui(`card:${c.id}`).note).toMatch(/answer/i);
    expect(open.note).toBe("");
  });

  test("until the threads are known, an unanswered card of a thread not seen yet is not closed", () => {
    const c = agentCard(t10);
    const { list } = refuses(c, false);
    expect(list.note).toMatch(/answer/i);
    closes(agentCard(t10, { messages: [answer(true)] }), false);
  });
});

// ---- the running tab ----

afterEach(cleanAll);

/** An agent's card from pane 7 (alive), answered or not, then a reply without options. */
function setup(answered: boolean) {
  const h = harness({ columns: 320 });
  const c = h.file(7, { question: "Which bridge colour suits the dusk?" });
  h.store.say(c.id, "the red one", { wantsReply: true, reached: answered, sentTo: "Lake drawdown" });
  h.store.reply(c.id, { text: "noted, working on it" }, h.asker(7));
  return { h, c };
}
async function openIt(h: ReturnType<typeof harness>, id: string) {
  await h.ready();
  if (h.openId() !== id) {
    h.app.screen.openCard(id);
    h.app.draw();
  }
  expect(h.openId()).toBe(id);
}

describe("in the running tab", () => {
  test("\\x04 on an answered agent's card sends nothing, resolves it and takes it off the list", async () => {
    const { h, c } = setup(true);
    await openIt(h, c.id);
    expect(h.sink.text()).toContain("Which bridge colour suits the dusk?");
    const before = h.corgi.messages().length;
    await h.keys(CTRL_D);
    expect(h.corgi.messages()).toHaveLength(before);
    expect(h.store.open().map(x => x.id)).not.toContain(c.id);
    expect(h.store.resolved().map(x => x.id)).toContain(c.id);
    if (h.openId()) await h.keys(ESC);
    h.app.draw();
    expect(h.sink.text()).not.toContain("Which bridge colour suits the dusk?");
  });

  test("\\x04 on a card whose answer did not reach the thread sends nothing and keeps the card open, with a note", async () => {
    const { h, c } = setup(false);
    await openIt(h, c.id);
    await h.keys(CTRL_D);
    expect(h.corgi.messages()).toHaveLength(0);
    expect(h.store.open().map(x => x.id)).toContain(c.id);
    expect(h.store.resolved().map(x => x.id)).not.toContain(c.id);
    expect(h.openId()).toBe(c.id);
    expect(h.sink.text()).toMatch(/answer/i);
  });

  test.each([
    [true, "names"],
    [false, "does not name"],
  ])("answered %p: the drawn card's hint and the list's hint %s Ctrl+D", async (answered, _w) => {
    const { h, c } = setup(answered);
    await openIt(h, c.id);
    h.app.draw();
    if (answered) expect(h.sink.text()).toContain("Ctrl+D");
    else expect(h.sink.text()).not.toContain("Ctrl+D");

    await h.keys(ESC);
    if (h.app.view().selected !== `card:${c.id}`) h.app.screen.select(`card:${c.id}`);
    expect(h.app.view().selected).toBe(`card:${c.id}`);
    const hint = h.app.view().hint;
    if (answered) expect(hint).toContain("Ctrl+D");
    else expect(hint).not.toContain("Ctrl+D");
  });
});
