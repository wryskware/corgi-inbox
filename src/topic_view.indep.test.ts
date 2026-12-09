// Independent tests of the open topic (TOPIC-VIEW), from docs/design/PLAN-topics.md
// ("The open topic, in full") and docs/reference.md ("Screen", "Keys"), not from the code:
// - what opens a topic (its header, every row that stands for a session; a card's row
//   still opens the card), and one stop per session for ↑ ↓;
// - the order of an open topic, the "N earlier" fold, history lines (answered, withdrawn,
//   "you sent", joining and leaving from the second session on), lines that open in place
//   and leave the closed card's file untouched;
// - the cards that wait, the first selection, Enter and Esc between card and topic, a
//   shipped pick; the input (one send to the lead, one card on the topic, spaces send
//   nothing); nothing filed by opening, moving or leaving; kept words; no agent on it;
// - a long last message never hides the cards that wait; a new card never takes Enter;
// - history read on opening and on the reload, never per frame, and a late read of an
//   earlier opening draws nothing; untrusted text never reaches the terminal, and no line
//   is wider than the screen;
// - what did not change in the list.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi, a real
// CardStore and TopicStore in temporary folders, a fixed clock.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, BACKSPACE, cleanAll, click, CTRL_S, deferred, DOWN, ENTER, ESC, harness, ok, settle, TAB, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import type { Card } from "./cards";
import { TopicStore } from "./topics";

afterEach(cleanAll);

// A fixed clock near the real one: the card store's own clocks (shipped expiry, stale
// claims, the topic lock) use the real time, so card times stay plausible for them.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (minAgo: number) => new Date(T0 - minAgo * 60_000);
const iso = (minAgo: number) => at(minAgo).toISOString();
const PGUP = "\x1b[5~";
const CTRL_P = "\x10";

const claudeAssistant = (text: string) => JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text }] } });

/** Points pane `pane`'s agent in Corgi's list at a transcript holding `text` as its last message. */
function giveMessage(h: Harness, pane: number, text: string) {
  const path = join(h.state, `transcript-${pane}.jsonl`);
  writeFileSync(path, claudeAssistant(text) + "\n");
  const list = JSON.parse(h.corgi.list);
  list.result.panes.find((x: { id: number }) => x.id === pane).agent.transcript = path;
  h.corgi.list = JSON.stringify(list);
}

/** The open card's or topic's rows, border included. */
function box(h: Harness): string[] {
  const top = h.sink.lines.findIndex(l => (l ?? "").includes("┌"));
  const bottom = h.sink.lines.findIndex((l, i) => i > top && (l ?? "").includes("└"));
  return top < 0 || bottom < 0 ? [] : h.sink.lines.slice(top, bottom + 1).map(l => l ?? "");
}
const boxText = (h: Harness) => box(h).join("\n");
const inBox = (h: Harness, s: string | RegExp) => box(h).findIndex(l => (typeof s === "string" ? l.includes(s) : s.test(l)));
const boxRow = (h: Harness, s: string | RegExp) => box(h)[inBox(h, s)] ?? "";

/** Clicks the first screen row (below the header line) that holds `s`. */
async function clickRow(h: Harness, s: string | RegExp) {
  const y = h.sink.lines.findIndex((l, i) => i > 0 && (typeof s === "string" ? (l ?? "").includes(s) : s.test(l ?? "")));
  if (y < 0) throw Error(`no row holds ${String(s)}:\n${h.sink.text()}`);
  await h.keys(click(5, y + 1));
}

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

