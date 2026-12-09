// Independent tests of which choices a card shows and a digit picks from.
// Expectations come from the requirements, not from the code:
// - C1 the newest set the thread sent, else the question's own set;
// - C2 a set is spent once an answer that asked for no reply (Enter) has reached
//   the thread after it: no choices show and a digit is text, until a new set;
//   a pick and typed words both spend it;
// - C3 a new set after such an answer shows and a digit picks from it;
// - C4 a message that asked for a reply (Alt+Enter) leaves the set standing;
// - C5 an answer that did not reach the thread leaves the set standing;
// - C6 the same on a card the user opened that a thread put choices on, and on a
//   report its thread put choices on;
// - C7 a report whose choices are spent closes as seen with Enter on nothing;
// - C8 `whistle show` keeps every message's choices and names the newest set
//   only when there is one to pick from;
// - C9 an unanswered question is shown and answered as before.
// The tab is driven through `App` (test/indep_harness.ts) with a stand-in Corgi;
// the thread's replies go through the real CardStore, as `whistle reply` would.
import { afterEach, describe, expect, test } from "bun:test";
import { runCardCommand, type CliIO } from "./ask";
import { currentChoices, type Card, type CardOption, type Message } from "./cards";
import { ALT_ENTER, ENTER, cleanAll, harness, refused, settle, until, type Harness } from "../test/indep_harness";

afterEach(cleanAll);

const A: CardOption = { label: "A", line: "the first way" };
const B: CardOption = { label: "B", line: "the second way" };
const C: CardOption = { label: "C", line: "the third way" };
const D: CardOption = { label: "D", line: "the fourth way" };
const QUESTION = "Stop at the shoreline or run to the inlet?";

/** Whether the open card draws option `n` as a row: its number, its label, its line. */
function shows(h: Harness, n: number, o: CardOption): boolean {
  const re = new RegExp(`(^|\\D)${n}\\s+${o.label}\\s+${o.line}`);
  return h.sink.lines.some(l => re.test(l ?? ""));
}
/** Every option row of the four test options the open card draws, as "1 A". */
function rows(h: Harness): string[] {
  const out: string[] = [];
  for (let n = 1; n <= 4; n++) for (const o of [A, B, C, D]) if (shows(h, n, o)) out.push(`${n} ${o.label}`);
  return out;
}

async function openIt(h: Harness, id: string) {
  h.app.loadCards();
  await settle();
  if (h.openId() !== id) h.app.screen.openCard(id);
  h.app.draw();
  expect(h.openId()).toBe(id);
}

/** The thread puts its words on the card, with a set of choices when given; the tab reloads and opens it. */
async function threadSays(h: Harness, id: string, text: string, options: CardOption[] = []) {
  const message = options.length ? { text, options, pick: { label: options[0].label, why: "it is quicker" } } : { text };
  expect(h.store.reply(id, message, h.asker(7)).ok).toBe(true);
  await openIt(h, id);
}

/** The owner's messages on the card, open or resolved. */
const ownerMessages = (h: Harness, id: string) => (h.store.find(id)?.card.messages ?? []).filter(m => m.from === "owner");

/** Feeds keys that send, and waits until the store holds one more owner message that reached the thread. */
async function send(h: Harness, id: string, keys: string) {
  const before = ownerMessages(h, id).length;
  await h.keys(keys);
  await until("the answer to reach the thread", () => ownerMessages(h, id).length === before + 1 && ownerMessages(h, id).at(-1)!.reached === true);
  return ownerMessages(h, id).at(-1)!;
}

/** An agent's question from pane 7 with A and B, the thread's pick B; Corgi takes every message. */
function question() {
  const h = harness({ columns: 160 });
  h.corgi.hold = false;
  const c = h.file(7, { question: QUESTION, options: [A, B], pick: { label: "B", why: "it is simpler" } });
  return { h, c };
}

const editorText = (h: Harness, id: string) => h.app.screen.ui(`card:${id}`).editor.text;

