// Independent tests of a new topic started from a card or an open topic (SPAWN), from
// docs/design/PLAN-topics.md ("A new topic from a card (package 4, SPAWN)") and docs/reference.md
// ("Topics", "Screen", "Keys", "Commands in the tab"), not from the code:
// - `/new` in an agent's card (Enter, Alt+Enter, Ctrl+S) sends nothing, leaves the card's file as it
//   was and opens one proposal of yours; other `/words` and `//new` reach the agent as typed;
// - the confirm step: one start, in the source's workspace and folder, the preset first shown and
//   ← →, Esc back to the source with the proposal kept, back on the source after the start;
// - the brief: where it came from, your words exactly, the card in full, no control sequences and
//   no person's words; from an open topic, the last message in full or else the topic's title;
// - the topic made in the new pane (`makeLaunchTopic`), the source's topic made or kept, the link
//   stored once and shown on both sides, a link to nothing, malformed links, a busy or read-only store;
// - a started topic learning its session; a source with no folder; what did not change; widths.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi, a real CardStore
// and TopicStore in temporary folders, a fixed clock. `makeLaunchTopic` is called directly.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, cleanAll, click, CTRL_J, CTRL_S, DOWN, ENTER, ESC, harness, LEFT, paste, PERSON_WORDS, settle, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore } from "./cards";
import type { CorgiRunner, RunResult } from "./corgi";
import { readLaunch, type Launch } from "./send";
import { makeLaunchTopic } from "./spawn";
import { TopicStore } from "./topics";

const made: string[] = [];
afterEach(() => {
  cleanAll();
  while (made.length) {
    const d = made.pop()!;
    try { chmodSync(join(d, "topics"), 0o700); } catch {}
    cleanup(d);
  }
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

// A fixed clock near the real one: the card store's and the topic lock's own clocks use the real time.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (minAgo: number) => new Date(T0 - minAgo * 60_000);
const iso = (minAgo: number) => at(minAgo).toISOString();

/** Pane 8 is in the second workspace, so a start in the tab's own workspace (the first) shows. */
const THREADS: LiveThread[] = [
  { pane: 7, title: "Lake drawdown", section: "ready" },
  { pane: 8, title: "Weekly check-in", workspace: 2, section: "ready" },
];

/** Control characters other than a new line and a tab. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

const tabNews = (h: Harness) => h.corgi.writes().filter(w => w.args[0] === "tab");
const ownerCards = (h: Harness) => [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
const cardBytes = (h: Harness, id: string) => readFileSync(join(h.state, "open", id + ".json"));
const topicFiles = (state: string) => (existsSync(join(state, "topics")) ? readdirSync(join(state, "topics")).filter(f => f.endsWith(".json")).sort() : []);
const topicBytes = (state: string, id: string) => readFileSync(join(state, "topics", id + ".json"));
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const topicOpen = (h: Harness) => h.app.view().open?.topic ?? null;
const selectedLine = (h: Harness) => topicOpen(h)?.reading.selected ?? null;
const report = (h: Harness, pane: number, question: string, minAgo = 20) => h.file(pane, { created: iso(minAgo), kind: "report", question, options: [], pick: null });

async function openCard(h: Harness, id: string) {
  await h.ready();
  h.app.screen.openCard(id);
  h.app.draw();
}

async function openTopic(h: Harness, key: string) {
  await h.ready();
  h.app.screen.select(key);
  await h.keys(ENTER);
  expect(topicOpen(h)?.key).toBe(key);
}

/** Enter on the open proposal, and what it launched. */
async function start(h: Harness): Promise<{ launch: Launch; args: string[] }> {
  await h.keys(ENTER);
  await until("the start", () => tabNews(h).length === 1 && h.outboxFiles().length === 1);
  return { launch: readLaunch(readFileSync(h.outboxFiles()[0], "utf8")), args: tabNews(h)[0].args };
}

const claudeAssistant = (text: string) => JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text }] } });
/** Points pane `pane`'s agent in Corgi's list at a transcript holding `text` as its last message. */
function giveMessage(h: Harness, pane: number, text: string) {
  const path = join(h.state, `transcript-${pane}.jsonl`);
  writeFileSync(path, claudeAssistant(text) + "\n");
  const list = JSON.parse(h.corgi.list);
  list.result.panes.find((x: { id: number }) => x.id === pane).agent.transcript = path;
  h.corgi.list = JSON.stringify(list);
}

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

/** In an open topic with an empty input: ↑ until a line whose key starts with `prefix` is selected. */
async function selectLine(h: Harness, prefix: string) {
  for (let i = 0; i < 12 && !(selectedLine(h) ?? "").startsWith(prefix); i++) await h.keys(UP);
  expect(selectedLine(h) ?? "").toStartWith(prefix);
}