const topicOpen = (h: Harness) => h.app.view().open?.topic ?? null;
const selectedLine = (h: Harness) => topicOpen(h)?.reading.selected ?? null;
const ownerCards = (h: Harness) => [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
const topicFiles = (h: Harness) => (existsSync(join(h.state, "topics")) ? readdirSync(join(h.state, "topics")).filter(f => f.endsWith(".json")) : []);

/** An agent's card from `pane`, created `minAgo` minutes before T0. */
const fileAt = (h: Harness, pane: number, minAgo: number, over: Partial<Card> = {}) => h.file(pane, { created: iso(minAgo), ...over } as any);
/** An agent's card you answered with `answer`, which resolved it `minAgo` minutes before T0. */
function answered(h: Harness, pane: number, minAgo: number, question: string, answer: string, over: Partial<Card> = {}) {
  const c = fileAt(h, pane, minAgo + 1, { question, ...over });
  expect(h.store.say(c.id, answer, { reached: true, resolve: true }, at(minAgo)).ok).toBe(true);
  return c;
}

describe("what opens a topic", () => {
  test("Enter and a click on a topic's header open the topic; a card's own row still opens the card, and Esc from it goes to the list", async () => {
    const h = harness({ now: () => T0 });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(120));
    const card = fileAt(h, 7, 30, { question: "Which gauge to trust?", topic: topic.id });
    await h.ready();
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();

    // The header is the line just above the topic's first card.
    await walkTo(h, `card:${card.id}`);
    await h.keys(UP);
    await h.keys(ENTER);
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    expect(h.app.view().open?.card ?? null).toBeNull();
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();

    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    await h.keys(ESC);

    await walkTo(h, `card:${card.id}`);
    await h.keys(ENTER);
    expect(h.openId()).toBe(card.id);
    expect(topicOpen(h)).toBeNull();
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    await clickRow(h, "Which gauge to trust?");
    expect(h.openId()).toBe(card.id);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("walking down the list, a waiting session with no card and a session with a 'you sent' line are one stop each; Enter and a click on the row and on its header open its topic", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", section: "ready" },
      { pane: 8, title: "Weekly check-in" },
      { pane: 9, title: "Survey worker" },
    ];
    const h = harness({ now: () => T0, threads });
    h.corgi.hold = false;
    const asked = fileAt(h, 8, 20, { question: "Which week?" });
    await h.ready();
    expect(h.openId()).toBe(asked.id);
    await h.keys("next week" + ENTER);
    await until("the answer sent", () => h.corgi.messages().length === 1);
    expect(h.where(asked.id)).toBe("resolved");
    if (h.app.view().open) await h.keys(ESC);
    await h.keys(ESC);
    expect(h.sink.text()).toContain("you sent");

    // ↓ from no selection to the end of the list.
    const stops: (string | null)[] = [];
    for (let i = 0; i < 30; i++) {
      await h.keys(DOWN);
      const s = h.app.view().selected;
      if (stops.length && stops[stops.length - 1] === s) break;
      stops.push(s);
    }
    expect(stops.at(-1)).toBe("fold:quiet"); // the walk reached the end, not stuck on a repeated key
    expect(new Set(stops).size).toBe(stops.length);
    const of = (pane: number) => stops.filter(k => k !== null && new RegExp(`(pane:|s-)${pane}\\b`).test(k));
    expect(of(7)).toHaveLength(1);
    expect(of(8)).toHaveLength(1);

    const opens = async (pane: number) => {
      expect(topicOpen(h)?.lead?.pane).toBe(pane);
      await h.keys(ESC);
      expect(h.app.view().open).toBeNull();
    };
    await walkTo(h, of(7)[0]!);
    await h.keys(ENTER);
    await opens(7);
    await walkTo(h, of(8)[0]!);
    await h.keys(ENTER);
    await opens(8);
    await clickRow(h, "Lake drawdown"); // the waiting session's header
    await opens(7);
    await clickRow(h, "you sent");
    await opens(8);
    await clickRow(h, "Weekly check-in"); // the header above the 'you sent' line
    await opens(8);
    expect(h.corgi.writes()).toHaveLength(1);
  });

  test("Enter on a row in the working fold, the idle fold and the pinned block opens that session's topic", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", status: "working" },
      { pane: 8, title: "Weekly check-in" },
      { pane: 9, title: "Survey worker" },
    ];
    const h = harness({ now: () => T0, threads });
    await h.ready();
    const opens = async (key: string, pane: number) => {
      await walkTo(h, key);
      await h.keys(ENTER);
      expect(topicOpen(h)?.lead?.pane).toBe(pane);
      expect(h.app.view().open?.card ?? null).toBeNull();
      await h.keys(ESC);
    };
    await walkTo(h, "fold:working");
    await h.keys(ENTER);
    await opens("thread:pane:7", 7);
    await walkTo(h, "fold:quiet");
    await h.keys(ENTER);
    await opens("thread:pane:8", 8);
    await walkTo(h, "thread:pane:9");
    await h.keys(CTRL_P);
    await opens("thread:pane:9", 9);
    expect(h.corgi.messages()).toEqual([]);
    expect(h.store.open()).toEqual([]);
  });
});

