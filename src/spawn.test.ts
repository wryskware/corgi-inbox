import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, cleanAll, click, ENTER, ESC, harness, PERSON_WORDS, RIGHT, settle, until, type Harness } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import { makeLaunchTopic } from "./spawn";
import { readLaunch, type Launch } from "./send";
import { TopicStore } from "./topics";

afterEach(cleanAll);

const cardFile = (h: Harness, id: string) => readFileSync(join(h.state, "open", id + ".json"));

/** A card from pane 7 with a back-and-forth and a picture. */
function sourceCard(h: Harness) {
  const c = h.file(7, {
    kind: "report",
    question: "The parser notes are done\nI wrote the design in docs/parser.md for a new thread.",
    options: [],
    pick: null,
    pictures: ["/w/main/shots/parser.png"],
  });
  h.store.say(c.id, "thanks, what about the lexer?", { reached: true, wantsReply: true });
  h.store.reply(c.id, { text: "The lexer can wait." }, h.asker(7));
  return h.store.get(c.id)!;
}

/** The tab with `id` open. */
async function openCard(h: Harness, id: string) {
  await h.ready();
  h.app.screen.openCard(id);
  h.app.draw();
}

async function startIt(h: Harness): Promise<{ launch: Launch; tab: string[] }> {
  await h.keys(ENTER);
  await until("the launch", () => h.outboxFiles().length === 1 && h.corgi.writes().length === 1);
  return { launch: readLaunch(readFileSync(h.outboxFiles()[0], "utf8")), tab: h.corgi.writes()[0].args };
}

test("/new in a card proposes a new topic from it: nothing is sent, the card is unchanged, Enter starts it once and comes back", async () => {
  const h = harness();
  const c = sourceCard(h);
  await openCard(h, c.id);
  const before = cardFile(h, c.id);
  await h.keys("/new");
  expect(h.sink.text()).toContain("Enter proposes a new topic from this card on Alpha low");
  await h.keys(ENTER);
  // A new card of yours, open at once, with one proposal; nothing started, nothing sent.
  const proposal = h.app.view().open!.card!;
  expect(proposal.id).not.toBe(c.id);
  expect(proposal.party).toBe("dispatcher");
  expect(h.sink.text()).toContain("Start a new topic in main");
  expect(h.sink.text()).toContain("titled The parser notes are done");
  expect(h.corgi.writes()).toEqual([]);
  expect(h.outboxFiles()).toEqual([]);
  expect(h.app.screen.ui("card:" + c.id).editor.text).toBe("");
  const { launch, tab } = await startIt(h);
  expect(tab[tab.indexOf("--workspace") + 1]).toBe("1");
  expect(tab[tab.indexOf("--cwd") + 1]).toBe("/w/main");
  expect(launch.args).toContain("model-alpha");
  // The brief: what it is, where it came from, then the card in full.
  const p = launch.prompt;
  expect(p).toStartWith("This is a new topic. The user started it");
  const order = ["Where it came from:", "- session: claude, session s-7, pane 7", "- folder: /w/main", "- card: " + c.id,
    "The report:", "I wrote the design in docs/parser.md", "Pictures:", "/w/main/shots/parser.png",
    "[the user,", "thanks, what about the lexer?", "[the session,", "The lexer can wait."];
  const at = order.map(s => p.indexOf(s));
  expect(at.every((x, i) => x >= 0 && (!i || x > at[i - 1]))).toBe(true);
  expect(p).not.toContain("The user's words:");
  expect(p).not.toMatch(PERSON_WORDS);
  // The topic it makes: titled from the card's first line, linked to the card and its topic (made first, as it had none).
  const source = new TopicStore(h.state).all();
  expect(source).toHaveLength(1);
  expect(launch.topic).toMatchObject({ title: "The parser notes are done", from: { card: c.id, topic: source[0].id }, cwd: "/w/main", workspace: { id: 1, name: "main" } });
  expect(launch.topic?.preset?.name).toBe("Alpha low");
  // Back on the source card, which is as it was; nothing went to its agent, and a second Enter starts nothing.
  expect(h.openId()).toBe(c.id);
  expect(cardFile(h, c.id).equals(before)).toBe(true);
  expect(h.store.find(proposal.id)?.where).toBe("resolved");
  expect(h.corgi.messages()).toEqual([]);
  await settle();
  expect(h.corgi.writes()).toHaveLength(1);
});

