// Independent tests of TOPIC-WORDS, from docs/design/PLAN-topics.md ("The words, and the end of the new card to a
// thread", "The open topic, in full") and docs/reference.md ("Screen", "Keys", "Topics", the commands), not from the
// code:
// - the words: "by topic", "send to a topic (@name)", /sort and /filter take "topic" (and still "thread"), their menus
//   offer "topic", and no screen or the help says "by thread", "this thread" or "card to a thread";
// - typing on a session's row and `@name WORDS` open the topic with the words in its input; nothing is sent until
//   Enter there; what is sent and filed is what the same words typed in a topic opened with Enter make;
// - words kept in a topic are joined, never lost (Esc, a reload, the session's first card, /restart, an older tab's
//   saved card to a thread, a session gone by the restart);
// - the new card to a thread is gone: no row of its own, the header says "not sent", also for a folded session;
// - what @name matches, and a topic no agent is on;
// - what did not change, and no line wider than the screen with the @ menu over wide titles.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi, a real CardStore and TopicStore in
// temporary folders, a fixed clock.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, cleanAll, CTRL_S, DOWN, ENTER, ESC, harness, ok, settle, TAB, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import type { Card } from "./cards";
import { TopicStore } from "./topics";

const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (minAgo: number) => new Date(T0 - minAgo * 60_000);
const CTRL_V = "\x16";
const CTRL_F = "\x06";
const CTRL_R = "\x12";
const PGDN = "\x1b[6~";