describe("/new in an agent's card", () => {
  test("Enter sends nothing, leaves the card's file byte for byte and opens one proposal of yours; Enter on it starts one thread in the source's workspace and folder, a second Enter starts none, and you are back on the card, which still closes as seen", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const c = report(h, 8, "The survey notes are done.");
    await openCard(h, c.id);
    const before = cardBytes(h, c.id);
    const openBefore = h.store.open().length;

    await h.keys("/new" + ENTER);
    const opened = h.app.view().open?.card;
    expect(opened?.id).toBeDefined();
    expect(opened!.id).not.toBe(c.id);
    const proposal = h.store.find(opened!.id)!.card;
    expect(proposal.origin).toBe("owner");
    const proposals = proposal.messages.flatMap(m => m.proposals ?? []);
    expect(proposals).toHaveLength(1);
    expect(h.store.open()).toHaveLength(openBefore + 1);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(cardBytes(h, c.id).equals(before)).toBe(true);

    // Two Enters before the first start has settled.
    h.app.onInput(ENTER);
    h.app.onInput(ENTER);
    await until("the start", () => tabNews(h).length >= 1);
    await settle(8);
    expect(tabNews(h)).toHaveLength(1);
    const args = tabNews(h)[0].args;
    expect(args.slice(0, 2)).toEqual(["tab", "new"]);
    expect(argAfter(args, "--workspace")).toBe("2");
    expect(argAfter(args, "--cwd")).toBe("/w/second");
    const command = argAfter(args, "--command");
    expect(command).toContain("/opt/whistle");
    expect(command).toContain("launch-new");
    expect(h.outboxFiles()).toHaveLength(1);
    expect(command).toContain(h.outboxFiles()[0]);
    const launch = readLaunch(readFileSync(h.outboxFiles()[0], "utf8"));
    // No words given: the brief has no section for them.
    expect(launch.prompt.split("\n").filter(l => /words/i.test(l))).toEqual([]);
    expect(h.corgi.messages()).toEqual([]);

    expect(h.openId()).toBe(c.id);
    expect(cardBytes(h, c.id).equals(before)).toBe(true);
    // Enter on the report with nothing typed marks it seen, sends nothing and starts nothing more.
    await h.keys(ENTER);
    await settle();
    expect(h.where(c.id)).toBe("resolved");
    expect(h.corgi.messages()).toEqual([]);
    expect(tabNews(h)).toHaveLength(1);
  });

  for (const [name, key] of [["Alt+Enter", ALT_ENTER], ["Ctrl+S", CTRL_S]] as const) {
    test(`${name} on /new with a preset and words sends nothing and opens the proposal on that preset; ← changes it, and the launch uses the one chosen`, async () => {
      const h = harness({ now: () => T0, threads: THREADS });
      h.corgi.hold = false;
      const c = h.file(7, { created: iso(20), question: "Which gauge?" });
      await openCard(h, c.id);
      const before = cardBytes(h, c.id);
      await h.keys("/new Beta high plan the gauge work" + key);
      await settle();
      expect(h.openId()).not.toBe(c.id);
      expect(h.corgi.writes()).toEqual([]);
      expect(cardBytes(h, c.id).equals(before)).toBe(true);
      // The preset named after /new is the one shown first, on the proposal's line.
      expect(h.sink.lines.some(l => /new topic/i.test(l ?? "") && (l ?? "").includes("Beta high"))).toBe(true);
      await h.keys(LEFT);
      const { launch } = await start(h);
      expect(launch.args).toContain("model-alpha");
      expect(launch.args).not.toContain("model-beta");
      expect(launch.topic?.title).toBe("plan the gauge work");
      expect(h.corgi.messages()).toEqual([]);
      expect(h.store.get(c.id)?.messages ?? []).toEqual([]);
    });
  }

  test("Esc on the proposal starts nothing and goes back to the card; the proposal waits in the list under You asked and starts later from there", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const c = report(h, 8, "The survey notes are done.");
    await openCard(h, c.id);
    await h.keys("/new" + ENTER);
    const pid = h.openId()!;
    expect(pid).not.toBe(c.id);
    await h.keys(ESC);
    expect(h.openId()).toBe(c.id);
    expect(h.where(pid)).toBe("open");
    expect(h.corgi.writes()).toEqual([]);

    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    const youAsked = h.sink.row("You asked");
    expect(youAsked).toBeGreaterThan(-1);
    expect(h.sink.lines.some((l, i) => i > youAsked && (l ?? "").includes("survey notes"))).toBe(true);
    await walkTo(h, "card:" + pid);
    await h.keys(ENTER);
    expect(h.openId()).toBe(pid);
    const { args } = await start(h);
    expect(argAfter(args, "--cwd")).toBe("/w/second");
    expect(h.corgi.messages()).toEqual([]);
  });

  test("other /words, //new and plain words each reach the agent once, as typed with their one leading slash, and nothing is started", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const inputs = [
      ["/compact", "/compact"],
      ["/newer idea", "/newer idea"],
      ["/news", "/news"],
      ["//new words", "/new words"],
      ["plain words here", "plain words here"],
    ] as const;
    const cards = inputs.map((_, i) => report(h, i % 2 ? 8 : 7, `Report number ${i}`, 30 - i));
    await h.ready();
    for (const [i, [typed, want]] of inputs.entries()) {
      h.app.screen.openCard(cards[i].id);
      await h.keys(typed + ENTER);
      await until(`send ${i}`, () => h.corgi.messages().length === i + 1);
      const sent = h.corgi.messages()[i].stdin ?? "";
      const escaped = want.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      expect([typed, new RegExp(`(^|[^/])${escaped}(\\n|$)`).test(sent)]).toEqual([typed, true]);
      expect(h.where(cards[i].id)).toBe("resolved");
    }
    await settle();
    expect(h.corgi.messages()).toHaveLength(inputs.length);
    expect(tabNews(h)).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(ownerCards(h).filter(c => c.messages.some(m => m.proposals?.length))).toEqual([]);
  });
});

