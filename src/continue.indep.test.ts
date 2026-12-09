// Independent tests of CONTINUE, from docs/design/PLAN-topics.md ("A topic with no agent on it (package 7)", "The
// topic file") and docs/reference.md ("A topic no agent is on" with its bullets, "Keys", "Presets and starting a
// thread", "State folder"), not from the code:
// - a topic whose sessions are all gone keeps its input: typing on its line, `@name`, words kept from when its session
//   was alive, Esc and /restart;
// - Enter (Alt+Enter, Ctrl+S) there files one proposal of yours, with no model call, sends and starts nothing, and
//   leaves the topic's file as it was; Esc goes back with the words; one Enter on it starts one thread, in the last
//   session's workspace and folder, on its preset or the default, ← → change it; no folder: nothing starts;
// - an answer on a card whose session is gone: a proposal on that card, no model call; Ctrl+O asks the dispatcher;
//   the start closes the card with the answer kept; with another live session on the topic, no thread is offered;
// - the brief: what it holds, agents' text cleaned, your words byte for byte, no person's words;
// - the new pane joins the topic (`makeLaunchTopic` on a temp state folder): one file, sessions before it left, a
//   closed topic reopened, another topic with the same pane number untouched, a malformed join, a held lock;
// - the hand-over of a topic's open cards to its new live session, and what is never handed;
// - one topic gets one thread until the new session is seen, or two minutes pass;
// - what did not change, and widths.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi, a fake model that records calls, a
// real CardStore and TopicStore in temporary folders, a clock the test sets. Topic files are written by hand, in the
// shape the plan gives, so the fixtures do not depend on the store's own writers.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, cleanAll, CTRL_J, CTRL_S, DOWN, ENTER, ESC, harness, LEFT, ok, paste, PERSON_WORDS, PRESETS, RIGHT, settle, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import type { Asker, Card } from "./cards";
import type { RunResult } from "./corgi";
import { readLaunch, type Launch } from "./send";
import { makeLaunchTopic } from "./spawn";
import { TopicStore } from "./topics";

const CTRL_O = "\x0f";