/** Environment changes a test made, put back after it. */
const savedEnv: [string, string | undefined][] = [];
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    savedEnv.push([k, process.env[k]]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
afterEach(() => {
  while (savedEnv.length) {
    const [k, v] = savedEnv.pop()!;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  cleanAll();
});

/** Two sessions that wait on you and filed no card: each has a row of its own in the list. */
const WAITING: LiveThread[] = [
  { pane: 7, title: "Lake drawdown", section: "ready" },
  { pane: 8, title: "Weekly check-in", section: "ready" },
];

const opened = (h: Harness) => h.app.view().open;
const topicOpen = (h: Harness) => opened(h)?.topic ?? null;
const inputText = (h: Harness) => opened(h)?.ui.editor.text ?? null;
const ownerCards = (h: Harness) => [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
const ownerSaid = (c: Card) => c.messages.filter(m => m.from === "owner");
const rowKeys = (h: Harness) => h.app.queue().entries.flatMap(e => ("key" in e && e.key ? [e.key] : []));
const openFiles = (h: Harness) => (existsSync(join(h.state, "open")) ? readdirSync(join(h.state, "open")).sort() : []);
const topicFiles = (h: Harness) => (existsSync(join(h.state, "topics")) ? readdirSync(join(h.state, "topics")).filter(f => f.endsWith(".json")) : []);
/** The list's row that holds `s`, the head line left out. */
const listRow = (h: Harness, s: string) => h.sink.lines.find((l, i) => i > 0 && (l ?? "").includes(s)) ?? "";

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

/** Types `s` one key at a time, as a person does. */
async function typeSlowly(h: Harness, s: string) {
  for (const ch of s) await h.keys(ch);
}

/** Lets the held `corgi message` calls succeed and waits for the cards they record. */
async function release(h: Harness, n: number) {
  await until(`${n} message(s) sent`, () => h.corgi.messages().length >= n);
  for (const d of h.corgi.held.splice(0)) d.resolve(ok());
  await until("the cards recorded", () => ownerCards(h).length >= n && ownerCards(h).every(c => ownerSaid(c).length > 0));
  await settle();
}

/** Every frame the app writes from now on, as plain text. */
function record(h: Harness): () => string {
  const out: string[] = [];
  const write = h.app.d.stdout.write.bind(h.app.d.stdout);
  h.app.d.stdout.write = ((s: string) => (out.push(s), write(s))) as typeof h.app.d.stdout.write;
  return () => out.join("").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "\n");
}

describe("the words say topic (R1)", () => {
  test("the head line says by topic, the bottom line says send to a topic (@name); no screen, the menus or the help say by thread, this thread or card to a thread", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    const seven = h.file(7, { question: "Seven's question?" });
    h.file(8, { question: "Eight's question?" });
    const frames = record(h);
    await h.ready();
    await h.keys(ESC);
    expect(h.sink.lines[0]).toContain("by topic");
    expect(h.sink.text()).toContain("send to a topic (@name)");

    // Every sort and every view, with a card selected so the view can narrow to its workspace and topic.
    await walkTo(h, `card:${seven.id}`);
    // Round the sorts and the views, back to by topic and everything.
    const sortsSeen = new Set<string>();
    for (let i = 0; i < 12 && (sortsSeen.size === 0 || !h.sink.lines[0].includes("by topic")); i++) {
      await h.keys(CTRL_R);
      sortsSeen.add(h.sink.lines[0]);
    }
    expect(sortsSeen.size).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < 6 && (i === 0 || !h.sink.lines[0].includes("everything")); i++) await h.keys(CTRL_F);
    expect(h.sink.lines[0]).toContain("everything");
    await h.keys(ENTER); // the card
    await h.keys(ESC);
    await walkTo(h, `card:${seven.id}`);
    await h.keys(UP + ENTER); // its topic
    expect(topicOpen(h)).not.toBeNull();
    await h.keys(ESC + ESC);

    await h.keys("/sort ");
    const sortMenu = h.app.view().bottom.commands!.map(c => c.label);
    expect(sortMenu).toContain("topic");
    expect(sortMenu).not.toContain("thread");
    h.app.screen.bottom.clear();
    await h.keys("/filter ");
    const filterMenu = h.app.view().bottom.commands!.map(c => c.label);
    expect(filterMenu).toContain("topic");
    expect(filterMenu).not.toContain("thread");
    h.app.screen.bottom.clear();
    await h.keys(ESC);

    // The help, every page of it.
    const helpFrom = frames().length;
    await h.keys("/help" + ENTER);
    for (let i = 0; i < 12; i++) await h.keys(PGDN);
    const help = frames().slice(helpFrom);
    expect(help).toMatch(/topic/);
    expect(help).not.toMatch(/card to a thread/i);
    await h.keys(ESC);

    const all = frames();
    expect(all).not.toMatch(/by thread/i);
    expect(all).not.toMatch(/this thread/i);
    expect(all).not.toMatch(/card to a thread/i);
  });

  test("/sort topic and /sort thread both sort by topic; /filter topic and /filter thread both narrow the view to the selected row's topic and hide another session's cards in the same workspace", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    h.file(7, { question: "Seven's question?" });
    const eight = h.file(8, { question: "Eight's question?" });
    await h.ready();
    await h.keys(ESC);
    for (const word of ["topic", "thread"]) {
      await h.keys("/sort age" + ENTER);
      expect(h.sink.lines[0]).not.toContain("by topic");
      await h.keys(`/sort ${word}` + ENTER);
      expect(h.sink.lines[0]).toContain("by topic");
    }
    for (const word of ["topic", "thread"]) {
      await h.keys("/filter off" + ENTER);
      expect(h.sink.text()).toContain("Seven's question?");
      await walkTo(h, `card:${eight.id}`);
      await h.keys(`/filter ${word}` + ENTER);
      expect(h.sink.text()).toContain("Eight's question?");
      expect(h.sink.text()).not.toContain("Seven's question?");
      expect(h.sink.lines[0]).toContain("Weekly check-in");
    }
    expect(h.corgi.writes()).toEqual([]);
  });
});