describe("the brief", () => {
  test("from a card: says it is a new topic the user started, names the topic, the session, the folder and the card, holds your words exactly, and the card in full, cleaned of control sequences and with no person's words", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const topics = new TopicStore(h.state);
    const topic = topics.ensureFor(h.asker(8), "Weekly check-in", at(120));
    topics.rename(topic.id, "Lake survey");
    const question = [
      "Which gauge should the survey trust?",
      "The north one drifts \x1b[31mbadly\x1b[0m in winter.",
      "I wrote the comparison in docs/design/gauges.md for a new thread.",
    ];
    const c = h.file(8, {
      created: iso(30), topic: topic.id, kind: "direction", question: question.join("\n"), blocks: "the winter plan",
      options: [{ label: "A", line: "the north gauge" }, { label: "B", line: "the south gauge" }, { label: "C", line: "both, averaged" }],
      pick: { label: "B", why: "it held steady all year" },
      pictures: ["/w/second/shots/north.png", "/w/second/shots/south.png"],
    } as any);
    h.store.say(c.id, "what about the east gauge?", { reached: true, wantsReply: true }, at(15));
    h.store.reply(c.id, { text: "The east gauge\x1b]0;title\x07 was retired in May." }, h.asker(8), at(14));
    h.store.say(c.id, "fine, keep that in mind", { reached: true, wantsReply: true }, at(13));
    h.store.reply(c.id, { text: "Noted, with one more picture.", pictures: ["/w/second/shots/east.png"] }, h.asker(8), at(12));

    await openCard(h, c.id);
    await h.keys("/new plan the winter survey" + CTRL_J + "  keep the  spacing" + ENTER);
    expect(h.corgi.writes()).toEqual([]);
    const { launch } = await start(h);
    const p = launch.prompt;

    expect(p).toMatch(/new topic/i);
    expect(p).toMatch(/\bthe user\b/i);
    for (const where of ["Lake survey", "claude", "s-8", "/w/second", c.id]) expect([where, p.includes(where)]).toEqual([where, true]);
    expect(p).toContain("plan the winter survey\n  keep the  spacing");

    // The card in full.
    expect(p).toContain(question[0]);
    expect(p).toContain("The north one drifts ");
    expect(p).toContain("badly");
    expect(p).toContain(" in winter.");
    expect(p).toContain(question[2]);
    expect(p).toContain("the winter plan");
    const lineOf = (s: string) => p.split("\n").find(l => l.includes(s)) ?? "";
    expect(lineOf("the north gauge")).not.toBe("");
    expect(lineOf("both, averaged")).not.toBe("");
    expect(lineOf("the south gauge")).toMatch(/pick/i);
    expect(lineOf("the north gauge")).not.toMatch(/pick/i);
    expect(lineOf("both, averaged")).not.toMatch(/pick/i);
    expect(p).toContain("it held steady all year");
    for (const picture of ["/w/second/shots/north.png", "/w/second/shots/south.png", "/w/second/shots/east.png"]) expect(p).toContain(picture);

    // The back-and-forth, in order, with who said what just before each message.
    const said = ["what about the east gauge?", "was retired in May.", "fine, keep that in mind", "Noted, with one more picture."];
    const where = said.map(s => p.indexOf(s));
    expect(where.every((x, i) => x >= 0 && (i === 0 || x > where[i - 1]))).toBe(true);
    const context = (s: string) => {
      const lines = p.split("\n");
      const i = lines.findIndex(l => l.includes(s));
      let j = i - 1;
      while (j >= 0 && !lines[j].trim()) j--;
      return lines[i] + "\n" + (lines[j] ?? "");
    };
    for (const mine of [said[0], said[2]]) expect(context(mine)).toMatch(/\buser\b/i);
    for (const its of [said[1], said[3]]) {
      expect(context(its)).not.toMatch(/\buser\b/i);
      expect(context(its)).toMatch(/session|agent/i);
    }

    expect(p).not.toMatch(CONTROL);
    expect(p).not.toMatch(PERSON_WORDS);
  });

  // The program's rule for every send (see `sendable` in src/tui/text.ts): an agent's or a model's text is cleaned of
  // control characters, and words you typed or pasted go byte for byte. The brief follows it; the screen never draws them raw.
  test("your own words reach the brief exactly as you typed or pasted them, as in every send, and the proposal draws no control sequence of theirs", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const c = h.file(8, { created: iso(30), kind: "report", question: "The survey notes are done.", options: [], pick: null });
    // Words you pasted on the card earlier, as the card stores them.
    h.store.say(c.id, "keep the \x1b]0;a title\x07north gauge", { reached: true, wantsReply: true }, at(15));
    await openCard(h, c.id);
    const raw: string[] = [];
    const write = h.app.d.stdout.write.bind(h.app.d.stdout);
    h.app.d.stdout.write = ((s: string) => (raw.push(s), write(s))) as typeof h.app.d.stdout.write;
    await h.keys("/new " + paste("chart the \x1b[31mwinter\x1b[0m levels") + ENTER);
    // The proposal shows the brief; the sequences in it never reach the terminal.
    expect(h.openId()).not.toBe(c.id);
    for (const bad of ["\x1b[31m", "\x1b]0;", "\x07"]) expect([JSON.stringify(bad), raw.join("").includes(bad)]).toEqual([JSON.stringify(bad), false]);
    const { launch } = await start(h);
    const p = launch.prompt;
    expect(p).toContain("chart the \x1b[31mwinter\x1b[0m levels");
    expect(p).toContain("keep the \x1b]0;a title\x07north gauge");
  });
});