/** Environment changes a test made, put back after it. */
const savedEnv: [string, string | undefined][] = [];
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    savedEnv.push([k, process.env[k]]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
const made: string[] = [];
afterEach(() => {
  while (savedEnv.length) {
    const [k, v] = savedEnv.pop()!;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  cleanAll();
  while (made.length) cleanup(made.pop()!);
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

/** Pane 8 is in the second workspace. Neither is on the topic no agent is on. */
const THREADS: LiveThread[] = [
  { pane: 7, title: "Lake drawdown", section: "ready" },
  { pane: 8, title: "Weekly check-in", workspace: 2, section: "ready" },
];

/** Control characters other than a new line and a tab. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

const GONE = "20261201-gonea";
const MAIN = { id: 1, name: "main" };
const SECOND = { id: 2, name: "second" };
const BETA = PRESETS.presets[1];
const GAMMA = PRESETS.presets[2];

/** A session entry of a topic file, as the plan gives its fields. */
function session(pane: number, sessionId: string, workspace: { id: number; name: string } | null, cwd: string, joinedMinAgo: number, extra: object = {}) {
  return { pane, headless: null, provider: "claude", session: sessionId, workspace, cwd, title: `old ${pane}`, joined: iso(joinedMinAgo), ...extra };
}

/** The topic no agent is on: an older session that left (main, Gamma), then the last one, gone (second, Beta). */
function goneTopic(over: object = {}) {
  return {
    id: GONE, created: iso(600), title: "Old survey", title_by: "owner",
    sessions: [
      session(98, "gone-98", MAIN, "/w/main", 600, { left: iso(500), preset: GAMMA }),
      session(99, "gone-99", SECOND, "/w/second/sub", 400, { preset: BETA }),
    ],
    ...over,
  };
}
function writeTopic(state: string, t: { id: string; [field: string]: unknown }) {
  mkdirSync(join(state, "topics"), { recursive: true });
  writeFileSync(join(state, "topics", t.id + ".json"), JSON.stringify(t, null, 2), { mode: 0o600 });
}
const topicBytes = (state: string, id: string) => readFileSync(join(state, "topics", id + ".json"));
const topicFiles = (state: string) => (existsSync(join(state, "topics")) ? readdirSync(join(state, "topics")).filter(f => f.endsWith(".json")).sort() : []);
const readTopic = (state: string, id: string) => JSON.parse(topicBytes(state, id).toString());

/** The asker of a gone session's card, the same as its entry in the topic file. */
const goneAsker = (pane: number, sessionId: string, ws = SECOND, cwd = "/w/second/sub"): Asker => ({ pane, headless: null, provider: "claude", session: sessionId, workspace: ws, cwd, title: `old ${pane}` });

const opened = (h: Harness) => h.app.view().open;
const topicOpen = (h: Harness) => opened(h)?.topic ?? null;
const inputText = (h: Harness) => opened(h)?.ui.editor.text ?? null;
const tabNews = (h: Harness) => h.corgi.writes().filter(w => w.args[0] === "tab");
const ownerCards = (h: Harness) => [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
const proposalsOn = (c: Card | null | undefined) => (c?.messages ?? []).flatMap(m => m.proposals ?? []);
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const cardBytes = (h: Harness, id: string) => readFileSync(join(h.state, "open", id + ".json"));

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}
async function typeSlowly(h: Harness, s: string) {
  for (const ch of s) await h.keys(ch);
}
/** From the list: the topic's line selected and Enter. */
async function openTopic(h: Harness, id: string) {
  if (opened(h)) await h.keys(ESC);
  await walkTo(h, "topic:" + id);
  await h.keys(ENTER);
  expect(topicOpen(h)?.key).toBe("topic:" + id);
}
async function openCard(h: Harness, id: string) {
  h.app.screen.openCard(id);
  h.app.draw();
  expect(h.openId()).toBe(id);
}
/** Enter on the open proposal, and the one thread it launched. */
async function start(h: Harness, already = 0): Promise<{ launch: Launch; args: string[] }> {
  await h.keys(ENTER);
  await until("the start", () => tabNews(h).length === already + 1);
  const args = tabNews(h)[already].args;
  const command = argAfter(args, "--command");
  await until("its launch file", () => h.outboxFiles().some(f => command.includes(f)));
  const file = h.outboxFiles().find(f => command.includes(f))!;
  return { launch: readLaunch(readFileSync(file, "utf8")), args };
}

/** A gone session's card on the topic no agent is on. */
function goneCard(h: Harness, over: object = {}) {
  return h.file(99, { from: goneAsker(99, "gone-99"), topic: GONE, created: iso(300), ...over } as any);
}

describe("the input of a topic no agent is on (R1, R2)", () => {
  test("typing on its line and @name put words in its input, Esc keeps them; Enter files one proposal of yours with no model call, nothing sent or started, the topic's file unchanged; Esc goes back to the topic with the words", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    writeTopic(h.state, goneTopic());
    const bytes = topicBytes(h.state, GONE);
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "topic:" + GONE);
    await typeSlowly(h, "check the north gauge");
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    expect(inputText(h)).toBe("check the north gauge");
    await h.keys(ESC);
    expect(opened(h)).toBeNull();
    await h.keys(ESC);
    await h.keys("@old then the weir");
    await h.keys(ENTER);
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    const words = inputText(h) ?? "";
    expect(words.indexOf("check the north gauge")).toBeGreaterThanOrEqual(0);
    expect(words.indexOf("then the weir")).toBeGreaterThan(words.indexOf("check the north gauge"));
    expect(h.corgi.writes()).toEqual([]);
    expect(ownerCards(h)).toEqual([]);

    await h.keys(ENTER);
    const pid = h.openId();
    expect(pid).not.toBeNull();
    const proposal = h.store.get(pid!);
    expect(proposal?.origin).toBe("owner");
    expect(proposalsOn(proposal)).toHaveLength(1);
    expect(ownerCards(h)).toHaveLength(1);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(topicBytes(h.state, GONE).equals(bytes)).toBe(true);

    await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    expect(inputText(h)).toBe(words);
    expect(h.where(pid!)).toBe("open");
    expect(h.corgi.writes()).toEqual([]);
    expect(h.modelCalls).toHaveLength(0);
    expect(topicBytes(h.state, GONE).equals(bytes)).toBe(true);
    expect(topicFiles(h.state)).toEqual([GONE + ".json"]);
  });

  for (const [name, key] of [["Alt+Enter", ALT_ENTER], ["Ctrl+S", CTRL_S]] as const) {
    test(`${name} with words there also files exactly one proposal, with no model call and nothing sent`, async () => {
      const h = harness({ now: () => T0, threads: THREADS });
      writeTopic(h.state, goneTopic());
      await h.ready();
      await h.keys(ESC);
      await walkTo(h, "topic:" + GONE);
      await h.keys("rerun the survey");
      await h.keys(key);
      const pid = h.openId();
      expect(pid).not.toBeNull();
      expect(proposalsOn(h.store.get(pid!))).toHaveLength(1);
      expect(h.modelCalls).toHaveLength(0);
      expect(h.corgi.writes()).toEqual([]);
    });
  }

  test("words kept in a topic while its session was alive are still in its input once the session is gone, and Enter then proposes a thread in that session's folder with them in the brief", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake drawdown", at(300));
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys("words from before");
    expect(topicOpen(h)?.lead?.pane).toBe(7);
    await h.keys(ESC + ESC);

    // Pane 7 goes away.
    const list = JSON.parse(h.corgi.list);
    list.result.panes = list.result.panes.filter((p: { id: number }) => p.id !== 7);
    h.corgi.list = JSON.stringify(list);
    h.app.onWatch(h.watch([THREADS[1]]));
    await (h.app as any).refreshList();
    await settle();
    h.app.draw();

    await openTopic(h, topic.id);
    expect(topicOpen(h)?.lead ?? null).toBeNull();
    expect(inputText(h)).toBe("words from before");
    h.corgi.hold = false;
    await h.keys(ENTER);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.messages()).toEqual([]);
    const { launch, args } = await start(h);
    expect(argAfter(args, "--workspace")).toBe("1");
    expect(argAfter(args, "--cwd")).toBe("/w/main");
    expect(launch.prompt).toContain("words from before");
    expect(launch.topic?.join).toBe(topic.id);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("/restart keeps words typed in a topic no agent is on in that topic's input, not on the bottom line", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    writeTopic(h.state, goneTopic());
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "topic:" + GONE);
    await h.keys("after the restart");
    await h.keys(ESC + ESC);

    let env: NodeJS.ProcessEnv = {};
    h.app.d.exec = (_p, _a, e) => void (env = { ...e });
    h.app.restart();
    const name = Object.keys(env).find(k => env[k] !== process.env[k]);
    expect(name).toBeDefined();
    setEnv({ [name!]: env[name!], HOME: h.state, XDG_STATE_HOME: h.state, WHISTLE_STATE: h.state });
    const next = harness({ now: () => T0, state: h.state, threads: THREADS });
    next.app.d.stdin = { on() {}, off() {}, isTTY: false } as any;
    (next.app.d as any).corgiBin = "/bin/true";
    next.app.start();
    try {
      await next.ready();
      await settle();
      next.app.draw();
      expect(next.app.view().bottom.editor.text).not.toContain("after the restart");
      await next.keys(ESC);
      await openTopic(next, GONE);
      expect(inputText(next)).toBe("after the restart");
      expect(next.corgi.writes()).toEqual([]);
    } finally {
      (next.app as any).stop();
    }
  });
});