describe("typing on a session's row opens its topic (R2, R10, R11, R12)", () => {
  test("typed one key at a time, the words land in the topic's input in order; nothing is sent or filed and no row is added; Enter then sends once, to that session", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    await h.ready();
    await h.keys(ESC);
    const before = rowKeys(h);
    await walkTo(h, "thread:pane:7");
    const words = "use the *north* gauge, 50%";
    await typeSlowly(h, words);
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    expect(inputText(h)).toBe(words);
    expect(h.app.view().bottom.editor.text).toBe("");
    expect(h.corgi.writes()).toEqual([]);
    expect(ownerCards(h)).toEqual([]);
    expect(rowKeys(h)).toEqual(before);

    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0];
    expect(m.args.slice(0, 2)).toEqual(["message", "7"]);
    expect((m.stdin ?? "").split(words)).toHaveLength(2);
    await release(h, 1);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(ownerCards(h)).toHaveLength(1);
  });

  test("what reaches the agent and the card that records it are the same as when the topic is opened with Enter and the same words are typed there", async () => {
    const run = async (how: "enter" | "type") => {
      const h = harness({ now: () => T0, threads: WAITING });
      h.corgi.hold = false;
      await h.ready();
      await h.keys(ESC);
      await walkTo(h, "thread:pane:7");
      if (how === "enter") {
        await h.keys(ENTER);
        expect(inputText(h)).toBe("");
      }
      await typeSlowly(h, "check the spillway");
      await h.keys(ENTER);
      await until("the card resolved", () => ownerCards(h).some(c => h.where(c.id) === "resolved"));
      await settle();
      expect(h.corgi.messages()).toHaveLength(1);
      const cards = ownerCards(h);
      expect(cards).toHaveLength(1);
      const c = cards[0];
      const neutral = (s: string) => s.split(c.id).join("<card>").split(c.topic ?? "<none>").join("<topic>")
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
      return { args: h.corgi.messages()[0].args, stdin: neutral(h.corgi.messages()[0].stdin ?? ""), card: neutral(JSON.stringify(c)), where: h.where(c.id) };
    };
    const viaEnter = await run("enter");
    const viaTyping = await run("type");
    expect(viaTyping.stdin).toContain("check the spillway");
    expect(viaTyping).toEqual(viaEnter);
  });

  for (const [name, key] of [["Enter", ENTER], ["Alt+Enter", ALT_ENTER], ["Ctrl+S", CTRL_S]] as const) {
    test(`${name} in a topic opened by typing sends once; the recorded card is ${key === ENTER ? "closed and wants nothing more" : "open and wants a reply"}`, async () => {
      const h = harness({ now: () => T0, threads: WAITING });
      await h.ready();
      await h.keys(ESC);
      await walkTo(h, "thread:pane:8");
      await h.keys("is it done?");
      await h.keys(key);
      await release(h, 1);
      const [card] = ownerCards(h);
      expect(ownerSaid(card).map(m => m.text)).toEqual(["is it done?"]);
      expect(!!ownerSaid(card)[0].wants_reply).toBe(key !== ENTER);
      expect(h.where(card.id)).toBe(key === ENTER ? "resolved" : "open");
      expect(h.corgi.messages()).toHaveLength(1);
      expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "8"]);
    });
  }

  test("a session with a topic file and one without both take words typed on their row and send them as one: one message each, a card on the topic, the topic's file there", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    const filed = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(300));
    h.corgi.hold = false;
    await h.ready();
    await h.keys(ESC);
    for (const pane of [7, 8]) {
      await walkTo(h, `thread:pane:${pane}`);
      await h.keys(`words for ${pane}`);
      expect(topicOpen(h)?.lead?.pane).toBe(pane);
      await h.keys(ENTER);
      await until(`the card for ${pane}`, () => ownerCards(h).some(c => h.where(c.id) === "resolved" && ownerSaid(c)[0]?.text === `words for ${pane}`));
      if (opened(h)) await h.keys(ESC);
      await h.keys(ESC);
    }
    const sent = h.corgi.messages().map(m => m.args[1]);
    expect(sent).toEqual(["7", "8"]);
    const byPane = (p: number) => ownerCards(h).find(c => ownerSaid(c)[0]?.text === `words for ${p}`)!;
    expect(byPane(7).topic).toBe(filed.id);
    expect(byPane(8).topic).toBeDefined();
    expect(byPane(8).topic).not.toBe(filed.id);
    expect(new TopicStore(h.state).get(byPane(8).topic!)).not.toBeNull();
  });

  test("Enter on a session's row opens its topic with an empty input; Tab in a topic opened by typing goes to the session's pane, sends nothing and keeps the words", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    expect(inputText(h)).toBe("");
    await h.keys(ESC + ESC);
    await walkTo(h, "thread:pane:8");
    await h.keys("not yet");
    await h.keys(TAB);
    await until("the focus", () => h.corgi.writes().length === 1);
    expect(h.corgi.writes()[0].args.slice(0, 2)).toEqual(["focus", "8"]);
    expect(h.corgi.messages()).toEqual([]);
    expect(inputText(h)).toBe("not yet");
  });

  test("on a row whose session has a card, typing goes to the bottom line; / on a session's row with no card starts a command on the bottom line, which runs", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    h.file(7, { question: "Seven's question?" });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys("hello");
    expect(opened(h)).toBeNull();
    expect(h.app.view().bottom.editor.text).toBe("hello");
    h.app.screen.bottom.clear();
    await h.keys(ESC);

    await walkTo(h, "thread:pane:8");
    await h.keys("/");
    expect(opened(h)).toBeNull();
    expect(h.app.view().bottom.editor.text).toBe("/");
    await h.keys("sort age" + ENTER);
    expect(h.app.screen.sort).toBe("age");
    expect(h.app.screen.keptTopics()).toEqual([]);
    expect(h.corgi.writes()).toEqual([]);
  });
});