describe("/new in an open topic", () => {
  test("starts from the lead session's last message, in full; Esc and the start both come back to the topic, and nothing is sent", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const topics = new TopicStore(h.state);
    const topic = topics.ensureFor(h.asker(8), "Weekly check-in", at(120));
    topics.rename(topic.id, "Gauge network");
    const message = ["First line of the plan.", "", "- a list item", "- another item", "", "Last line: see docs/plan.md"];
    giveMessage(h, 8, message.join("\n"));
    await openTopic(h, "topic:" + topic.id);
    await until("the last message", () => h.sink.text().includes("Last line"));

    await h.keys("/new" + ENTER);
    const first = h.openId();
    expect(first).not.toBeNull();
    await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe("topic:" + topic.id);
    expect(h.where(first!)).toBe("open");
    expect(h.corgi.writes()).toEqual([]);

    await until("the last message again", () => h.sink.text().includes("Last line"));
    await h.keys("/new chart the gauges" + ENTER);
    expect(h.openId()).not.toBeNull();
    const { launch, args } = await start(h);
    expect(argAfter(args, "--workspace")).toBe("2");
    expect(argAfter(args, "--cwd")).toBe("/w/second");
    for (const line of message.filter(Boolean)) expect(launch.prompt).toContain(line);
    expect(launch.prompt).toContain("Gauge network");
    expect(launch.prompt).toContain("s-8");
    expect(launch.prompt).toContain("chart the gauges");
    expect(launch.topic?.title).toBe("chart the gauges");
    expect(launch.topic?.from.topic).toBe(topic.id);
    expect(topicOpen(h)?.key).toBe("topic:" + topic.id);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("when the last message cannot be read, the brief has the topic's title and the thread still starts", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const topics = new TopicStore(h.state);
    const topic = topics.ensureFor(h.asker(8), "Weekly check-in", at(120));
    topics.rename(topic.id, "Weir repair");
    const list = JSON.parse(h.corgi.list);
    list.result.panes.find((x: { id: number }) => x.id === 8).agent.transcript = join(h.state, "no-such-transcript.jsonl");
    h.corgi.list = JSON.stringify(list);
    await openTopic(h, "topic:" + topic.id);
    await settle(8);
    await h.keys("/new" + ENTER);
    const { launch } = await start(h);
    expect(launch.prompt).toContain("Weir repair");
    expect(launch.topic?.from.topic).toBe(topic.id);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("a topic with no live session has no input: /new there starts nothing and files nothing", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const topic = new TopicStore(h.state).ensureFor(h.asker(99), "Old survey", at(300));
    report(h, 99, "An old report", 200);
    await openTopic(h, "topic:" + topic.id);
    const openBefore = h.store.open().map(c => c.id).sort();
    await h.keys("/new" + ENTER);
    await settle();
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(h.store.open().map(c => c.id).sort()).toEqual(openBefore);
    expect(ownerCards(h)).toEqual([]);
  });
});

describe("the topics on both sides", () => {
  test("a source with no topic file gets one, the card's file stays as it was; the new pane makes one new topic linked to it, the source's file is not changed, and each history shows and opens the other", async () => {
    const h = harness({ now: () => T0, threads: THREADS, rows: 60 });
    const earlier = h.file(8, { created: iso(70), question: "Earlier question?" });
    h.store.say(earlier.id, "the first way", { reached: true, resolve: true }, at(60));
    const later = h.file(8, { created: iso(15), question: "Later question?" });
    h.store.say(later.id, "the second way", { reached: true, resolve: true }, at(10));
    const c = report(h, 8, "Parser notes are in docs/parser.md\nmore below", 5);
    await openCard(h, c.id);
    expect(topicFiles(h.state)).toEqual([]);
    const before = cardBytes(h, c.id);
    await h.keys("/new" + ENTER);
    const { launch } = await start(h);
    expect(cardBytes(h, c.id).equals(before)).toBe(true);

    // The source's topic was made for the link to name, and holds its session.
    const files = topicFiles(h.state);
    expect(files).toHaveLength(1);
    const source = new TopicStore(h.state).all()[0];
    expect(source.sessions.some(s => s.pane === 8)).toBe(true);
    expect(launch.topic?.title).toBe("Parser notes are in docs/parser.md");
    expect(launch.topic?.from).toEqual({ topic: source.id, card: c.id });

    // The new pane makes its topic, started 30 minutes before now.
    const sourceBytes = topicBytes(h.state, source.id);
    const made = makeLaunchTopic(h.state, launch, 30, at(30));
    const after = topicFiles(h.state);
    expect(after).toHaveLength(2);
    const newId = after.find(f => f !== source.id + ".json")!.slice(0, -5);
    if (made) expect(made.id).toBe(newId);
    const raw = JSON.parse(readFileSync(join(h.state, "topics", newId + ".json"), "utf8"));
    expect(raw.title).toBe("Parser notes are in docs/parser.md");
    expect(raw.title_by).toBe("auto");
    expect(raw.sessions).toHaveLength(1);
    expect(raw.sessions[0].pane).toBe(30);
    expect(raw.sessions[0].session ?? null).toBeNull();
    expect(raw.from).toEqual({ topic: source.id, card: c.id });
    expect(topicBytes(h.state, source.id).equals(sourceBytes)).toBe(true);
    expect(JSON.parse(sourceBytes.toString()).from).toBeUndefined();

    // The source topic's history: the start between the card resolved before it and the one after.
    await h.keys(ESC);
    await openTopic(h, "topic:" + source.id);
    await until("the source's history", () => h.sink.text().includes("started a topic: Parser notes"));
    const rowOf = (s: string) => h.sink.lines.findIndex((l, i) => i > 0 && (l ?? "").includes(s));
    const box0 = h.sink.lines.findIndex(l => (l ?? "").includes("┌"));
    const inBox = (s: string) => h.sink.lines.findIndex((l, i) => i > box0 && (l ?? "").includes(s));
    expect(inBox("Earlier question?")).toBeLessThan(inBox("started a topic: Parser notes"));
    expect(inBox("started a topic: Parser notes")).toBeLessThan(inBox("Later question?"));
    await selectLine(h, "link:");
    await h.keys(ENTER);
    expect(topicOpen(h)?.key).toBe("topic:" + newId);

    // The new topic's history opens with where it came from; a click on it opens the source.
    await until("the new topic's history", () => h.sink.text().includes("started from"));
    const startedFrom = rowOf("started from");
    expect(h.sink.lines[startedFrom]).toContain("Weekly check-in");
    const history = topicOpen(h)!.history;
    expect("event" in history[0] ? history[0].event : "").toMatch(/^started from .*Weekly check-in/);
    await h.keys(click(6, startedFrom + 1));
    expect(topicOpen(h)?.key).toBe("topic:" + source.id);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("a closed source topic: no second file is made for it, it stays closed, and the start changes nothing in its file", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const topics = new TopicStore(h.state);
    const topic = topics.ensureFor(h.asker(8), "Weekly check-in", at(120));
    topics.close(topic.id, [], at(90));
    const c = h.file(8, { created: iso(20), topic: topic.id, kind: "report", question: "Notes on the weir", options: [], pick: null } as any);
    const bytes = topicBytes(h.state, topic.id);
    await openCard(h, c.id);
    await h.keys("/new" + ENTER);
    const { launch } = await start(h);
    expect(topicFiles(h.state)).toEqual([topic.id + ".json"]);
    expect(topicBytes(h.state, topic.id).equals(bytes)).toBe(true);
    expect(launch.topic?.from).toEqual({ topic: topic.id, card: c.id });
    makeLaunchTopic(h.state, launch, 30, at(1));
    expect(topicFiles(h.state)).toHaveLength(2);
    expect(topicBytes(h.state, topic.id).equals(bytes)).toBe(true);
    expect(new TopicStore(h.state).get(topic.id)?.closed_at).toBe(iso(90));
  });

  test("a link to a topic file that does not exist is a plain line, and Enter on it sends nothing, files nothing and does not fail", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const orphan = new TopicStore(h.state).spawn(h.asker(7), "Orphan topic", { topic: "20200101-abcde" }, undefined, at(30));
    await openTopic(h, "topic:" + orphan.id);
    await until("the history", () => h.sink.text().includes("started from"));
    const files = topicFiles(h.state);
    const open = h.store.open().map(c => c.id);
    for (let i = 0; i < 4; i++) {
      await h.keys(UP);
      await h.keys(ENTER);
      if (topicOpen(h)?.key !== "topic:" + orphan.id) await openTopic(h, "topic:" + orphan.id);
    }
    expect(h.corgi.writes()).toEqual([]);
    expect(topicFiles(h.state)).toEqual(files);
    expect(h.store.open().map(c => c.id)).toEqual(open);
    expect(h.app.view().open?.topic?.key).toBe("topic:" + orphan.id);
  });

  test("topic files without a link read as before; one whose link is malformed is still a topic, listed, with no link", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: "Lake drawdown" }] });
    mkdirSync(join(h.state, "topics"), { recursive: true });
    const base = (id: string, title: string, pane: number) => ({
      id, created: iso(100), title, title_by: "owner",
      sessions: [{ pane, headless: null, provider: "claude", session: `gone-${pane}`, workspace: { id: 1, name: "main" }, cwd: "/w/main", title: null, joined: iso(100) }],
    });
    const plain = base("20261201-plain", "Plain topic", 50);
    const odd: [string, unknown][] = [
      ["20261201-numbr", 5],
      ["20261201-pathx", "../../etc/passwd"],
      ["20261201-dotdt", { topic: "../20261201-plain" }],
      ["20261201-badid", { topic: "20261201-plain", card: "not an id!" }],
    ];
    writeFileSync(join(h.state, "topics", plain.id + ".json"), JSON.stringify(plain));
    odd.forEach(([id, from], i) => writeFileSync(join(h.state, "topics", id + ".json"), JSON.stringify({ ...base(id, `Odd topic ${i}`, 60 + i), from })));
    // Each has an open card, so each shows in the list.
    h.file(50, { created: iso(40), topic: plain.id, question: "Plain card?" } as any);
    odd.forEach(([id], i) => h.file(60 + i, { created: iso(30 - i), topic: id, question: `Odd card ${i}?` } as any));

    const store = new TopicStore(h.state);
    expect(store.get(plain.id)).toEqual(plain as any);
    for (const [id] of odd) {
      const t = store.get(id);
      expect([id, t !== null]).toEqual([id, true]);
      expect(t?.from).toBeUndefined();
    }
    await h.ready();
    await h.keys(ESC);
    for (const title of ["Plain topic", "Odd topic 0", "Odd topic 1", "Odd topic 2", "Odd topic 3"]) expect([title, h.sink.text().includes(title)]).toEqual([title, true]);
    for (const [id] of odd) {
      await h.keys(ESC);
      await openTopic(h, "topic:" + id);
      await settle(8);
      expect(h.sink.text()).not.toContain("started from");
      await h.keys(ESC);
    }
  });
});