describe("starting the thread (R2, R3, R5)", () => {
  test("one Enter on the proposal starts one thread in the last session's workspace and folder, on its preset, joining the topic; you are back on the topic and the words have left its input; the brief holds what it must, agents' text cleaned and your words byte for byte", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    writeTopic(h.state, goneTopic({ title: "Old \x1b[31msurvey\x1b[0m\x07 notes" }));
    const other = goneCard(h, {
      kind: "direction",
      question: "Which \x1b]0;evil\x07gauge to trust?\nonly-in-full: the north one drifts in winter",
    });
    await h.ready();
    await h.keys(ESC);
    await openTopic(h, GONE);
    const words = "keep the \x1b[1mnorth\x1b[0m gauge\n  and  the spacing";
    await h.keys(paste("keep the \x1b[1mnorth\x1b[0m gauge") + CTRL_J + paste("  and  the spacing"));
    expect(inputText(h)).toBe(words);
    await h.keys(ENTER);
    const pid = h.openId()!;
    expect(proposalsOn(h.store.get(pid))).toHaveLength(1);
    expect(h.corgi.writes()).toEqual([]);

    // Two Enters before the first start has settled: one thread.
    h.app.onInput(ENTER);
    h.app.onInput(ENTER);
    await until("the start", () => tabNews(h).length >= 1 && h.outboxFiles().length >= 1);
    await settle(8);
    expect(tabNews(h)).toHaveLength(1);
    expect(h.outboxFiles()).toHaveLength(1);
    const args = tabNews(h)[0].args;
    expect(argAfter(args, "--workspace")).toBe("2");
    expect(argAfter(args, "--cwd")).toBe("/w/second/sub");
    expect(argAfter(args, "--command")).toContain(h.outboxFiles()[0]);
    const launch = readLaunch(readFileSync(h.outboxFiles()[0], "utf8"));
    expect(launch.args).toContain(BETA.model);
    expect(launch.topic?.join).toBe(GONE);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.messages()).toEqual([]);

    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    expect(inputText(h)).toBe("");

    const p = launch.prompt;
    expect(p).toContain(words);
    expect(p).toContain(GONE);
    expect(p).toContain("survey");
    expect(p).toContain("/w/second/sub");
    expect(p).toContain("gone-98");
    expect(p).toContain("gone-99");
    expect(p).toContain("whistle topic");
    expect(p).toContain("whistle show");
    expect(p).toMatch(/continu/i);
    expect(p).toMatch(/\bthe user\b/i);
    expect(p).not.toMatch(PERSON_WORDS);
    // The other open card, on one line.
    const cardLine = p.split("\n").find(l => l.includes(other.id)) ?? "";
    expect(cardLine).toContain("gauge to trust?");
    expect(p).not.toContain("only-in-full");
    // Only your words may carry control characters.
    expect(p.split(words).join("")).not.toMatch(CONTROL);
    // Nothing changed on the agent's card.
    expect(h.where(other.id)).toBe("open");
  });

  test("a topic whose sessions name no preset starts on the default preset, shown on the proposal; → changes it and the launch uses the one chosen", async () => {
    const t = goneTopic();
    t.sessions = (t.sessions as any[]).map(({ preset, ...s }) => s) as any;
    for (const turn of [false, true]) {
      const h = harness({ now: () => T0, threads: THREADS });
      writeTopic(h.state, t);
      await h.ready();
      await h.keys(ESC);
      await walkTo(h, "topic:" + GONE);
      await h.keys("start it");
      await h.keys(ENTER);
      expect(h.openId()).not.toBeNull();
      expect(h.sink.text()).toContain(PRESETS.default);
      if (turn) await h.keys(RIGHT);
      const { launch } = await start(h);
      if (turn) expect(launch.args).not.toContain(PRESETS.presets[0].model);
      else expect(launch.args).toContain(PRESETS.presets[0].model);
      expect(PRESETS.presets.some(x => launch.args.includes(x.model))).toBe(true);
      expect(launch.topic?.join).toBe(GONE);
      cleanAll();
    }
  });

  test("with no session that has a workspace and a folder, Enter says so and starts nothing: no proposal, nothing sent, the words stay", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    writeTopic(h.state, goneTopic({ sessions: [session(99, "gone-99", null, "", 400)] }));
    const bytes = topicBytes(h.state, GONE);
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "topic:" + GONE);
    await h.keys("start it");
    const before = h.sink.text();
    await h.keys(ENTER);
    await settle();
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    expect(inputText(h)).toBe("start it");
    expect(h.sink.text()).not.toBe(before);
    expect(h.sink.text()).toMatch(/folder|workspace/i);
    expect(ownerCards(h)).toEqual([]);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(h.modelCalls).toHaveLength(0);
    expect(topicBytes(h.state, GONE).equals(bytes)).toBe(true);
  });
});