describe("@name on the bottom line (R3, R4, R5, R6, R10)", () => {
  for (const [name, key] of [["Enter", ENTER], ["Alt+Enter", ALT_ENTER], ["Ctrl+S", CTRL_S]] as const) {
    test(`@name WORDS with a picture pasted first opens the topic with both and empties the bottom line; nothing goes until ${name}, which sends the words and the picture's path once`, async () => {
      let pic = "";
      const h = harness({ now: () => T0, threads: WAITING, clipboard: state => ({ pictures: [(pic = join(state, "pictures", "gauge.png"))] }) });
      await h.ready();
      await h.keys(ESC);
      await h.keys(CTRL_V);
      expect(h.app.view().bottom.pictures).toEqual([pic]);
      await h.keys("@weekly please rerun it");
      await h.keys(ENTER);
      expect(topicOpen(h)?.lead?.pane).toBe(8);
      expect(inputText(h)).toBe("please rerun it");
      expect(opened(h)?.ui.pictures).toEqual([pic]);
      expect(h.app.view().bottom.editor.text).toBe("");
      expect(h.app.view().bottom.pictures).toEqual([]);
      expect(h.corgi.writes()).toEqual([]);
      expect(ownerCards(h)).toEqual([]);
      expect(h.modelCalls).toEqual([]);

      await h.keys(key);
      await release(h, 1);
      const m = h.corgi.messages();
      expect(m).toHaveLength(1);
      expect(m[0].args.slice(0, 2)).toEqual(["message", "8"]);
      expect((m[0].stdin ?? "").split("please rerun it")).toHaveLength(2);
      expect((m[0].stdin ?? "").split(pic)).toHaveLength(2);
      const [card] = ownerCards(h);
      expect(ownerSaid(card)).toHaveLength(1);
      expect(ownerSaid(card)[0].text).toBe("please rerun it");
      // The picture is recorded once, on the card or on the message that sent it.
      expect([...(card.pictures ?? []), ...ownerSaid(card).flatMap(x => x.pictures ?? [])]).toEqual([pic]);
      expect(!!ownerSaid(card)[0].wants_reply).toBe(key !== ENTER);
      expect(h.where(card.id)).toBe(key === ENTER ? "resolved" : "open");
      expect(h.modelCalls).toEqual([]);
    });
  }

  test("words kept in a topic are not lost when @name brings more: both are in the input, the earlier first, and one Enter sends them together once", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "thread:pane:8");
    await h.keys("first part");
    await h.keys(ESC);
    expect(opened(h)).toBeNull();
    await h.keys(ESC);
    await h.keys("@weekly second part");
    await h.keys(ENTER);
    expect(topicOpen(h)?.lead?.pane).toBe(8);
    const text = inputText(h) ?? "";
    expect(text.indexOf("first part")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("second part")).toBeGreaterThan(text.indexOf("first part"));
    expect(h.corgi.writes()).toEqual([]);

    await h.keys(ENTER);
    await release(h, 1);
    expect(h.corgi.messages()).toHaveLength(1);
    const stdin = h.corgi.messages()[0].stdin ?? "";
    expect(stdin.split(text)).toHaveLength(2);
    const cards = ownerCards(h);
    expect(cards).toHaveLength(1);
    expect(ownerSaid(cards[0]).map(m => m.text)).toEqual([text]);
  });

  test("@ matches a named topic by its name, a session with no topic file by its own title, and a topic no agent is on; live ones first; the menu shows the titles", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", section: "ready" },
      { pane: 8, title: "Weekly check-in", section: "ready" },
    ];
    const h = harness({ now: () => T0, threads });
    const topics = new TopicStore(h.state);
    topics.rename(topics.ensureFor(h.asker(8), "Weekly check-in", at(300)).id, "Survey of the lake");
    // Gone, and its title would sort first by the letters and by title: only "live first" puts it last.
    topics.ensureFor({ ...h.asker(99), title: "Lake archive" }, "Lake archive", at(400));
    await h.ready();
    await h.keys(ESC);
    const count = (s: string) => h.sink.text().split(s).length - 1;
    const before = { drawdown: count("Lake drawdown"), survey: count("Survey of the lake"), archive: count("Lake archive") };
    await h.keys("@lake");
    const titles = h.app.view().bottom.matches.map(m => m.title);
    expect(titles).toEqual(["Lake drawdown", "Survey of the lake", "Lake archive"]);
    expect(count("Lake drawdown")).toBeGreaterThan(before.drawdown);
    expect(count("Survey of the lake")).toBeGreaterThan(before.survey);
    expect(count("Lake archive")).toBeGreaterThan(before.archive);

    h.app.screen.bottom.clear();
    await h.keys("@survey");
    expect(h.app.view().bottom.matches.map(m => m.title)).toEqual(["Survey of the lake"]);
    await h.keys(ENTER);
    expect(topicOpen(h)?.lead?.pane).toBe(8);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("a topic no agent is on, reached by @name WORDS and Enter, opens; the words stay on the bottom line, the screen says why, and nothing is sent, filed or started", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    const gone = new TopicStore(h.state).ensureFor({ ...h.asker(99), title: "Old survey" }, "Old survey", at(400));
    await h.ready();
    await h.keys(ESC);
    const before = openFiles(h);
    await h.keys("@old check the gauges");
    await h.keys(ENTER);
    expect(topicOpen(h)?.key).toBe(`topic:${gone.id}`);
    expect(topicOpen(h)?.lead ?? null).toBeNull();
    expect(h.app.view().bottom.editor.text).toContain("check the gauges");
    expect(h.sink.text()).toMatch(/bottom line/);
    await h.keys(ESC);
    expect(opened(h)).toBeNull();
    expect(h.app.view().bottom.editor.text).toContain("check the gauges");
    expect(h.corgi.writes()).toEqual([]);
    expect(h.modelCalls).toEqual([]);
    expect(ownerCards(h)).toEqual([]);
    expect(openFiles(h)).toEqual(before);
    expect(h.outboxFiles()).toEqual([]);
    expect(topicFiles(h)).toEqual([`${gone.id}.json`]);
  });
});