describe("the topic made in the new pane", () => {
  const launchWith = (topic: unknown): string => JSON.stringify({ agent: "claude", args: ["--model", "m", "--effort", "high"], prompt: "the brief", topic });
  const good = { title: "Gauge\nplan \x1b[2Jnow", from: { topic: "20261209-abcde", card: "20261209-fghij" }, workspace: { id: 1, name: "main" }, cwd: "/w/main" };

  test("makes exactly one topic: one clean line of title, automatic, this pane as its one session with no session id, and the link; a launch with no topic makes nothing", () => {
    const state = dir();
    const launch = readLaunch(launchWith(good));
    expect(launch.topic).toBeDefined();
    makeLaunchTopic(state, launch, 12, at(1));
    const files = topicFiles(state);
    expect(files).toHaveLength(1);
    const raw = JSON.parse(readFileSync(join(state, "topics", files[0]), "utf8"));
    expect(raw.title).not.toMatch(/\n/);
    expect(raw.title).not.toMatch(CONTROL);
    expect(raw.title).toContain("Gauge");
    expect(raw.title_by).toBe("auto");
    expect(raw.sessions).toHaveLength(1);
    expect(raw.sessions[0].pane).toBe(12);
    expect(raw.sessions[0].session ?? null).toBeNull();
    expect(raw.sessions[0].left).toBeUndefined();
    expect(raw.from).toEqual(good.from);

    const none = dir();
    const bare = readLaunch(launchWith(undefined));
    expect(makeLaunchTopic(none, bare, 13, at(1))).toBeNull();
    expect(topicFiles(none)).toEqual([]);
  });

  test("a launch whose topic part is malformed still reads as a launch, with no topic, and makes no file", () => {
    const state = dir();
    for (const topic of [5, "a topic", { title: 7, from: good.from, cwd: "/w" }, { from: good.from, cwd: "/w" }, { title: "T", from: good.from, cwd: 3 }]) {
      const launch = readLaunch(launchWith(topic));
      expect([JSON.stringify(topic), launch.agent, launch.prompt, launch.topic]).toEqual([JSON.stringify(topic), "claude", "the brief", undefined]);
      let threw = false;
      try { makeLaunchTopic(state, launch, 14, at(1)); } catch { threw = true; }
      expect(threw).toBe(false);
    }
    expect(topicFiles(state)).toEqual([]);
  });

  test("with the store's lock held, it fails or returns well under two seconds and leaves nothing written", () => {
    const state = dir();
    mkdirSync(join(state, "topics"), { recursive: true });
    writeFileSync(join(state, "topics", ".lock"), "");
    const launch = readLaunch(launchWith(good));
    const t0 = performance.now();
    try { makeLaunchTopic(state, launch, 15, at(1)); } catch {}
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(readdirSync(join(state, "topics")).sort()).toEqual([".lock"]);
  });

  test("with the topics folder not writable, it fails or returns quickly and leaves nothing written", () => {
    const state = dir();
    mkdirSync(join(state, "topics"), { recursive: true });
    chmodSync(join(state, "topics"), 0o500);
    const launch = readLaunch(launchWith(good));
    const t0 = performance.now();
    try { makeLaunchTopic(state, launch, 16, at(1)); } catch {}
    expect(performance.now() - t0).toBeLessThan(2000);
    chmodSync(join(state, "topics"), 0o700);
    expect(readdirSync(join(state, "topics"))).toEqual([]);
  });
});