describe("an answer on a card whose session is gone (R4)", () => {
  test("Enter with the answer puts one proposal on that card, no model call, nothing sent, the input emptied; taking it starts one thread joining the topic with the answer and the card in full in its brief, and closes the card with the answer kept", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    writeTopic(h.state, goneTopic());
    const c = goneCard(h, { question: "Which gauge should the survey trust?\nsecond line: the north one drifts" });
    await h.ready();
    await openCard(h, c.id);
    await h.keys("use the south gauge");
    await h.keys(ENTER);
    expect(h.openId()).toBe(c.id);
    expect(proposalsOn(h.store.get(c.id))).toHaveLength(1);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.writes()).toEqual([]);
    expect(inputText(h)).toBe("");
    expect(h.where(c.id)).toBe("open");

    const { launch, args } = await start(h);
    expect(tabNews(h)).toHaveLength(1);
    expect(argAfter(args, "--cwd")).toBe("/w/second/sub");
    expect(launch.topic?.join).toBe(GONE);
    expect(launch.prompt).toContain("use the south gauge");
    expect(launch.prompt).toContain("Which gauge should the survey trust?");
    expect(launch.prompt).toContain("second line: the north one drifts");
    expect(launch.prompt).toContain(c.id);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.messages()).toEqual([]);
    await until("the card closed", () => h.where(c.id) === "resolved");
    const closed = h.store.find(c.id)!.card;
    expect(closed.messages.some(m => m.from === "owner" && m.text === "use the south gauge")).toBe(true);
  });

  test("Ctrl+O there still asks the dispatcher: one model call that carries the answer", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    writeTopic(h.state, goneTopic());
    const c = goneCard(h);
    await h.ready();
    await openCard(h, c.id);
    await h.keys("send this to the weekly thread");
    await h.keys(ENTER);
    expect(h.modelCalls).toHaveLength(0);
    await h.keys(CTRL_O);
    await until("the dispatcher asked", () => h.modelCalls.length === 1);
    expect(JSON.stringify(h.modelCalls[0].req)).toContain("send this to the weekly thread");
    expect(tabNews(h)).toEqual([]);
  });

  test("when another live session is on the card's topic, no thread is offered: the card is that session's and the answer goes to it", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const t = goneTopic();
    t.sessions.push(session(8, "s-8", SECOND, "/w/second", 60, { title: "Weekly check-in" }));
    writeTopic(h.state, t);
    const c = goneCard(h);
    h.corgi.hold = false;
    await h.ready();
    await h.ready();
    expect(h.store.get(c.id)?.from?.session).toBe("s-8");
    await openCard(h, c.id);
    await h.keys("use the south gauge");
    await h.keys(ENTER);
    await until("the answer sent", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "8"]);
    expect(h.corgi.messages()[0].stdin).toContain("use the south gauge");
    expect(tabNews(h)).toEqual([]);
    expect(proposalsOn(h.store.find(c.id)?.card)).toEqual([]);
    expect(h.modelCalls).toHaveLength(0);
  });
});