test("/new with a preset and words: the preset, the words in the brief and the title from their first line", async () => {
  const h = harness();
  const c = sourceCard(h);
  await openCard(h, c.id);
  await h.keys("/new Beta high look at the doc it wrote\nand say what is missing" + ENTER);
  expect(h.sink.text()).toContain("‹ Beta high ›");
  await h.keys(RIGHT); // ← → change the preset on the proposal
  const { launch } = await startIt(h);
  expect(launch.args).toContain("model-gamma");
  expect(launch.topic?.title).toBe("look at the doc it wrote");
  expect(launch.prompt).toContain("The user's words:\nlook at the doc it wrote\nand say what is missing\n");
  expect(launch.prompt.indexOf("The user's words:")).toBeLessThan(launch.prompt.indexOf("The report:"));
});

test("Esc from the proposal goes back to the card, and the proposal stays under You asked", async () => {
  const h = harness();
  const c = sourceCard(h);
  await openCard(h, c.id);
  const before = cardFile(h, c.id);
  await h.keys("/new" + ENTER);
  const proposal = h.openId()!;
  expect(h.sink.text()).toContain("Esc back to the card");
  await h.keys(ESC);
  expect(h.openId()).toBe(c.id);
  expect(h.store.find(proposal)?.where).toBe("open");
  expect(h.corgi.writes()).toEqual([]);
  expect(cardFile(h, c.id).equals(before)).toBe(true);
  await h.keys(ESC);
  expect(h.sink.text()).toContain("You asked");
});

test("other /words go to the agent as typed, and //new sends a literal /new", async () => {
  const h = harness();
  const a = h.file(7, { kind: "report", options: [], pick: null, question: "Done" });
  const b = h.file(8, { kind: "report", options: [], pick: null, question: "Also done" });
  h.corgi.hold = false;
  await openCard(h, a.id);
  await h.keys("/compact now" + ALT_ENTER);
  await until("the first send", () => h.corgi.messages().length === 1);
  expect(h.corgi.messages()[0].stdin).toContain("] On your report \"Done\": /compact now\n");
  h.app.screen.openCard(b.id);
  await h.keys("//new topic please");
  expect(h.sink.text()).toContain('Enter sends "/new topic please" to the agent');
  await h.keys(ENTER);
  await until("the second send", () => h.corgi.messages().length === 2);
  expect(h.corgi.messages()[1].stdin).toContain(": /new topic please\n");
  expect(h.corgi.writes().filter(w => w.args[0] === "tab")).toEqual([]);
  expect(h.outboxFiles()).toEqual([]);
});

test("/new in an open topic starts from its session's last message, and comes back to the topic", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }, { pane: 8, title: "Weekly check-in", workspace: 2 }] });
  const path = join(h.state, "transcript.jsonl");
  writeFileSync(path, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "The gauge data is **in**; a new survey needs its own plan." }] } }));
  const list = JSON.parse(h.corgi.list);
  list.result.panes[1].agent.transcript = path;
  h.corgi.list = JSON.stringify(list);
  await h.ready();
  h.app.screen.select("thread:pane:8");
  await h.keys(ENTER);
  await until("the last message", () => h.sink.text().includes("a new survey needs"));
  await h.keys("/new plan the survey");
  expect(h.sink.text()).toContain("Enter proposes a new topic from this topic's last message");
  expect(h.sink.text()).not.toContain("to Weekly check-in · Enter");
  await h.keys(ENTER);
  expect(h.app.view().open?.card?.party).toBe("dispatcher");
  const { launch, tab } = await startIt(h);
  expect(tab[tab.indexOf("--cwd") + 1]).toBe("/w/second");
  expect(launch.prompt).toContain("from the last message of a session");
  expect(launch.prompt).toContain("- topic: \"Weekly check-in\"");
  expect(launch.prompt).toContain("That session's last message, in full:\n\nThe gauge data is **in**; a new survey needs its own plan.");
  const source = new TopicStore(h.state).all().find(t => t.sessions.some(s => s.pane === 8))!;
  expect(launch.topic).toMatchObject({ title: "plan the survey", from: { topic: source.id } });
  expect(launch.topic?.from.card).toBeUndefined();
  // Back on the topic; nothing was sent to its session.
  expect(h.app.view().open?.topic?.key).toBe("topic:" + source.id);
  expect(h.corgi.messages()).toEqual([]);
});