describe("a started topic learns its session", () => {
  test("at the tab's next reload a fresh one gets the session id seen in its pane and stays closed if closed; one started an hour ago, and one whose pane's session is already on a topic, are left alone", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: "Lake drawdown" }, { pane: 8, title: "Weekly check-in" }, { pane: 9, title: "Search index" }];
    const h = harness({ now: () => T0, threads });
    const launch = readLaunch(JSON.stringify({ agent: "claude", args: [], prompt: "x", topic: { title: "Started here", from: {}, workspace: { id: 1, name: "main" }, cwd: "/w/main" } }));
    const store = new TopicStore(h.state);
    makeLaunchTopic(h.state, launch, 7, at(2));
    const fresh = store.all().find(t => t.sessions[0].pane === 7)!;
    store.close(fresh.id, [], at(1));
    makeLaunchTopic(h.state, launch, 8, at(60));
    const old = store.all().find(t => t.sessions[0].pane === 8)!;
    const known = store.ensureFor(h.asker(9), "Search index", at(120));
    makeLaunchTopic(h.state, launch, 9, at(1));
    const other = store.all().find(t => t.id !== known.id && t.sessions[0].pane === 9)!;
    const openCards = () => (existsSync(join(h.state, "open")) ? readdirSync(join(h.state, "open")).length : 0);
    const cardsBefore = openCards();

    await h.ready();
    h.app.loadCards();
    await h.ready();

    const freshNow = store.get(fresh.id)!;
    expect(freshNow.sessions).toHaveLength(1);
    expect(freshNow.sessions[0].session).toBe("s-7");
    expect(freshNow.closed_at).toBe(iso(1));
    expect(freshNow.reopened_at ?? []).toEqual([]);
    expect(store.get(old.id)!.sessions[0].session ?? null).toBeNull();
    expect(store.get(other.id)!.sessions[0].session ?? null).toBeNull();
    expect(store.get(known.id)!.sessions.filter(s => s.session === "s-9")).toHaveLength(1);
    expect(store.all().filter(t => t.closed_at)).toHaveLength(1);
    expect(openCards()).toBe(cardsBefore);
    expect(h.corgi.writes()).toEqual([]);
  });
});