describe("the new pane joins the topic (R6)", () => {
  const launchWith = (topic: unknown) => readLaunch(JSON.stringify({ agent: "claude", args: ["--model", "m", "--effort", "high"], prompt: "the brief", topic }));
  const joining = (join: unknown) => ({ title: "Old survey", from: {}, workspace: SECOND, cwd: "/w/second/sub", preset: BETA, join });
  const OTHER = "20261201-other";
  /** Another topic whose old session had pane 30, still not marked as left. */
  const otherTopic = { id: OTHER, created: iso(900), title: "Another topic", title_by: "auto", sessions: [session(30, "old-30", MAIN, "/w/main", 900)] };

  test("the pane is added to that topic's file as a session with no session id, on the preset; the sessions on it are marked left at that time; a closed topic is reopened; one file still; another topic once on the same pane number is unchanged", () => {
    const state = dir();
    writeTopic(state, goneTopic({ closed_at: iso(100) }));
    writeTopic(state, otherTopic);
    const otherBytes = topicBytes(state, OTHER);
    const launch = launchWith(joining(GONE));
    expect(launch.topic?.join).toBe(GONE);
    makeLaunchTopic(state, launch, 30, at(1));

    expect(topicFiles(state)).toEqual([GONE + ".json", OTHER + ".json"].sort());
    expect(topicBytes(state, OTHER).equals(otherBytes)).toBe(true);
    const t = readTopic(state, GONE);
    expect(t.sessions).toHaveLength(3);
    const added = t.sessions.filter((s: any) => s.pane === 30);
    expect(added).toHaveLength(1);
    expect(added[0].session ?? null).toBeNull();
    expect(added[0].left).toBeUndefined();
    expect(added[0].preset).toEqual(BETA);
    expect(added[0].cwd).toBe("/w/second/sub");
    const bySession = (id: string) => t.sessions.find((s: any) => s.session === id);
    expect(bySession("gone-98").left).toBe(iso(500));
    expect(bySession("gone-99").left).toBe(iso(1));
    expect(t.closed_at).toBeUndefined();
    expect((t.reopened_at ?? []).length).toBeGreaterThan(0);
    expect(t.title).toBe("Old survey");
  });

  test("a join that is not a plain id makes no topic and no file, and the launch still reads", () => {
    const state = dir();
    writeTopic(state, goneTopic());
    const bytes = topicBytes(state, GONE);
    for (const bad of [5, "", "../" + GONE, `${GONE}/x`, "a b", { id: GONE }, null]) {
      const launch = launchWith(joining(bad));
      expect([JSON.stringify(bad), launch.agent, launch.prompt, launch.topic?.join]).toEqual([JSON.stringify(bad), "claude", "the brief", undefined]);
      try { makeLaunchTopic(state, launch, 31, at(1)); } catch {}
    }
    expect(topicFiles(state)).toEqual([GONE + ".json"]);
    expect(topicBytes(state, GONE).equals(bytes)).toBe(true);
  });

  test("a join naming a topic with no file makes no new topic", () => {
    const state = dir();
    writeTopic(state, goneTopic());
    try { makeLaunchTopic(state, launchWith(joining("20261201-nofil")), 32, at(1)); } catch {}
    expect(topicFiles(state)).toEqual([GONE + ".json"]);
  });

  test("with the store's lock held, it returns or fails well under two seconds and the topic's file is as it was", () => {
    const state = dir();
    writeTopic(state, goneTopic());
    const bytes = topicBytes(state, GONE);
    writeFileSync(join(state, "topics", ".lock"), "");
    const t0 = performance.now();
    try { makeLaunchTopic(state, launchWith(joining(GONE)), 33, at(1)); } catch {}
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(topicBytes(state, GONE).equals(bytes)).toBe(true);
    expect(topicFiles(state)).toEqual([GONE + ".json"]);
  });
});

