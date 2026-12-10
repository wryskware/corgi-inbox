//! CONTINUE: a topic whose sessions are all gone keeps its input; Enter there, or an answer on one of its cards, proposes
//! a new thread on the topic with no model call; the new pane joins the topic's file; the topic's open cards become the
//! new session's.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, CTRL_S, ENTER, ESC, harness, PERSON_WORDS, RIGHT, settle, until, type Harness } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import type { Asker } from "./cards";
import { makeLaunchTopic } from "./spawn";
import { readLaunch, type Launch } from "./send";
import { TopicStore, type Topic } from "./topics";

afterEach(cleanAll);

const BETA = { name: "Beta high", agent: "claude" as const, model: "model-beta", effort: "high" };

/** A session that is not running (no pane 9x is live in the harness). */
function gone(pane: number, over: Partial<Asker> = {}): Asker {
  return { pane, headless: null, provider: "claude", session: `old-${pane}`, workspace: { id: 2, name: "second" }, cwd: "/w/second", title: "Old survey", ...over };
}

/** A topic file whose sessions are gone: pane 91 (no preset, in main), then pane 92 (Beta high, in second). */
function goneTopic(h: Harness): Topic {
  const store = new TopicStore(h.state);
  const t = store.ensureFor(gone(91, { workspace: { id: 1, name: "main" }, cwd: "/w/main" }), "Old survey", new Date(Date.now() - 7_200_000));
  return store.join(t.id, gone(92), BETA, new Date(Date.now() - 3_600_000));
}

const topicBytes = (h: Harness, id: string) => readFileSync(join(h.state, "topics", id + ".json"), "utf8");

async function openTopic(h: Harness, key: string) {
  await h.ready();
  h.app.screen.select(key);
  await h.keys(ENTER);
  expect(h.app.view().open?.topic?.key).toBe(key);
}

async function startIt(h: Harness): Promise<{ launch: Launch; tab: string[] }> {
  await h.keys(ENTER);
  await until("the launch", () => h.outboxFiles().length === 1 && h.corgi.writes().length === 1);
  return { launch: readLaunch(readFileSync(h.outboxFiles()[0], "utf8")), tab: h.corgi.writes()[0].args };
}