describe("the new card to a thread is gone, and words are never lost (R7, R8)", () => {
  test("after typing on a session's row and Esc: no row of its own, no writing row; the header says not sent, also once the session's fold is shut; after the send the mark is gone", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: "Lake drawdown", status: "working" },
      { pane: 8, title: "Weekly check-in", status: "working" },
    ];
    const h = harness({ now: () => T0, threads });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "fold:working");
    await h.keys(ENTER);
    await walkTo(h, "thread:pane:7");
    await h.keys("when you are done");
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    await h.keys(ESC);
    // Shut the fold again: the other session leaves the list, this one keeps its header.
    await walkTo(h, "fold:working");
    await h.keys(ENTER);
    expect(rowKeys(h).some(k => k.startsWith("draft:"))).toBe(false);
    expect(h.sink.lines.slice(1).some(l => /\bwriting\b/i.test(l ?? ""))).toBe(false);
    expect(listRow(h, "Weekly check-in")).toBe("");
    expect(listRow(h, "Lake drawdown")).toMatch(/not sent/);
    expect(h.sink.lines.slice(1).filter(l => (l ?? "").includes("Lake drawdown"))).toHaveLength(1);

    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(inputText(h)).toBe("when you are done");
    await h.keys(ENTER);
    await release(h, 1);
    if (opened(h)) await h.keys(ESC);
    expect(h.sink.text()).not.toMatch(/not sent/);
    expect(h.app.screen.keptTopics()).toEqual([]);
  });

  test("kept words are in the input after Esc and opening again, after a reload, and after the session files its first card and its topic gets a file; one Enter then sends them once", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys("keep these words");
    await h.keys(ESC + ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(inputText(h)).toBe("keep these words");
    await h.keys(ESC + ESC);

    h.app.loadCards();
    await settle();
    h.app.draw();
    expect(listRow(h, "Lake drawdown")).toMatch(/not sent/);

    // The session files its first card: its topic is made, under a new key.
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(1));
    const asked = h.file(7, { question: "Which gauge first?", topic: topic.id, created: at(1).toISOString() });
    h.app.loadCards();
    await settle();
    h.app.draw();
    if (opened(h)) await h.keys(ESC);
    expect(listRow(h, "Lake drawdown")).toMatch(/not sent/);
    await walkTo(h, `card:${asked.id}`);
    await h.keys(UP + ENTER); // its topic's header
    expect(topicOpen(h)?.key).toBe(`topic:${topic.id}`);
    expect(inputText(h)).toBe("keep these words");
    expect(h.sink.text()).toContain("keep these words");
    expect(h.corgi.writes()).toEqual([]);

    await h.keys(ENTER);
    await release(h, 1);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "7"]);
    expect((h.corgi.messages()[0].stdin ?? "").split("keep these words")).toHaveLength(2);
    const mine = ownerCards(h);
    expect(mine).toHaveLength(1);
    expect(mine[0].topic).toBe(topic.id);
    expect(ownerSaid(mine[0]).map(m => m.text)).toEqual(["keep these words"]);
    expect(h.where(asked.id)).toBe("open"); // the agent's card is not answered by them
    expect(h.app.screen.keptTopics()).toEqual([]);
  });
});