describe("the topic's open cards become the new session's (R7)", () => {
  test("only once the sessions are known: a gone session's card on the topic goes to its new live session and an answer reaches it; a card whose session is alive, and one on another topic no agent is on, stay", async () => {
    const threads: LiveThread[] = [...THREADS, { pane: 30, title: "New thread", workspace: 2, section: "ready" }];
    const h = harness({ now: () => T0, threads });
    writeTopic(h.state, goneTopic());
    const elsewhere = "20261201-elsew";
    writeTopic(h.state, { id: elsewhere, created: iso(800), title: "Elsewhere", title_by: "owner", sessions: [session(97, "gone-97", MAIN, "/w/main", 800)] });
    const mine = goneCard(h, { question: "Gone session's question?" });
    const alive = h.file(7, { topic: GONE, created: iso(200), question: "Live session's question?" } as any);
    const away = h.file(97, { from: goneAsker(97, "gone-97", MAIN, "/w/main"), topic: elsewhere, created: iso(250), question: "Another topic's question?" } as any);
    // The new pane joined the topic a minute ago, as launch-new does.
    makeLaunchTopic(h.state, readLaunch(JSON.stringify({ agent: "claude", args: [], prompt: "x", topic: { title: "Old survey", from: {}, workspace: SECOND, cwd: "/w/second/sub", join: GONE } })), 30, at(1));
    const bytes = { mine: cardBytes(h, mine.id), alive: cardBytes(h, alive.id), away: cardBytes(h, away.id) };

    // The list has not answered yet: the sessions are not known.
    const run = h.corgi.run.bind(h.corgi);
    const held: ((r: RunResult) => void)[] = [];
    h.corgi.run = (args: string[], stdin?: string) => (args[0] === "list" ? new Promise<RunResult>(r => held.push(r)) : run(args, stdin));
    h.app.loadCards();
    h.app.onWatch(h.watch());
    await settle(8);
    h.app.draw();
    expect(cardBytes(h, mine.id).equals(bytes.mine)).toBe(true);
    expect(cardBytes(h, alive.id).equals(bytes.alive)).toBe(true);

    h.corgi.run = run;
    for (const r of held.splice(0)) r(ok(h.corgi.list));
    await h.ready();
    h.app.loadCards();
    await h.ready();

    expect(h.store.get(mine.id)?.from?.session).toBe("s-30");
    expect(h.store.get(mine.id)?.from?.pane).toBe(30);
    expect(cardBytes(h, alive.id).equals(bytes.alive)).toBe(true);
    expect(cardBytes(h, away.id).equals(bytes.away)).toBe(true);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.messages()).toEqual([]);

    h.corgi.hold = false;
    await openCard(h, mine.id);
    await h.keys("1" + ENTER);
    await until("the answer sent", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "30"]);
    expect(tabNews(h)).toEqual([]);
  });
});