test("in a topic with no words, the title is 'from' its title; a source with no folder starts nothing and says so", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
  await h.ready();
  h.app.screen.select("thread:pane:7");
  await h.keys(ENTER + "/new" + ENTER);
  const { launch } = await startIt(h);
  expect(launch.topic?.title).toBe("from Lake drawdown");
  // An agent's card whose session is gone and whose asker named no workspace.
  const c = h.file(99, { from: { pane: 99, headless: null, provider: "claude", session: "gone", workspace: null, cwd: "", title: "Old" } } as any);
  h.app.loadCards();
  h.app.screen.openCard(c.id);
  await h.keys("/new" + ENTER);
  expect(h.openId()).toBe(c.id);
  expect(h.sink.text()).toContain("nothing was started");
  expect(h.app.screen.ui("card:" + c.id).editor.text).toBe("/new");
  expect(h.corgi.writes()).toHaveLength(1);
});

test("both topics' histories show the link, and Enter or a click on it opens the other topic", async () => {
  const h = harness({ rows: 60 });
  const topics = new TopicStore(h.state);
  const old = topics.ensureFor(h.asker(7), "Lake drawdown");
  topics.rename(old.id, "Lake survey");
  // Sessions that are not live, so the titles stay as stored.
  const made = topics.spawn(h.asker(20), "Gauge plan", { topic: old.id });
  // A link whose other side is gone is a plain line.
  const orphan = topics.spawn(h.asker(21), "Orphan", { topic: "20200101-nope1" });
  await h.ready();
  h.app.screen.select("thread:pane:7");
  await h.keys(ENTER);
  await until("the history", () => h.sink.text().includes("started a topic: Gauge plan"));
  h.app.screen.reading!.selected = "link:to:" + made.id;
  await h.keys(ENTER);
  expect(h.app.view().open?.topic?.key).toBe("topic:" + made.id);
  await until("the other history", () => h.sink.text().includes("started from Lake survey"));
  const row = h.sink.row("started from Lake survey");
  await h.keys(click(6, row + 1));
  expect(h.app.view().open?.topic?.key).toBe("topic:" + old.id);
  await h.keys(ESC);
  expect(h.app.screen.openKey).toBeNull();
  h.app.screen.select("topic:" + orphan.id);
  await h.keys(ENTER);
  await until("the orphan's history", () => h.sink.text().includes("started from a topic that cannot be found"));
  h.app.screen.reading!.selected = "link:from:" + orphan.id;
  await h.keys(ENTER);
  expect(h.app.view().open?.topic?.title).toBe("Orphan");
  expect(h.corgi.writes()).toEqual([]);
});

test("launch-new makes the topic file with its pane as the session; no topic, no file; a busy store fails fast", () => {
  const state = tmpDir();
  try {
    const launch: Launch = {
      agent: "claude", args: ["--model", "m", "--effort", "high"], prompt: "brief",
      topic: { title: "Gauge plan", from: { topic: "20261209-abcde", card: "20261209-fghij" }, workspace: { id: 1, name: "main" }, cwd: "/w/main",
        preset: { name: "Beta high", agent: "claude", model: "m", effort: "high" } },
    };
    const at = new Date("2026-12-09T10:00:00Z");
    const t = makeLaunchTopic(state, launch, 12, at)!;
    const read = new TopicStore(state).get(t.id)!;
    expect(read).toMatchObject({ title: "Gauge plan", title_by: "auto", created: at.toISOString(), from: launch.topic!.from });
    expect(read.sessions).toEqual([{ pane: 12, headless: null, provider: "claude", session: null, workspace: { id: 1, name: "main" }, cwd: "/w/main", title: null, joined: at.toISOString(), preset: launch.topic!.preset }]);
    expect(makeLaunchTopic(state, { ...launch, topic: undefined }, 13)).toBeNull();
    expect(new TopicStore(state).all()).toHaveLength(1);
    // Someone holds the lock: it gives up within its short wait, and the caller starts the agent all the same.
    writeFileSync(join(state, "topics", ".lock"), "");
    const t0 = performance.now();
    expect(() => makeLaunchTopic(state, launch, 14)).toThrow();
    expect(performance.now() - t0).toBeLessThan(1000);
  } finally {
    cleanup(state);
  }
});