describe("/restart (R9)", () => {
  /** What /restart saves, and the name and token of the variable it hands the next process. */
  async function restartOut(h: Harness) {
    let env: NodeJS.ProcessEnv = {};
    h.app.d.exec = (_p, _a, e) => void (env = { ...e });
    h.app.restart();
    const name = Object.keys(env).find(k => env[k] !== process.env[k]);
    expect(name).toBeDefined();
    return { name: name!, token: env[name!]! };
  }

  /** The next tab on the same state folder, started as after a restart. Its child (`corgi watch`) is /bin/true, with
   * HOME and the state paths in the test's folder. */
  async function nextTab(h: Harness, threads: LiveThread[], v: { name: string; token: string }) {
    setEnv({ [v.name]: v.token, HOME: h.state, XDG_STATE_HOME: h.state, WHISTLE_STATE: h.state });
    const next = harness({ now: () => T0, state: h.state, threads });
    next.app.d.stdin = { on() {}, off() {}, isTTY: false } as any;
    (next.app.d as any).corgiBin = "/bin/true";
    const frames = record(next);
    next.app.start();
    await next.ready();
    return { next, frames };
  }

  test("the bottom line and its picture, and words kept in topics, come back where they were; words for a session gone by then are on the bottom line, and the screen says so", async () => {
    let pic = "";
    const h = harness({ now: () => T0, threads: WAITING, clipboard: state => ({ pictures: [(pic = join(state, "pictures", "dam.png"))] }) });
    const named = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(300));
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys("for seven");
    await h.keys(ESC + ESC);
    await walkTo(h, "thread:pane:8");
    await h.keys("for eight");
    await h.keys(ESC + ESC);
    await h.keys(CTRL_V);
    await h.keys("half a question");
    expect(h.app.view().bottom.pictures).toEqual([pic]);
    const v = await restartOut(h);

    // Session 8 is gone when the tab comes back.
    const { next, frames } = await nextTab(h, [WAITING[0]], v);
    try {
      await settle();
      next.app.draw();
      const bottom = next.app.view().bottom.editor.text;
      expect(bottom).toContain("half a question");
      expect(bottom).toContain("for eight");
      expect(next.app.view().bottom.pictures).toEqual([pic]);
      expect(frames()).toMatch(/gone[^\n]*bottom line|bottom line[^\n]*gone/);
      next.app.screen.bottom.clear();
      next.app.screen.bottomPictures = [];
      await next.keys(ESC);
      await walkTo(next, "thread:pane:7");
      await next.keys(ENTER);
      expect(topicOpen(next)?.key).toBe(`topic:${named.id}`);
      expect(inputText(next)).toBe("for seven");
      expect(next.corgi.writes()).toEqual([]);
    } finally {
      (next.app as any).stop();
    }
  });

  test("a saved file from the older tab, holding an unsent card to a thread, is still read: its words and picture are in that session's topic's input, with no row of their own", async () => {
    const h = harness({ now: () => T0, threads: WAITING });
    // As the older code's Screen.restartDrafts wrote it: the card to a thread kept under `draft:` + the thread's key.
    const token = crypto.randomUUID();
    writeFileSync(join(h.state, `restart-${token}.json`), JSON.stringify({
      bottom: "",
      pictures: [],
      cards: [{ key: "draft:pane:8", text: "the older tab's words", pictures: ["/pictures/old.png"], pick: null, choicesSig: "" }],
    }), { mode: 0o600 });
    // The variable's name, as the older restart.ts set it.
    const { next } = await nextTab(h, WAITING, { name: "WHISTLE_RESTART_DRAFTS", token });
    try {
      await settle();
      next.app.draw();
      expect(rowKeys(next).some(k => k.startsWith("draft:"))).toBe(false);
      expect(listRow(next, "Weekly check-in")).toMatch(/not sent/);
      await next.keys(ESC);
      await walkTo(next, "thread:pane:8");
      await next.keys(ENTER);
      expect(topicOpen(next)?.lead?.pane).toBe(8);
      expect(inputText(next)).toBe("the older tab's words");
      expect(opened(next)?.ui.pictures).toEqual(["/pictures/old.png"]);
      expect(next.app.view().bottom.editor.text).toBe("");
      expect(next.corgi.writes()).toEqual([]);
    } finally {
      (next.app as any).stop();
    }
  });
});