describe("the open topic's order and history", () => {
  test("title and state, N earlier, the history oldest first, the cards that wait, the last message, the input and the hint, top to bottom; only the last five history lines until N earlier opens", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", section: "ready" },
      { pane: 8, title: "Weekly check-in" },
      { pane: 9, title: "Survey worker" },
    ];
    const h = harness({ now: () => T0, threads, rows: 60, columns: 140 });
    const topics = new TopicStore(h.state);
    const topic = topics.ensureFor(h.asker(7), "Lake drawdown", at(200));
    topics.rename(topic.id, "Reservoir works");
    // Eight history lines; the first card has no topic field and is placed by who asked.
    answered(h, 7, 90, "Gauge one?", "north please");
    answered(h, 7, 80, "Gauge two?", "south", { topic: topic.id });
    const third = fileAt(h, 7, 71, { question: "Gauge three?", topic: topic.id });
    h.store.withdraw(third.id, at(70));
    const report = fileAt(h, 7, 61, { kind: "report", question: "Report line one\nsecond line", options: [], pick: null, topic: topic.id });
    h.store.resolve(report.id, at(60));
    const sent = h.file(7, { created: iso(52), origin: "owner", party: "thread", kind: null, question: "check the dam", options: [], pick: null, topic: topic.id } as any);
    h.store.say(sent.id, "check the dam", { reached: true, wantsReply: true }, at(52));
    h.store.reply(sent.id, { text: "dam is fine" }, h.asker(7), at(51));
    h.store.resolve(sent.id, at(50));
    topics.join(topic.id, h.asker(8), undefined, at(40));
    topics.leave(topic.id, h.asker(8), at(30));
    answered(h, 7, 20, "Gauge eight?", "go", { topic: topic.id });
    // The cards that wait, and another topic's cards.
    fileAt(h, 7, 12, { kind: "approval", priority: "high", question: "Merge the fix?", topic: topic.id });
    fileAt(h, 7, 120, { kind: "look", question: "Pick a colour?", topic: topic.id });
    answered(h, 9, 25, "Foreign closed?", "elsewhere");
    fileAt(h, 9, 15, { question: "Foreign open?" });
    giveMessage(h, 7, "Both fixes are in; LAST-WORDS here.");
    await h.ready();
    await h.keys(ESC);
    await clickRow(h, "Reservoir works");
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    await until("the last message", () => boxText(h).includes("LAST-WORDS"));

    const order = ["Reservoir works", "3 earlier", "Report line one", "check the dam", /\bjoined\b/, /\bleft\b/, "Gauge eight?",
      "Merge the fix?", "Pick a colour?", "its last message", "LAST-WORDS", "> write to this topic", /Esc back to the list/];
    const rows = order.map(s => inBox(h, s));
    for (let i = 0; i < order.length; i++) {
      expect([String(order[i]), rows[i]]).not.toEqual([String(order[i]), -1]);
      if (i) expect([String(order[i]), rows[i] > rows[i - 1]]).toEqual([String(order[i]), true]);
    }
    expect(boxRow(h, "Reservoir works")).toMatch(/waiting/);
    const text = boxText(h);
    for (const hidden of ["Gauge one?", "Gauge two?", "Gauge three?", "second line", "Foreign", "Lake drawdown joined"]) expect(text).not.toContain(hidden);
    expect(box(h).filter(l => /\bjoined\b/.test(l))).toHaveLength(1);
    // Words you sent: "you sent", your words once, and the agent's reply.
    const sentRow = boxRow(h, "check the dam");
    expect(sentRow).toContain("you sent");
    expect(sentRow.split("check the dam")).toHaveLength(2);
    expect(sentRow).toMatch(/agent:\s*dam is fine/);
    expect(boxRow(h, "Gauge eight?")).toMatch(/✓.*direction.*you:\s*go/);

    await clickRow(h, "3 earlier");
    const all = ["Gauge one?", "Gauge two?", "Gauge three?", "Report line one", "check the dam", "Gauge eight?", "Merge the fix?"].map(s => inBox(h, s));
    expect(all.every((r, i) => r >= 0 && (!i || r > all[i - 1]))).toBe(true);
    expect(boxRow(h, "Gauge one?")).toMatch(/✓.*you:\s*north please/);
    expect(boxRow(h, "Gauge three?")).toContain("withdrawn");
    expect(boxRow(h, "Gauge three?")).not.toContain("✓");
    expect(box(h).filter(l => /\bjoined\b/.test(l))).toHaveLength(1); // the first session adds none
    expect(boxText(h)).not.toContain("Foreign");
    expect(h.corgi.writes()).toEqual([]);
  });

  test("a history line opens in place with its whole question, options and back-and-forth, closes on the same key or click, and its file stays byte for byte the same", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    const c = fileAt(h, 7, 40, { question: "Which way is **north**?" });
    h.store.say(c.id, "use **raw** stars", { reached: true }, at(35));
    h.store.reply(c.id, { text: "Look **north** now" }, h.asker(7), at(34));
    h.store.resolve(c.id, at(33));
    const path = join(h.state, "resolved", `${c.id}.json`);
    const before = readFileSync(path);
    await h.ready();
    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)).not.toBeNull();
    expect(boxText(h)).not.toContain("Look north now");

    await h.keys(UP); // nothing waits: ↑ reaches the history line
    expect(selectedLine(h)).not.toBeNull();
    await h.keys(ENTER);
    let text = boxText(h);
    expect(text).toContain("Look north now");
    expect(text).not.toContain("Look **north** now");
    expect(text).toContain("use **raw** stars");
    expect(text).toContain("the first way");
    expect(text).toContain("the second way");
    await h.keys("2");
    expect(h.app.view().open?.ui.editor.text).toBe("2"); // a digit is typing, not a pick on the closed card
    await h.keys(BACKSPACE);
    await h.keys(ENTER);
    expect(boxText(h)).not.toContain("Look north now");

    await clickRow(h, "Which way is");
    expect(boxText(h)).toContain("Look north now");
    await clickRow(h, "Which way is");
    expect(boxText(h)).not.toContain("Look north now");
    await h.keys(ESC);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(h.store.find(c.id)?.where).toBe("resolved");
    expect(h.corgi.writes()).toEqual([]);
    expect(h.store.open()).toEqual([]);
  });
});