describe("a source with no usable folder", () => {
  test("starts nothing and says so; nothing is filed and nothing is sent", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const c = h.file(99, {
      created: iso(20), kind: "report", question: "Old notes", options: [], pick: null,
      from: { pane: 99, headless: null, provider: "claude", session: "gone", workspace: null, cwd: "", title: "Old" },
    } as any);
    await openCard(h, c.id);
    const before = cardBytes(h, c.id);
    const screenBefore = h.sink.text();
    await h.keys("/new" + ENTER);
    await settle();
    expect(h.openId()).toBe(c.id);
    expect(h.sink.text()).not.toBe(screenBefore);
    expect(h.sink.text()).toMatch(/nothing (was |is )?started|no (usable )?folder|no workspace or folder|cannot start/i);
    expect(ownerCards(h)).toEqual([]);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(cardBytes(h, c.id).equals(before)).toBe(true);
  });
});

describe("what did not change", () => {
  test("/new WORDS on the bottom line proposes a thread from your words alone, with no topic in its launch file", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    await h.ready();
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    // The focused thread gives the workspace (the tab's own pane is not in Corgi's list here).
    h.app.screen.select("thread:pane:8");
    h.app.draw();
    await h.keys("/new Beta high write the parser" + ENTER);
    expect(h.corgi.writes()).toEqual([]);
    const { launch } = await start(h);
    expect(launch.prompt).toBe("write the parser");
    expect(launch.args).toContain("model-beta");
    expect(launch.topic).toBeUndefined();
    expect(JSON.parse(readFileSync(h.outboxFiles()[0], "utf8")).topic).toBeUndefined();
    expect(h.modelCalls).toHaveLength(0);
  });

  test("a digit and Enter in an agent's card still sends once and resolves it", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const c = h.file(7, { created: iso(20), question: "Which way?" });
    await openCard(h, c.id);
    await h.keys("1" + ENTER);
    await until("the answer", () => h.where(c.id) === "resolved");
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].stdin).toContain("the first way");
    expect(tabNews(h)).toEqual([]);
  });

  test("whistle ask and whistle report file as before: a card with no fields the card had not before", async () => {
    // The fields of a card, and of its asker, as cards.ts had them before this change (d7fc246).
    const OLD_CARD = ["id", "topic", "created", "origin", "party", "from", "kind", "priority", "priority_by", "question", "options", "pick", "blocks", "pictures", "ships_unless", "objected_at", "messages", "turn", "resolved_at", "reopened_at", "withdrawn_at", "answer", "answered_at", "reached", "sent_to"];
    const OLD_ASKER = ["pane", "headless", "provider", "session", "workspace", "cwd", "title"];
    const state = dir();
    const corgi: CorgiRunner = {
      run: async (): Promise<RunResult> => ({
        code: 0, stderr: "",
        stdout: JSON.stringify({ ok: true, result: { panes: [{ id: 7, tab: 7, workspace: 1, cwd: "/w", agent: { provider: "claude", session: "s-7" } }], workspaces: [{ id: 1, name: "main", cwd: "/w" }], headless_sessions: [] }, viewers: [] }),
      }),
    };
    const store = new CardStore(state);
    const run = async (cmd: string, argv: string[]) => {
      let out = "", err = "";
      const io: CliIO = { env: { CORGI_PANE: "7" }, cwd: "/w", corgi, store, out: s => (out += s), err: s => (err += s), now: () => at(5) };
      const code = await runCardCommand(cmd, argv, io);
      return { code, id: out.trim(), err };
    };
    const asked = await run("ask", ["--kind", "direction", "--question", "Round per line?", "--option", "A: per line", "--option", "B: once", "--pick", "B", "--why", "fewer cents lost"]);
    const reported = await run("report", ["The parser is done."]);
    for (const r of [asked, reported]) {
      expect([r.code, r.err]).toEqual([0, ""]);
      const raw = JSON.parse(readFileSync(join(state, "open", r.id + ".json"), "utf8"));
      expect(Object.keys(raw).filter(k => !OLD_CARD.includes(k))).toEqual([]);
      expect(Object.keys(raw.from).filter(k => !OLD_ASKER.includes(k))).toEqual([]);
    }
  });
});