describe("the tab", () => {
  test("C9: an unanswered question shows its choices and the thread's pick; a digit and Enter send that option as before", async () => {
    const { h, c } = question();
    await h.ready();
    await openIt(h, c.id);
    expect(rows(h)).toEqual(["1 A", "2 B"]);
    const pickRow = h.sink.lines.find(l => (l ?? "").includes("the second way"))!;
    expect(pickRow).toContain("agent's pick");
    expect(h.sink.text()).toContain("it is simpler");

    await h.keys("2");
    expect(editorText(h, c.id)).toBe("");
    const m = await send(h, c.id, ENTER);
    expect(m).toMatchObject({ text: "B: the second way", wants_reply: false });
    const head = (h.corgi.messages()[0].stdin ?? "").split("\n")[0];
    expect(head).toBe(`[whistle card ${c.id}] Answer to your question "${QUESTION}": B: the second way`);
    expect(h.where(c.id)).toBe("resolved");
  });

  test("C2: after a pick sent with Enter, the thread's report without choices shows none and a digit is text", async () => {
    const { h, c } = question();
    await h.ready();
    await openIt(h, c.id);
    await h.keys("1");
    await send(h, c.id, ENTER);

    await threadSays(h, c.id, "Done: it stops at the shoreline now.");
    expect(h.where(c.id)).toBe("open");
    expect(h.sink.text()).toContain("Done: it stops at the shoreline now.");
    expect(rows(h)).toEqual([]);
    expect(h.sink.text()).not.toContain("agent's pick");

    await h.keys("2");
    expect(editorText(h, c.id)).toBe("2");
    const m = await send(h, c.id, ENTER);
    expect(m.text).toBe("2");
    expect(h.corgi.messages().at(-1)!.stdin).not.toContain("the second way");
  });

  test("C2: typed words sent with Enter spend the set as a pick does", async () => {
    const { h, c } = question();
    await h.ready();
    await openIt(h, c.id);
    await send(h, c.id, "neither, leave it as it is" + ENTER);

    await threadSays(h, c.id, "Left as it is.");
    expect(rows(h)).toEqual([]);
    await h.keys("1");
    expect(editorText(h, c.id)).toBe("1");
  });

  test("C3: a new set the thread sends after the answer is the one that shows, and a digit picks from it", async () => {
    const { h, c } = question();
    await h.ready();
    await openIt(h, c.id);
    await h.keys("1");
    await send(h, c.id, ENTER);

    await threadSays(h, c.id, "Done. Now the inlet: which side?", [C, D]);
    expect(rows(h)).toEqual(["1 C", "2 D"]);
    await h.keys("2");
    expect(editorText(h, c.id)).toBe("");
    const m = await send(h, c.id, ENTER);
    expect(m.text).toBe("D: the fourth way");
  });

  test("C4: a message that asked for a reply leaves the set standing under the thread's reply", async () => {
    const { h, c } = question();
    await h.ready();
    await openIt(h, c.id);
    const asked = await send(h, c.id, "what does the second way cost?" + ALT_ENTER);
    expect(asked.wants_reply).toBe(true);
    expect(h.where(c.id)).toBe("open");

    await threadSays(h, c.id, "About a day more.");
    expect(rows(h)).toEqual(["1 A", "2 B"]);
    await h.keys("1");
    expect(editorText(h, c.id)).toBe("");
    const m = await send(h, c.id, ENTER);
    expect(m.text).toBe("A: the first way");
  });

  test("C5: an answer Corgi refused leaves the set standing, also under a later reply and after a restart", async () => {
    const { h, c } = question();
    h.corgi.hold = true;
    await h.ready();
    await openIt(h, c.id);
    await h.keys("1");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    h.corgi.held[0].resolve(refused("AgentBusy"));
    await settle(6);
    expect(h.where(c.id)).toBe("open");

    await threadSays(h, c.id, "Still working on the gauges, one moment.");
    expect(rows(h)).toEqual(["1 A", "2 B"]);

    // A fresh tab on the same state: a digit picks from the standing set.
    const again = harness({ state: h.state, columns: 160 });
    again.corgi.hold = false;
    await again.ready();
    await openIt(again, c.id);
    expect(rows(again)).toEqual(["1 A", "2 B"]);
    await again.keys("2");
    expect(editorText(again, c.id)).toBe("");
    const m = await send(again, c.id, ENTER);
    expect(m.text).toBe("B: the second way");
  });

  test("C5: an answer recorded as not reaching the thread leaves the set standing", async () => {
    const { h, c } = question();
    expect(h.store.say(c.id, "A: the first way", { wantsReply: false, reached: false, sentTo: "Lake drawdown" }).ok).toBe(true);
    expect(h.store.reply(c.id, { text: "Did you say something?" }, h.asker(7)).ok).toBe(true);
    await h.ready();
    await openIt(h, c.id);
    expect(rows(h)).toEqual(["1 A", "2 B"]);
    await h.keys("1");
    expect(editorText(h, c.id)).toBe("");
  });

  test("C6: a card the user opened, which its thread answered with choices, spends them the same way", async () => {
    const h = harness({ columns: 160 });
    h.corgi.hold = false;
    const words = "the north gauge reads high, what now?";
    const first: Message = { at: new Date(Date.now() - 60_000).toISOString(), from: "owner", text: words, wants_reply: true, reached: true, sent_to: "Lake drawdown" };
    const c = h.file(7, { origin: "owner", party: "thread", kind: null, question: words, options: [], pick: null, messages: [first], turn: "agent" });
    await h.ready();

    await threadSays(h, c.id, "Two ways to go:", [C, D]);
    expect(rows(h)).toEqual(["1 C", "2 D"]);
    await h.keys("1");
    expect(editorText(h, c.id)).toBe("");
    expect((await send(h, c.id, ENTER)).text).toBe("C: the third way");

    await threadSays(h, c.id, "Done, the third way it is.");
    expect(rows(h)).toEqual([]);
    await h.keys("2");
    expect(editorText(h, c.id)).toBe("2");
  });

  test("C6, C7: a report its thread put choices on spends them, then closes as seen with Enter on nothing, sending nothing", async () => {
    const h = harness({ columns: 160 });
    h.corgi.hold = false;
    const c = h.file(7, { kind: "report", question: "Nightly render finished", options: [], pick: null });
    await h.ready();

    await threadSays(h, c.id, "Which take should I keep?", [C, D]);
    expect(rows(h)).toEqual(["1 C", "2 D"]);
    await h.keys("2");
    expect((await send(h, c.id, ENTER)).text).toBe("D: the fourth way");
    expect(h.where(c.id)).toBe("resolved");

    await threadSays(h, c.id, "Kept the fourth way's take.");
    expect(h.where(c.id)).toBe("open");
    expect(rows(h)).toEqual([]);
    const sent = h.corgi.messages().length;
    await h.keys(ENTER);
    await settle(6);
    expect(h.corgi.messages()).toHaveLength(sent);
    expect(h.where(c.id)).toBe("resolved");
    expect(ownerMessages(h, c.id)).toHaveLength(1);
  });
});