describe("the cards that wait", () => {
  test("one line each with kind, question, HIGH, whose turn and age; the most pressing card on you is selected; Enter opens it as an ordinary card, Esc comes back to the topic, a second Esc to the list; it can be answered there", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }], columns: 140 });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(300));
    const theirs = fileAt(h, 7, 50, { kind: "approval", priority: "high", question: "Ship the release?", topic: topic.id });
    h.store.say(theirs.id, "wait for the build", { reached: true }, at(45)); // now the agent's turn
    const low = fileAt(h, 7, 200, { kind: "look", priority: "low", question: "Low look?", topic: topic.id });
    const high = fileAt(h, 7, 12, { kind: "direction", priority: "high", question: "High direction?", topic: topic.id });
    const normal = fileAt(h, 7, 90, { kind: "chore", question: "Normal chore?", topic: topic.id });
    await h.ready();
    await h.keys(ESC);
    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)).not.toBeNull();

    const hi = boxRow(h, "High direction?");
    expect(hi).toMatch(/direction/);
    expect(hi).toMatch(/HIGH/);
    expect(hi).toMatch(/yours/);
    expect(hi).toMatch(/\b12m\b/);
    const ag = boxRow(h, "Ship the release?");
    expect(ag).toMatch(/approval/);
    expect(ag).toMatch(/HIGH/);
    expect(ag).not.toMatch(/yours/);
    const lo = boxRow(h, "Low look?");
    expect(lo).not.toMatch(/HIGH/);
    expect(lo).toMatch(/yours/);
    expect(boxRow(h, "Normal chore?")).toMatch(/yours/);
    expect(selectedLine(h)).toBe(`card:${high.id}`);

    await h.keys(ENTER);
    expect(h.openId()).toBe(high.id);
    expect(topicOpen(h)).toBeNull();
    await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();

    // Opened again: answered from there with a digit and Enter.
    await clickRow(h, "Lake drawdown");
    expect(selectedLine(h)).toBe(`card:${high.id}`);
    await h.keys(ENTER);
    expect(h.openId()).toBe(high.id);
    await h.keys("1" + ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "7"]);
    h.corgi.held[0].resolve(ok());
    await until("the card resolved", () => h.where(high.id) === "resolved");
    expect(h.where(low.id)).toBe("open");
    expect(h.where(normal.id)).toBe("open");
  });

  test("a shipped pick is listed with what was picked; opening and moving in the topic change nothing on it; Enter on it objects as in its fold", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    const pick = fileAt(h, 7, 30, { kind: "look", question: "Which illustration?", ships_unless: true });
    await h.ready();
    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)).not.toBeNull();
    const row = boxRow(h, "Which illustration?");
    expect(row).toMatch(/shipped/);
    expect(row).toContain("B");
    expect(row).toContain("the second way");
    await h.keys(DOWN + UP);
    await h.keys(PGUP);
    await h.keys(ESC);
    await clickRow(h, "Lake drawdown");
    let card = h.store.find(pick.id)!.card;
    expect(card.ships_unless).toBe(true);
    expect(card.objected_at).toBeUndefined();

    for (let i = 0; i < 5 && selectedLine(h) !== `card:${pick.id}`; i++) await h.keys(DOWN);
    expect(selectedLine(h)).toBe(`card:${pick.id}`);
    await h.keys(ENTER);
    await settle();
    card = h.store.find(pick.id)!.card;
    expect(card.ships_unless).toBe(false);
    expect(card.objected_at).toBeDefined();
    expect(h.openId()).toBe(pick.id);
    expect(boxText(h)).toMatch(/objection/);
    expect(h.corgi.messages()).toEqual([]);
  });
});