test("the launch file's topic reads back; a malformed one is no topic and the launch still reads", () => {
  const base = { agent: "claude", args: ["--model", "m"], prompt: "p" };
  const topic = { title: "T", from: { card: "20261209-abcde" }, workspace: { id: 2, name: "w" }, cwd: "/w" };
  expect(readLaunch(JSON.stringify({ ...base, topic })).topic).toEqual({ ...topic });
  expect(readLaunch(JSON.stringify({ ...base, topic: { title: 5 } }))).toEqual(base as Launch);
  // A link that is not one is dropped; the topic is still made.
  expect(readLaunch(JSON.stringify({ ...base, topic: { ...topic, from: { card: "../x" } } })).topic?.from).toEqual({});
});

test("a topic file with a malformed link is still a topic, without the link; one without a link reads as before", () => {
  const state = tmpDir();
  try {
    const store = new TopicStore(state);
    const t = store.ensureFor({ pane: 1, headless: null, provider: "claude", session: "s", workspace: null, cwd: "/w", title: "A" }, "A");
    const file = join(state, "topics", t.id + ".json");
    expect(store.get(t.id)).toEqual(t);
    for (const from of [{ topic: 5 }, "x", { card: "a/b" }, {}, []]) {
      writeFileSync(file, JSON.stringify({ ...t, from }));
      const read = store.get(t.id);
      expect(read).toEqual(t);
    }
  } finally {
    cleanup(state);
  }
});

test("a topic started from a card learns its session when the tab next reloads, while the start is fresh", async () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const h = harness({ now: () => now, threads: [{ pane: 7, title: "Lake drawdown" }, { pane: 8, title: "Weekly check-in" }, { pane: 9, title: "Search index" }] });
  const store = new TopicStore(h.state);
  const launch: Launch = { agent: "claude", args: [], prompt: "x", topic: { title: "Parser design", from: {}, workspace: { id: 1, name: "main" }, cwd: "/w/main" } };
  // Started a minute ago in pane 7: the session seen there is its own.
  const fresh = makeLaunchTopic(h.state, launch, 7, new Date(now - 60_000))!;
  // Started an hour ago in pane 8 and never seen: the pane may be another session's by now.
  const old = makeLaunchTopic(h.state, launch, 8, new Date(now - 3_600_000))!;
  // Pane 9's session is on a topic of its own already: a fresh pane-only entry there is not it.
  const known = store.ensureFor(h.asker(9), "Search index", new Date(now - 7_200_000));
  const other = makeLaunchTopic(h.state, launch, 9, new Date(now - 30_000))!;
  await h.ready();
  h.app.loadCards();
  expect(store.get(fresh.id)?.sessions).toMatchObject([{ pane: 7, session: "s-7", provider: "claude" }]);
  expect(store.get(old.id)?.sessions).toMatchObject([{ pane: 8, session: null }]);
  expect(store.get(other.id)?.sessions).toMatchObject([{ pane: 9, session: null }]);
  expect(store.get(known.id)?.sessions).toMatchObject([{ pane: 9, session: "s-9" }]);
  // Seeing a session is not a filing: nothing was closed or reopened, and the title is still automatic
  // (so the session's own title has taken over, as for any topic you have not named).
  expect(store.get(fresh.id)).toMatchObject({ title: "Lake drawdown", title_by: "auto" });
  expect(store.get(fresh.id)?.closed_at).toBeUndefined();
  expect(store.get(fresh.id)?.reopened_at).toBeUndefined();
});