describe("a topic no agent is on", () => {
  test("keeps its input; Enter proposes a thread on it with no model call, Esc goes back with the words kept, and the start joins it", async () => {
    const h = harness();
    const t = goneTopic(h);
    const before = topicBytes(h, t.id);
    await openTopic(h, "topic:" + t.id);
    expect(h.sink.text()).toContain("no agent is on this topic");
    expect(h.sink.text()).toContain("Enter proposes a new thread on this topic");
    await h.keys("check the north gauge");
    await h.keys(ENTER);
    // A card of yours with one proposal, open at once; nothing asked, sent, started or written to the topic.
    const proposal = h.app.view().open!.card!;
    expect(proposal.party).toBe("dispatcher");
    expect(h.sink.text()).toContain("Start a thread on Old survey");
    expect(h.sink.text()).toContain("‹ Beta high ›");
    expect(h.modelCalls).toEqual([]);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(topicBytes(h, t.id)).toBe(before);
    // Esc: back to the topic, the words still in its input, the proposal still there.
    await h.keys(ESC);
    expect(h.app.view().open?.topic?.key).toBe("topic:" + t.id);
    expect(h.app.view().open?.ui.editor.text).toBe("check the north gauge");
    expect(h.store.find(proposal.id)?.where).toBe("open");
    // Back to the proposal; Enter starts it, once, in the last session's folder and on its preset.
    h.app.screen.openProposal(proposal.id, h.app.screen.focus);
    const { launch, tab } = await startIt(h);
    expect(tab[tab.indexOf("--workspace") + 1]).toBe("2");
    expect(tab[tab.indexOf("--cwd") + 1]).toBe("/w/second");
    expect(launch.args).toContain("model-beta");
    expect(launch.topic).toMatchObject({ join: t.id, cwd: "/w/second", workspace: { id: 2, name: "second" } });
    expect(launch.prompt).toContain("The user's words:\ncheck the north gauge");
    expect(h.modelCalls).toEqual([]);
    // Back on the topic, the words gone from its input (they are in the brief); the proposal closed.
    expect(h.app.view().open?.topic?.key).toBe("topic:" + t.id);
    expect(h.app.view().open?.ui.editor.text).toBe("");
    expect(h.store.find(proposal.id)?.where).toBe("resolved");
    expect(topicBytes(h, t.id)).toBe(before);
    await settle();
    expect(h.corgi.writes()).toHaveLength(1);
  });

  test("Ctrl+S proposes too; with no preset on the last session it is the default; ← → change it", async () => {
    const h = harness();
    const t = new TopicStore(h.state).ensureFor(gone(93), "Weir repair");
    await openTopic(h, "topic:" + t.id);
    await h.keys("go on" + CTRL_S);
    expect(h.sink.text()).toContain("‹ Alpha low ›");
    await h.keys(RIGHT);
    const { launch } = await startIt(h);
    expect(launch.args).toContain("model-beta");
    expect(h.modelCalls).toEqual([]);
  });

  test("typing on its header and @name land in its input; /new there says so and files nothing", async () => {
    const h = harness();
    const t = goneTopic(h);
    await h.ready();
    await h.keys(ESC);
    h.app.screen.select("topic:" + t.id);
    await h.keys("from the header");
    expect(h.app.view().open?.topic?.key).toBe("topic:" + t.id);
    expect(h.app.view().open?.ui.editor.text).toBe("from the header");
    await h.keys(ESC);
    expect(h.sink.text()).toContain("✎");
    await h.keys("@old more words" + ENTER);
    expect(h.app.view().open?.ui.editor.text).toBe("from the header\nmore words");
    expect(h.app.screen.bottom.text).toBe("");
    h.app.screen.ui("topic:" + t.id).editor.set("/new plan it");
    await h.keys(ENTER);
    expect(h.app.view().open?.ui.note).toContain("no last message");
    expect(h.store.open()).toEqual([]);
    expect(h.modelCalls).toEqual([]);
  });

  test("two proposals for one topic start one thread: until the new session is seen the topic says a thread is starting, and nothing more is proposed or started", async () => {
    let clock = Math.floor(Date.now() / 60_000) * 60_000;
    const h = harness({ now: () => clock });
    const t = goneTopic(h);
    const key = "topic:" + t.id;
    await openTopic(h, key);
    await h.keys("check the north gauge");
    await h.keys(ENTER);
    const first = h.app.view().open!.card!.id;
    await h.keys(ESC);
    expect(h.app.view().open?.topic?.key).toBe(key);
    await h.keys(ENTER);
    const second = h.app.view().open!.card!.id;
    expect(second).not.toBe(first);
    // The second starts the thread.
    await startIt(h);
    await until("back in the topic", () => h.app.view().open?.topic?.key === key);
    await settle();
    expect(h.sink.text()).toContain("a thread is starting");
    expect(h.sink.text()).toContain("a thread was started on this topic a moment ago");
    expect(h.sink.text()).not.toContain("no agent is on this topic");
    // Words typed there meanwhile propose nothing, and stay.
    const cards = h.store.open().length;
    await h.keys("and the south one");
    await h.keys(ENTER);
    expect(h.store.open().length).toBe(cards);
    expect(h.app.view().open?.topic?.key).toBe(key);
    expect(h.app.view().open!.ui.editor.text).toBe("and the south one");
    expect(h.app.view().open!.ui.note).toContain("nothing was started");
    // The first proposal, still open, starts nothing.
    await h.keys(ESC);
    h.app.screen.select("card:" + first);
    await h.keys(ENTER);
    expect(h.app.view().open?.card?.id).toBe(first);
    await h.keys(ENTER);
    await settle();
    expect(h.outboxFiles().length).toBe(1);
    expect(h.corgi.writes().length).toBe(1);
    expect(h.store.get(first)).not.toBeNull();
    expect(h.sink.text()).toContain("a thread was started on that topic a moment ago");
    // A start that never shows does not lock the topic: after two minutes it can be proposed again.
    clock += 121_000;
    await h.keys(ESC);
    h.app.screen.select(key);
    await h.keys(ENTER);
    expect(h.sink.text()).toContain("no agent is on this topic");
    await h.keys(ENTER);
    expect(h.app.view().open?.card?.party).toBe("dispatcher");
    expect(h.store.open().length).toBe(cards + 1);
    expect(h.modelCalls).toEqual([]);
  });

  test("with no folder or workspace known for any session, it says so and starts nothing", async () => {
    const h = harness();
    const t = new TopicStore(h.state).ensureFor(gone(94, { workspace: null, cwd: "" }), "No place");
    await openTopic(h, "topic:" + t.id);
    await h.keys("words" + ENTER);
    expect(h.app.view().open?.topic?.key).toBe("topic:" + t.id);
    expect(h.app.view().open?.ui.note).toContain("nothing was started");
    expect(h.app.view().open?.ui.editor.text).toBe("words");
    expect(h.store.open()).toEqual([]);
  });
});