describe("writing to the topic", () => {
  for (const [name, key] of [["Enter", ENTER], ["Alt+Enter", ALT_ENTER], ["Ctrl+S", CTRL_S]] as const) {
    test(`${name} sends the words once to the lead session's pane and files one card on the topic${key === ENTER ? ", closed" : ", kept open with a reply wanted"}`, async () => {
      const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }, { pane: 8, title: "Weekly check-in", section: "ready" }] });
      const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(300));
      await h.ready();
      await clickRow(h, "Lake drawdown");
      expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
      const words = "  use the *north* gauge ";
      await h.keys(words);
      expect(h.app.view().open?.ui.editor.text).toBe(words);
      await h.keys(key);
      expect(h.corgi.messages()).toHaveLength(1);
      const m = h.corgi.messages()[0];
      expect(m.args.slice(0, 2)).toEqual(["message", "7"]);
      expect((m.stdin ?? "").split(words)).toHaveLength(2);
      h.corgi.held[0].resolve(ok());
      await until("the card filed", () => ownerCards(h).length > 0 && h.store.find(ownerCards(h)[0].id)!.card.messages.length > 0);
      await settle();
      const cards = ownerCards(h);
      expect(cards).toHaveLength(1);
      expect(cards[0].topic).toBe(topic.id);
      const said = cards[0].messages.filter(x => x.from === "owner");
      expect(said).toHaveLength(1);
      expect(said[0].text).toBe(words);
      expect(!!said[0].wants_reply).toBe(key !== ENTER);
      expect(h.where(cards[0].id)).toBe(key === ENTER ? "resolved" : "open");
      if (key !== ENTER) expect(h.openId()).toBe(cards[0].id);
      expect(h.corgi.messages()).toHaveLength(1);
    });
  }

  test("a session with no topic file: an input of spaces sends nothing; words sent file a card that carries a topic, and that topic's file is made", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    h.corgi.hold = false;
    await h.ready();
    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)).not.toBeNull();
    await h.keys("    " + ENTER);
    await settle();
    expect(h.corgi.messages()).toEqual([]);
    expect(ownerCards(h)).toEqual([]);
    if (h.app.view().open?.ui.editor.text) for (let i = 0; i < 4; i++) await h.keys(BACKSPACE);
    await h.keys("hello there" + ENTER);
    await until("the words sent", () => h.corgi.messages().length === 1);
    await until("the card resolved", () => ownerCards(h).some(c => h.where(c.id) === "resolved"));
    const cards = ownerCards(h);
    expect(cards).toHaveLength(1);
    expect(cards[0].topic).toBeDefined();
    expect(new TopicStore(h.state).get(cards[0].topic!)).not.toBeNull();
  });
});

describe("opening and leaving leave no trace", () => {
  test("opening, moving and Esc with nothing typed file and send nothing and add no row; words left are kept for that topic only and marked on its header", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", section: "ready" },
      { pane: 8, title: "Weekly check-in", section: "ready" },
    ];
    const h = harness({ now: () => T0, threads });
    const old = fileAt(h, 7, 60, { question: "An old one?" });
    h.store.resolve(old.id, at(59));
    await h.ready();
    const rowsBefore = h.app.view().entries.map(e => ("key" in e ? e.key : e.t));
    const openBefore = readdirSync(join(h.state, "open"));

    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)).not.toBeNull();
    await h.keys(UP);
    await h.keys(DOWN);
    await h.keys(PGUP);
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    expect(h.app.view().entries.map(e => ("key" in e ? e.key : e.t))).toEqual(rowsBefore);
    expect(readdirSync(join(h.state, "open"))).toEqual(openBefore);
    expect(topicFiles(h)).toEqual([]);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.sink.text()).not.toMatch(/not sent/);

    await clickRow(h, "Lake drawdown");
    await h.keys("half a thought");
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    const header = h.sink.lines.find((l, i) => i > 0 && (l ?? "").includes("Lake drawdown")) ?? "";
    expect(header).toMatch(/not sent/);
    expect(h.sink.lines.find((l, i) => i > 0 && (l ?? "").includes("Weekly check-in")) ?? "").not.toMatch(/not sent/);

    await clickRow(h, "Weekly check-in");
    expect(topicOpen(h)?.lead?.pane).toBe(8);
    expect(h.app.view().open?.ui.editor.text).toBe("");
    expect(boxText(h)).not.toContain("half a thought");
    await h.keys(ESC);
    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    expect(h.app.view().open?.ui.editor.text).toBe("half a thought");
    expect(boxText(h)).toContain("half a thought");
    expect(h.corgi.writes()).toEqual([]);
    expect(h.store.open()).toEqual([]);
    expect(topicFiles(h)).toEqual([]);
  });

  test("a topic whose session is gone: its header is a stop for the arrows and opens the topic, which says no agent is on it, keeps an input whose words propose a thread on it with no model call, and still opens its history and its cards", async () => {
    const h = harness({ now: () => T0 });
    const topic = new TopicStore(h.state).ensureFor(h.asker(99), "Old survey", at(300));
    answered(h, 99, 100, "Old resolved question?", "keep the north gauge", { topic: topic.id });
    const waiting = fileAt(h, 99, 50, { question: "Still open question?", topic: topic.id });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, `card:${waiting.id}`);
    await h.keys(UP);
    expect(h.app.view().selected).not.toBe(`card:${waiting.id}`);
    await h.keys(ENTER);
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    expect(boxText(h)).toMatch(/no agent/);
    expect(boxText(h)).not.toContain("> write to this topic");

    // Words land in its input; Ctrl+S proposes a thread on the topic on one card of yours, with no model call; Esc
    // comes back to the topic with the words kept, and Ctrl+C clears them.
    const openFiles = readdirSync(join(h.state, "open")).sort();
    await h.keys("stray words");
    expect(h.app.view().open?.ui.editor.text).toBe("stray words");
    await h.keys(CTRL_S);
    expect(h.app.view().open?.card?.party).toBe("dispatcher");
    expect(readdirSync(join(h.state, "open")).filter(f => !openFiles.includes(f))).toHaveLength(1);
    expect(h.modelCalls).toEqual([]);
    expect(h.corgi.writes()).toEqual([]);
    await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    expect(h.app.view().open?.ui.editor.text).toBe("stray words");
    await h.keys("\x03");
    expect(h.app.view().open?.ui.editor.text).toBe("");

    for (let i = 0; i < 5 && !(selectedLine(h) ?? "").startsWith("history:"); i++) await h.keys(UP);
    await h.keys(ENTER);
    expect(boxText(h)).toContain("keep the north gauge");
    expect(boxText(h)).toContain("the first way");
    for (let i = 0; i < 5 && selectedLine(h) !== `card:${waiting.id}`; i++) await h.keys(DOWN);
    await h.keys(ENTER);
    expect(h.openId()).toBe(waiting.id);
    await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    expect(h.corgi.writes()).toEqual([]);
  });
});