describe("drawing (R13)", () => {
  /** Opens the @ menu over three live sessions and one topic no agent is on, all with wide titles, and checks every
   * drawn row's width on the way. */
  async function menuFits(columns: number, goneTitle: string) {
    const threads: LiveThread[] = [
      { pane: 7, title: "湖の水位を下げる計画🌊🌊".repeat(4), section: "ready" },
      { pane: 8, title: "週次の確認🙂✅".repeat(6) },
      { pane: 9, title: "Survey 調査🧭".repeat(5), status: "working" },
    ];
    const h = harness({ now: () => T0, columns, rows: 30, threads });
    new TopicStore(h.state).ensureFor({ ...h.asker(99), title: goneTitle }, goneTitle, at(400));
    await h.ready();
    await h.keys(ESC);
    const tooWide = () => h.sink.lines.filter(l => Bun.stringWidth(l ?? "") > columns);
    expect(tooWide()).toEqual([]);
    await h.keys("@");
    expect(h.app.view().bottom.matches.length).toBe(4);
    expect(tooWide()).toEqual([]);
    await h.keys(DOWN + DOWN + DOWN);
    expect(tooWide()).toEqual([]);
    await h.keys(" 言葉🎉".repeat(10));
    expect(tooWide()).toEqual([]);
  }

  for (const columns of [40, 120]) {
    test(`no drawn line is wider than the screen at ${columns} columns with the @ menu open over CJK and emoji titles`, async () => {
      await menuFits(columns, "古い調査🎉".repeat(16));
    });
    test(`the same at ${columns} columns when a title holds an emoji written with its presentation selector (🗺️, U+1F5FA U+FE0F)`, async () => {
      await menuFits(columns, "古い調査🗺️".repeat(16));
    });
  }
});