describe("an answer on a card whose session is gone", () => {
  test("Enter puts one proposal on the card with no model call; Ctrl+O there asks the dispatcher; the start closes the card with your answer and a note", async () => {
    const h = harness();
    const t = goneTopic(h);
    const other = h.file(91, { from: gone(91), topic: t.id, kind: "look", question: "Which colour for the gauge?" });
    const c = h.file(92, { from: gone(92), topic: t.id, question: "Keep the north gauge?" });
    await h.ready();
    h.app.screen.openCard(c.id);
    h.app.draw();
    expect(h.sink.text()).toContain("Enter proposes a new thread on this topic with it");
    await h.keys("yes, keep it" + ENTER);
    expect(h.modelCalls).toEqual([]);
    expect(h.openId()).toBe(c.id);
    expect(h.sink.text()).toContain("Start a thread on Old survey");
    expect(h.app.view().open?.ui.editor.text).toBe("");
    const brief = h.store.get(c.id)!.messages.at(-1)!.proposals![0].text;
    // The brief, in order: the topic, the sessions before, the answer and its card, the other open cards, the command.
    const order = ["continuing a topic", `(topic ${t.id})`, "- folder: /w/second", "The sessions before you", "session old-91",
      "session old-92", "yes, keep it", `card ${c.id}`, "Keep the north gauge?", "other open cards", `${other.id} · look · Which colour for the gauge?`, "whistle topic"];
    const at = order.map(x => brief.indexOf(x));
    expect(at.every((x, i) => x >= 0 && (!i || x > at[i - 1]))).toBe(true);
    expect(brief).not.toMatch(PERSON_WORDS);
    // Ctrl+O there still asks the dispatcher, with your answer.
    await h.keys("\x0f");
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    expect(h.modelCalls[0].req.prompt).toContain("yes, keep it");
    h.modelCalls[0].reject(Error("no"));
    await settle();
  });

  test("taking the proposal starts the thread and closes the card with a note; its answer is kept on it", async () => {
    const h = harness();
    const t = goneTopic(h);
    const c = h.file(92, { from: gone(92), topic: t.id, question: "Keep the north gauge?" });
    await h.ready();
    h.app.screen.openCard(c.id);
    await h.keys("yes" + ENTER);
    const { launch } = await startIt(h);
    expect(launch.topic?.join).toBe(t.id);
    await until("the card to close", () => h.where(c.id) === "resolved");
    const done = h.store.find(c.id)!.card;
    expect(done.messages.some(m => m.from === "owner" && m.text === "yes")).toBe(true);
    expect(done.messages.some(m => m.from === "note" && m.text.includes("started a new thread on \"Old survey\""))).toBe(true);
    expect(h.modelCalls).toEqual([]);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("a card with no topic file gets one made first, and the launch joins it", async () => {
    const h = harness();
    const c = h.file(95, { from: gone(95), question: "Old question?" });
    await h.ready();
    h.app.screen.openCard(c.id);
    await h.keys("an answer" + ENTER);
    const topics = new TopicStore(h.state).all();
    expect(topics).toHaveLength(1);
    const { launch } = await startIt(h);
    expect(launch.topic?.join).toBe(topics[0].id);
  });
});

describe("the new pane joins the topic", () => {
  const launchFor = (id: string): Launch => ({
    agent: "claude", args: [], prompt: "brief",
    topic: { title: "Old survey", from: {}, workspace: { id: 2, name: "second" }, cwd: "/w/second", preset: BETA, join: id },
  });

  test("one file, the sessions before marked as left, a closed topic reopened; a reused pane number elsewhere neither refuses nor is pulled in", () => {
    const state = tmpDir();
    try {
      const store = new TopicStore(state);
      const t = store.ensureFor(gone(91), "Old survey", new Date("2026-12-09T08:00:00Z"));
      store.close(t.id, [], new Date("2026-12-09T09:00:00Z"));
      // Another topic's older session once had pane 12; it has a session id.
      const elsewhere = store.ensureFor(gone(12, { session: "older-12", title: "Elsewhere" }), "Elsewhere");
      const elseBefore = readFileSync(join(state, "topics", elsewhere.id + ".json"), "utf8");
      const at = new Date("2026-12-09T10:00:00Z");
      makeLaunchTopic(state, launchFor(t.id), 12, at);
      const all = store.all();
      expect(all).toHaveLength(2);
      const read = store.get(t.id)!;
      expect(read.closed_at).toBeUndefined();
      expect(read.reopened_at).toEqual([at.toISOString()]);
      expect(read.sessions).toHaveLength(2);
      expect(read.sessions[0]).toMatchObject({ pane: 91, left: at.toISOString() });
      expect(read.sessions[1]).toEqual({ pane: 12, headless: null, provider: "claude", session: null, workspace: { id: 2, name: "second" }, cwd: "/w/second", title: null, joined: at.toISOString(), preset: BETA });
      expect(readFileSync(join(state, "topics", elsewhere.id + ".json"), "utf8")).toBe(elseBefore);
    } finally {
      cleanup(state);
    }
  });

  test("a held lock gives up quickly and the caller starts the agent; a malformed join is no topic", () => {
    const state = tmpDir();
    try {
      const t = new TopicStore(state).ensureFor(gone(91), "Old survey");
      writeFileSync(join(state, "topics", ".lock"), "");
      const t0 = performance.now();
      expect(() => makeLaunchTopic(state, launchFor(t.id), 12)).toThrow();
      expect(performance.now() - t0).toBeLessThan(1000);
      const base = { agent: "claude", args: [], prompt: "p" };
      expect(readLaunch(JSON.stringify({ ...base, topic: { ...launchFor(t.id).topic, join: "../x" } })).topic).toBeUndefined();
      expect(readLaunch(JSON.stringify({ ...base, topic: { ...launchFor(t.id).topic, join: 5 } })).topic).toBeUndefined();
    } finally {
      cleanup(state);
    }
  });
});

describe("the topic's open cards become the new session's", () => {
  test("handed to the joined session once the sessions are known; not a card whose session runs, not to another topic's session", async () => {
    const h = harness();
    const store = new TopicStore(h.state);
    const t = store.ensureFor(gone(91), "Old survey", new Date(Date.now() - 7_200_000));
    const mine = h.file(91, { from: gone(91), topic: t.id, question: "Still open?" });
    // A live session's own card, filed into this topic: never handed.
    const alive = h.file(8, { topic: t.id, question: "Live one?" });
    // A gone card in a topic no agent is on: not handed to anyone.
    const lone = store.ensureFor(gone(96), "Lone");
    const loneCard = h.file(96, { from: gone(96), topic: lone.id, question: "Lone question?" });
    // The new pane (7, live in the harness) joined the topic.
    makeLaunchTopic(h.state, { agent: "claude", args: [], prompt: "x", topic: { title: "Old survey", from: {}, workspace: { id: 1, name: "main" }, cwd: "/w/main", join: t.id } }, 7);
    h.app.loadCards(); // the sessions are not known yet: nothing is handed
    expect(h.store.get(mine.id)!.from?.pane).toBe(91);
    await h.ready();
    h.app.loadCards();
    expect(h.store.get(mine.id)!.from).toMatchObject({ pane: 7, session: "s-7" });
    expect(h.store.get(mine.id)!.topic).toBe(t.id);
    expect(h.store.get(alive.id)!.from?.pane).toBe(8);
    expect(h.store.get(loneCard.id)!.from?.pane).toBe(96);
    expect(store.get(t.id)!.sessions.at(-1)).toMatchObject({ pane: 7, session: "s-7" });
    // Your answer now goes to the new session.
    h.app.screen.openCard(mine.id);
    await h.keys("1" + ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.modelCalls).toEqual([]);
  });
});

describe("the tab sees a start within a moment, not at the next tick", () => {
  function startable(h: Harness) {
    h.app.d.stdin = { on() {}, off() {}, isTTY: false } as any;
    (h.app.d as any).corgiBin = "/bin/true";
  }

  test("a topic file written while the tab runs is read at once; the store's lock alone reloads nothing", async () => {
    const h = harness();
    const store = new TopicStore(h.state);
    startable(h);
    h.app.start();
    try {
      await h.ready();
      // The folder is made by the first topic: the tab finds it with its next reload, and watches it from then on.
      const first = store.ensureFor(gone(91), "First survey", new Date(Date.now() - 3_600_000));
      h.app.loadCards();
      await settle();
      let reloads = 0;
      const load = h.app.loadCards.bind(h.app);
      h.app.loadCards = () => (reloads++, load());
      store.ensureFor(gone(93, { session: "old-93", cwd: "/w/other", title: "Second survey" }), "Second survey", new Date(Date.now() - 1_800_000));
      await until("the new topic is listed", () => h.sink.text().includes("Second survey"));
      // A look at the store that changes nothing takes and drops its lock: that is not a change to follow.
      await Bun.sleep(250);
      const settled = reloads;
      store.identify(first.id, gone(91), 0);
      await Bun.sleep(300);
      expect(reloads).toBe(settled);
    } finally {
      (h.app as any).stop();
    }
  });

  test("once the list shows a session started on a topic, it has its identity and the topic's open cards, with no reload asked for", async () => {
    const full = { hidden: "" };
    const h = harness({ threads: [{ pane: 7, title: "Lake drawdown", status: "idle" }, { pane: 9, title: "Lakebed survey", status: "working" }] });
    const store = new TopicStore(h.state);
    const t = store.ensureFor(gone(91), "Old survey", new Date(Date.now() - 3_600_000));
    const card = h.store.file({ created: new Date(Date.now() - 600_000).toISOString(), from: gone(91), topic: t.id, kind: "report", question: "Depth soundings are in the sheet", options: [], pick: null, blocks: "", pictures: [], ships_unless: false, messages: [], turn: "owner" } as any);
    // Pane 9 is not running yet.
    full.hidden = h.corgi.list;
    const list = JSON.parse(full.hidden);
    list.result.panes = list.result.panes.filter((p: any) => p.id !== 9);
    h.corgi.list = JSON.stringify(list);
    await h.ready();
    // The new pane joins the topic; the tab reads the file (as its watch on the folder makes it).
    makeLaunchTopic(h.state, { agent: "claude", args: [], prompt: "x", topic: { title: "Old survey", from: {}, workspace: { id: 2, name: "second" }, cwd: "/w/second", join: t.id } } as Launch, 9, new Date());
    h.app.loadCards();
    await settle();
    expect(store.get(t.id)!.sessions.at(-1)).toMatchObject({ pane: 9, session: null });
    // Corgi now lists the session: nothing else is called.
    h.corgi.list = full.hidden;
    await (h.app as any).refreshList();
    await settle();
    expect(store.get(t.id)!.sessions.at(-1)).toMatchObject({ pane: 9, session: "s-9" });
    expect(h.store.get(card.id)!.from).toMatchObject({ pane: 9, session: "s-9" });
  });
});

describe("words and proposals outlive a change of session", () => {
  test("words kept for a session that ends stay in its topic's input, which then proposes a thread on the topic", async () => {
    const h = harness();
    const t = new TopicStore(h.state).ensureFor(h.asker(8), "Weekly check-in");
    await h.ready();
    await h.keys(ESC);
    h.app.screen.select("thread:pane:8");
    await h.keys("for later");
    await h.keys(ESC);
    // Session 8 ends.
    h.app.onWatch(h.watch([{ pane: 7, title: "Lake drawdown" }]));
    const list = JSON.parse(h.corgi.list);
    list.result.panes = list.result.panes.filter((p: any) => p.id !== 8);
    h.corgi.list = JSON.stringify(list);
    await (h.app as any).refreshList();
    await settle();
    h.app.draw();
    expect(h.sink.text()).toMatch(/Weekly check-in[^\n]*words not sent/);
    expect(h.app.screen.bottom.text).toBe("");
    h.app.screen.select("topic:" + t.id);
    await h.keys(ENTER);
    expect(h.app.view().open?.ui.editor.text).toBe("for later");
    await h.keys(ENTER);
    expect(h.sink.text()).toContain("Start a thread on Weekly check-in");
    expect(h.modelCalls).toEqual([]);
  });

  test("a proposal left on a gone session's card stands down once the card is handed to the session that joined", async () => {
    const h = harness();
    const t = new TopicStore(h.state).ensureFor(gone(91), "Old survey", new Date(Date.now() - 7_200_000));
    const c = h.file(91, { from: gone(91), topic: t.id, question: "Still open?" });
    await h.ready();
    h.app.screen.openCard(c.id);
    await h.keys("hold on" + ENTER);
    expect(h.sink.text()).toContain("Start a thread on Old survey");
    makeLaunchTopic(h.state, { agent: "claude", args: [], prompt: "x", topic: { title: "Old survey", from: {}, workspace: { id: 1, name: "main" }, cwd: "/w/main", join: t.id } }, 7);
    h.app.loadCards();
    h.app.draw();
    expect(h.store.get(c.id)!.from?.pane).toBe(7);
    expect(h.sink.text()).not.toContain("Start a thread on Old survey");
    await h.keys("2" + ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.outboxFiles()).toEqual([]);
    expect(h.modelCalls).toEqual([]);
  });
});