describe("a long last message", () => {
  const LONG = Array.from({ length: 200 }, (_, i) => `line-${String(i + 1).padStart(3, "0")}`).join("\n");
  const lineIds = (h: Harness) => box(h).flatMap(l => l.match(/line-\d{3}/g) ?? []);

  for (const how of ["PgUp", "a click on that line"] as const) {
    test(`with a card waiting, the card's line, the message's end, how many lines are above and the input show at once; ${how} shows it whole`, async () => {
      const h = harness({ now: () => T0, rows: 30, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
      fileAt(h, 7, 20, { question: "The waiting one?" });
      giveMessage(h, 7, LONG);
      await h.ready();
      await h.keys(ESC);
      await clickRow(h, "Lake drawdown");
      expect(topicOpen(h)).not.toBeNull();
      await until("the message", () => lineIds(h).length > 0);
      expect(inBox(h, "The waiting one?")).toBeGreaterThanOrEqual(0);
      expect(lineIds(h)).toContain("line-200");
      expect(inBox(h, "> write to this topic")).toBeGreaterThanOrEqual(0);
      const cut = boxRow(h, /\d+ more lines? of it/);
      const above = Number(/(\d+) more lines? of it/.exec(cut)?.[1]);
      expect(above + lineIds(h).length).toBe(200);
      expect(lineIds(h)).not.toContain("line-001");

      if (how === "a click on that line") await clickRow(h, /\d+ more lines? of it/);
      for (let i = 0; i < 40 && !lineIds(h).includes("line-001"); i++) await h.keys(PGUP);
      expect(lineIds(h)).toContain("line-001");
      expect(h.corgi.writes()).toEqual([]);
    });
  }

  test("with no card waiting, the message is not cut: every line of it can be reached", async () => {
    const h = harness({ now: () => T0, rows: 30, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    giveMessage(h, 7, LONG);
    await h.ready();
    await clickRow(h, "Lake drawdown");
    await until("the message", () => lineIds(h).includes("line-200"));
    const seen = new Set(lineIds(h));
    expect(boxText(h)).not.toMatch(/more lines? of it/);
    for (let i = 0; i < 40 && !seen.has("line-001"); i++) {
      await h.keys(PGUP);
      expect(boxText(h)).not.toMatch(/more lines? of it/);
      for (const id of lineIds(h)) seen.add(id);
    }
    expect(seen.size).toBe(200);
  });
});

describe("what you read is not taken from under you", () => {
  test("a new card in the same topic, even a more pressing one, and a reload do not change which card Enter opens", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(300));
    const first = fileAt(h, 7, 60, { kind: "direction", question: "First one?", topic: topic.id });
    const later = fileAt(h, 7, 30, { kind: "look", priority: "low", question: "Later one?", topic: topic.id });
    await h.ready();
    await h.keys(ESC);
    await clickRow(h, "Lake drawdown");
    expect(selectedLine(h)).toBe(`card:${first.id}`);
    fileAt(h, 7, 1, { kind: "approval", priority: "high", question: "Urgent arrival?", topic: topic.id });
    h.app.loadCards();
    await settle();
    h.app.draw();
    expect(boxText(h)).toContain("Urgent arrival?");
    await h.keys(ENTER);
    expect(h.openId()).toBe(first.id);
    await h.keys(ESC);
    expect(topicOpen(h)).not.toBeNull();

    for (let i = 0; i < 5 && selectedLine(h) !== `card:${later.id}`; i++) await h.keys(DOWN);
    expect(selectedLine(h)).toBe(`card:${later.id}`);
    fileAt(h, 7, 0, { kind: "approval", priority: "high", question: "Second arrival?", topic: topic.id });
    h.app.loadCards();
    await settle();
    h.app.draw();
    await h.keys(ENTER);
    expect(h.openId()).toBe(later.id);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("history is read on opening and with the reload, not per frame: a card resolved while the topic is open joins the history after the reload", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
    const c = fileAt(h, 7, 30, { question: "Resolved meanwhile?" });
    let reads = 0;
    h.app.d.readArchived = () => (reads++, h.store.archived());
    await h.ready();
    await h.keys(ESC);
    reads = 0;
    await clickRow(h, "Lake drawdown");
    await settle();
    expect(reads).toBeGreaterThanOrEqual(1);
    const afterOpen = reads;
    for (let i = 0; i < 5; i++) h.app.draw();
    await settle();
    expect(reads).toBe(afterOpen);
    expect(boxRow(h, "Resolved meanwhile?")).not.toContain("✓");

    expect(h.store.say(c.id, "done with it", { reached: true, resolve: true }, at(1)).ok).toBe(true); // another process
    h.app.draw();
    expect(reads).toBe(afterOpen);
    h.app.loadCards();
    await settle();
    h.app.draw();
    expect(reads).toBeGreaterThan(afterOpen);
    expect(boxRow(h, "Resolved meanwhile?")).toMatch(/✓.*you:\s*done with it/);
  });

  test("a history read that ends after its topic was left and another opened draws nothing of the old topic", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", section: "ready" },
      { pane: 8, title: "Weekly check-in", section: "ready" },
    ];
    const h = harness({ now: () => T0, threads });
    answered(h, 7, 50, "Seven's old question?", "seven");
    answered(h, 8, 40, "Eight's old question?", "eight");
    await h.ready();
    const reads: { pane: number | undefined; d: ReturnType<typeof deferred<Card[]>> }[] = [];
    h.app.d.readArchived = () => {
      const d = deferred<Card[]>();
      reads.push({ pane: topicOpen(h)?.lead?.pane ?? undefined, d });
      return d.promise;
    };
    await clickRow(h, "Lake drawdown");
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    const forSeven = reads.length;
    expect(forSeven).toBeGreaterThanOrEqual(1);
    await h.keys(ESC);
    await clickRow(h, "Weekly check-in");
    expect(topicOpen(h)?.lead?.pane).toBe(8);
    expect(reads.length).toBeGreaterThan(forSeven);

    // The old reads end first, with the whole archive.
    for (const r of reads.slice(0, forSeven)) r.d.resolve(h.store.archived());
    await settle();
    h.app.draw();
    expect(boxText(h)).not.toContain("Seven's old question?");
    for (const r of reads.slice(forSeven)) r.d.resolve(h.store.archived());
    await settle();
    h.app.draw();
    expect(boxText(h)).toContain("Eight's old question?");
    expect(boxText(h)).not.toContain("Seven's old question?");

    // Again, with the old read ending last: it neither draws its topic nor takes away the one shown.
    await h.keys(ESC);
    const start = reads.length;
    await clickRow(h, "Lake drawdown");
    const sevenAgain = reads.length;
    expect(sevenAgain).toBeGreaterThan(start);
    await h.keys(ESC);
    await clickRow(h, "Weekly check-in");
    expect(reads.length).toBeGreaterThan(sevenAgain);
    for (const r of reads.slice(sevenAgain)) r.d.resolve(h.store.archived());
    await settle();
    h.app.draw();
    expect(boxText(h)).toContain("Eight's old question?");
    for (const r of reads.slice(start, sevenAgain)) r.d.resolve(h.store.archived());
    await settle();
    h.app.draw();
    expect(boxText(h)).toContain("Eight's old question?");
    expect(boxText(h)).not.toContain("Seven's old question?");
  });
});

describe("untrusted text in the topic view", () => {
  test("control sequences in a session's title, a question, an answer and the last message never reach the terminal; the words around them show", async () => {
    const title = "Lake\x1b]52;c;SGVsbG8=\x07 drawdown";
    const h = harness({ now: () => T0, columns: 140, rows: 50, threads: [{ pane: 7, title, section: "ready" }] });
    fileAt(h, 7, 20, { question: "Pick a\x1b[2J gauge\x07 now?" });
    answered(h, 7, 30, "Old\x9b2J question?", "my\x1b]0;evil\x07 answer");
    giveMessage(h, 7, "Message\x1b]52;c;QQ==\x07 body\x1b[2J end\x9b1;1H.");
    await h.ready();
    await h.keys(ESC);
    const raw: string[] = [];
    const write = h.app.d.stdout.write.bind(h.app.d.stdout);
    h.app.d.stdout.write = ((s: string) => (raw.push(s), write(s))) as typeof h.app.d.stdout.write;
    await clickRow(h, "drawdown");
    expect(topicOpen(h)).not.toBeNull();
    await until("the last message", () => boxText(h).includes("body"));
    for (let i = 0; i < 5 && !(selectedLine(h) ?? "").startsWith("history:"); i++) await h.keys(UP);
    await h.keys(ENTER); // the closed card opens in place, its answer whole
    const out = raw.join("");
    for (const words of ["drawdown", "Pick a", "gauge", "Old", "question?", "answer", "Message", "body", "end"]) expect([words, out.includes(words)]).toEqual([words, true]);
    for (const bad of ["\x1b]", "\x07", "\x9b", "\x1b[2J", "\x1b[1;1H."]) expect([JSON.stringify(bad), out.includes(bad)]).toEqual([JSON.stringify(bad), false]);
  });

  for (const columns of [40, 120]) {
    test(`no drawn line is wider than the screen at ${columns} columns, with wide text in the title, questions and answers`, async () => {
      const wide = "湖の水位を下げる計画🌊🌊";
      const h = harness({ now: () => T0, columns, rows: 40, threads: [{ pane: 7, title: wide.repeat(4), section: "ready" }] });
      fileAt(h, 7, 20, { question: "水位計はどれを信頼すべき？🙂".repeat(6) });
      answered(h, 7, 30, "どちらの道？🧭".repeat(8), "北の道を使ってください🙏".repeat(6));
      const sent = h.file(7, { created: iso(25), origin: "owner", party: "thread", kind: null, question: "ダムを確認して🙂".repeat(8), options: [], pick: null } as any);
      h.store.say(sent.id, "ダムを確認して🙂".repeat(8), { reached: true }, at(25));
      h.store.reply(sent.id, { text: "ダムは大丈夫です✅".repeat(8) }, h.asker(7), at(24));
      h.store.resolve(sent.id, at(23));
      giveMessage(h, 7, "最後のメッセージ🎉".repeat(30));
      await h.ready();
      await h.keys(ESC);
      const tooWide = () => h.sink.lines.filter(l => Bun.stringWidth(l ?? "") > columns);
      expect(tooWide()).toEqual([]);
      await walkTo(h, "thread:pane:7");
      await h.keys(ENTER);
      expect(topicOpen(h)).not.toBeNull();
      await until("the last message", () => boxText(h).includes("最後"));
      expect(tooWide()).toEqual([]);
      for (let i = 0; i < 6; i++) {
        await h.keys(UP);
        if ((selectedLine(h) ?? "").startsWith("history:")) await h.keys(ENTER);
        expect(tooWide()).toEqual([]);
      }
    });
  }
});

describe("what did not change", () => {
  test("Tab on a topic's header and inside the topic goes to the lead session's pane and sends nothing", async () => {
    const h = harness({ now: () => T0 });
    const card = fileAt(h, 7, 20, { question: "Which gauge?" });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, `card:${card.id}`);
    await h.keys(UP);
    await h.keys(TAB);
    await until("the focus from the header", () => h.corgi.writes().length === 1);
    await h.keys(ENTER);
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    await h.keys(TAB);
    await until("the focus from the topic", () => h.corgi.writes().length === 2);
    expect(h.corgi.writes().map(w => w.args.slice(0, 2))).toEqual([["focus", "7"], ["focus", "7"]]);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("answering a card opened from the list resolves it and the next card opens; a fold opens and closes on Enter; typing with a card row selected goes to the bottom line", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown" }, { pane: 8, title: "Weekly check-in" }, { pane: 9, title: "Survey worker" }] });
    h.corgi.hold = false;
    const a = fileAt(h, 7, 60, { kind: "approval", question: "First to answer?" });
    const b = fileAt(h, 8, 30, { kind: "look", question: "Second to answer?" });
    await h.ready();
    expect(h.openId()).toBe(a.id);
    await h.keys("1" + ENTER);
    await until("the answer resolved", () => h.where(a.id) === "resolved");
    expect(h.openId()).toBe(b.id);
    await h.keys(ESC);

    await walkTo(h, "fold:quiet");
    await h.keys(ENTER);
    expect(h.sink.text()).toContain("Survey worker");
    await h.keys(ENTER);
    expect(h.sink.text()).not.toContain("Survey worker");

    await walkTo(h, `card:${b.id}`);
    await h.keys("hello");
    expect(h.app.view().open).toBeNull();
    expect(h.app.screen.bottom.text).toBe("hello");
  });
});