describe("whistle show", () => {
  async function show(h: Harness, id: string) {
    let out = "",
      err = "";
    const io: CliIO = { env: { CORGI_PANE: "7" }, cwd: "/w/main", corgi: h.corgi, store: h.store, out: s => (out += s), err: s => (err += s), now: () => new Date() };
    const code = await runCardCommand("show", [id], io);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    return out;
  }

  test("C8: every message keeps its choices; the newest set is named only while there is one to pick from", async () => {
    const { h, c } = question();
    h.store.say(c.id, "A: the first way", { wantsReply: false, reached: true, sentTo: "Lake drawdown", resolve: true });
    h.store.reply(c.id, { text: "Done. Now the inlet: which side?", options: [C, D], pick: { label: "C", why: "it is quicker" } }, h.asker(7));
    const live = await show(h, c.id);
    expect(live).toMatch(/digit/i);

    h.store.say(c.id, "C: the third way", { wantsReply: false, reached: true, sentTo: "Lake drawdown", resolve: true });
    h.store.reply(c.id, { text: "Done, the inlet is open." }, h.asker(7));
    expect(h.where(c.id)).toBe("open");
    const spent = await show(h, c.id);
    for (const o of [A, B, C, D]) expect(spent).toContain(`${o.label}: ${o.line}`);
    for (const part of [QUESTION, "Done. Now the inlet: which side?", "Done, the inlet is open.", "it is simpler", "it is quicker"]) expect(spent).toContain(part);
    // The question's options come before the first answer, the new set after it.
    expect(spent.indexOf("  B: the second way")).toBeLessThan(spent.indexOf("Done. Now the inlet"));
    expect(spent.indexOf("D: the fourth way")).toBeGreaterThan(spent.indexOf("Done. Now the inlet"));
    expect(spent).not.toMatch(/digit/i);
  });
});

describe("currentChoices on hand-built cards", () => {
  const card = (messages: Message[]): Card =>
    ({ id: "x", origin: "agent", party: "thread", kind: "direction", question: QUESTION, options: [A, B], pick: { label: "B", why: "w" }, messages }) as unknown as Card;
  let t = 0;
  const at = () => new Date(Date.UTC(2026, 11, 9, 10, t++)).toISOString();
  const answer = (o: Partial<Message> = {}): Message => ({ at: at(), from: "owner", text: "an answer", wants_reply: false, reached: true, ...o });
  const agent = (options: CardOption[] = []): Message => ({ at: at(), from: "agent", text: "words", ...(options.length ? { options, pick: null } : {}) });
  const labels = (c: Card) => currentChoices(c).options.map(o => o.label);

  test("C1: the newest set wins over an older one and over the question's", () => {
    expect(labels(card([agent([C, D]), answer({ wants_reply: true }), agent([A])]))).toEqual(["A"]);
    expect(labels(card([agent()]))).toEqual(["A", "B"]);
  });

  test("C2: a spent set stays spent through a later question back and its reply, with no pick left", () => {
    const c = card([answer(), agent(), answer({ wants_reply: true }), agent()]);
    expect(labels(c)).toEqual([]);
    expect(currentChoices(c).pick).toBeNull();
  });

  test("C4, C5: a newer set stands after a question back or an answer that did not arrive", () => {
    expect(labels(card([answer(), agent([C, D]), answer({ wants_reply: true }), agent()]))).toEqual(["C", "D"]);
    expect(labels(card([answer(), agent([C, D]), answer({ reached: false }), agent()]))).toEqual(["C", "D"]);
  });
});