describe("one topic gets one thread (R8)", () => {
  test("after a start, until the session is seen: Enter in the topic proposes nothing and the words stay, a second proposal starts nothing; after two minutes with no session it can be proposed and started again", async () => {
    let clock = T0;
    const h = harness({ now: () => clock, threads: THREADS });
    writeTopic(h.state, goneTopic());
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "topic:" + GONE);
    await h.keys("first words");
    await h.keys(ENTER);
    const first = h.openId()!;
    await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    await h.keys(ENTER);
    const second = h.openId()!;
    expect(second).not.toBe(first);
    await start(h);
    expect(tabNews(h)).toHaveLength(1);
    if (h.openId()) await h.keys(ESC);
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);

    clock = T0 + 60_000;
    await h.keys("more words");
    const cardsBefore = ownerCards(h).length;
    await h.keys(ENTER);
    await settle();
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    expect(inputText(h)).toBe("more words");
    expect(ownerCards(h)).toHaveLength(cardsBefore);
    expect(h.sink.text()).toMatch(/starting/i);

    await h.keys(ESC);
    await openCard(h, first);
    await h.keys(ENTER);
    await settle(8);
    expect(tabNews(h)).toHaveLength(1);
    expect(h.outboxFiles()).toHaveLength(1);

    clock = T0 + 125_000;
    await h.keys(ESC);
    if (h.openId()) await h.keys(ESC);
    await openTopic(h, GONE);
    expect(inputText(h)).toBe("more words");
    await h.keys(ENTER);
    expect(h.openId()).not.toBeNull();
    expect(proposalsOn(h.store.get(h.openId()!))).toHaveLength(1);
    await start(h, 1);
    expect(tabNews(h)).toHaveLength(2);
    expect(h.modelCalls).toHaveLength(0);
  });

  test("once the new session is seen on the topic, words written there are sent to it as to any live topic", async () => {
    const threads: LiveThread[] = [...THREADS, { pane: 30, title: "New thread", workspace: 2, section: "ready" }];
    const h = harness({ now: () => T0, threads });
    writeTopic(h.state, goneTopic());
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, "topic:" + GONE);
    await h.keys("first words");
    await h.keys(ENTER);
    const { launch } = await start(h);
    makeLaunchTopic(h.state, launch, 30, new Date(T0 - 5_000));
    h.app.loadCards();
    await h.ready();
    if (h.openId()) await h.keys(ESC);
    if (opened(h)) await h.keys(ESC);
    // With a live session and no card, the topic is listed as that session's row.
    await walkTo(h, "thread:pane:30");
    await h.keys(ENTER);
    expect(topicOpen(h)?.key).toBe("topic:" + GONE);
    expect(topicOpen(h)?.lead?.pane).toBe(30);
    await h.keys("now to the new one");
    await h.keys(ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "30"]);
    expect(h.corgi.messages()[0].stdin).toContain("now to the new one");
    expect(tabNews(h)).toHaveLength(1);
  });
});