describe("widths", () => {
  for (const columns of [40, 120]) {
    test(`at ${columns} columns no drawn line of the proposal is wider than the screen; a brief longer than the screen is cut there and sent whole`, async () => {
      const h = harness({ now: () => T0, columns, rows: 30, threads: [{ pane: 7, title: "湖の水位を下げる計画🌊".repeat(3), section: "ready" }] });
      const lines = Array.from({ length: 80 }, (_, i) => `line-${String(i + 1).padStart(3, "0")} 水位計はどれを信頼すべき？🙂 ${"north gauge ".repeat(i % 3)}`);
      const c = h.file(7, { created: iso(20), kind: "report", question: "水位計の報告🙂🌊".repeat(6) + "\n" + lines.join("\n"), options: [], pick: null });
      h.store.reply(c.id, { text: "ダムは大丈夫です✅".repeat(10) }, h.asker(7), at(10));
      await openCard(h, c.id);
      const tooWide = () => h.sink.lines.filter(l => Bun.stringWidth(l ?? "") > columns);
      expect(tooWide()).toEqual([]);
      await h.keys("/new " + "新しい話題を始める🎉".repeat(4) + ENTER);
      expect(h.openId()).not.toBe(c.id);
      expect(tooWide()).toEqual([]);
      const shown = new Set(h.sink.text().match(/line-\d{3}/g) ?? []);
      expect(shown.size).toBeLessThan(80);
      const { launch } = await start(h);
      const sent: string[] = [...(launch.prompt.match(/line-\d{3}/g) ?? [])];
      expect(sent).toEqual(lines.map(l => l.slice(0, 8)));
      expect(tooWide()).toEqual([]);
    });
  }
});