describe("what did not change (R9)", () => {
  test("/new in a live session's card still proposes a new topic: its launch joins nothing", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const c = h.file(8, { created: iso(20), kind: "report", question: "Notes are done.", options: [], pick: null });
    await h.ready();
    await openCard(h, c.id);
    await h.keys("/new" + ENTER);
    expect(h.openId()).not.toBe(c.id);
    const { launch } = await start(h);
    expect(launch.topic).toBeDefined();
    expect(launch.topic?.join).toBeUndefined();
    expect(h.modelCalls).toHaveLength(0);
  });

  for (const title of ["古い調査🗺️".repeat(12), "Old survey ".repeat(12) + "🗺️"]) {
    test(`at 40 columns no drawn row is wider than the screen, for a topic no agent is on titled ${JSON.stringify(title.slice(0, 12))}…, in the list, open, on the proposal and while a thread is starting`, async () => {
      const columns = 40;
      const h = harness({ now: () => T0, columns, rows: 30, threads: [{ pane: 7, title: "湖の水位を下げる計画🌊".repeat(3), section: "ready" }] });
      writeTopic(h.state, goneTopic({ title }));
      goneCard(h, { question: "水位計の報告🗺️".repeat(8) });
      const tooWide = () => h.sink.lines.filter(l => Bun.stringWidth(l ?? "") > columns);
      await h.ready();
      await h.keys(ESC);
      expect(tooWide()).toEqual([]);
      await openTopic(h, GONE);
      expect(tooWide()).toEqual([]);
      await h.keys("言葉🗺️".repeat(10));
      await h.keys(ENTER);
      expect(h.openId()).not.toBeNull();
      expect(tooWide()).toEqual([]);
      await start(h);
      expect(tooWide()).toEqual([]);
      if (h.openId()) await h.keys(ESC);
      if (opened(h)) await h.keys(ESC);
      expect(tooWide()).toEqual([]);
    });
  }
});
