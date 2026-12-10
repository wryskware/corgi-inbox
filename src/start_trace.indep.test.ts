// Independent tests of START-TRACE (a start leaves a trace in the list), from its spec, not from the code:
// - a start that `corgi tab new` answers with "pane N (...)" leaves a "you started" line for pane N, with the
//   first line of your words, else the new topic's title, else (a plain thread) the first line of its text;
// - it is the thread's row, outside the working fold (which does not count it), and Enter on it opens its topic;
// - before the pane is listed it waits (no crash, not "thread gone", one row for the topic, not "no agent on it"),
//   up to TRACE_UNSTARTED_MS from the start;
// - it ends like a sent trace: the thread's first card, stopping after it was seen working, the pane going after
//   it had appeared; a send to the thread replaces it with a "you sent" trace;
// - a `tab new` answer that names no pane starts as before and leaves no trace.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi whose `tab new` answer the test
// sets, a real CardStore and TopicStore in temporary folders, a clock the test moves. The new pane's own work
// (`makeLaunchTopic`) is called directly, as spawn.indep.test.ts does. Words, not columns, are matched.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanAll, DOWN, ENTER, ESC, harness, ok, settle, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import type { Asker } from "./cards";
import { readLaunch, type Launch } from "./send";
import { TRACE_UNSTARTED_MS } from "./sent";
import { makeLaunchTopic } from "./spawn";
import { TopicStore } from "./topics";

afterEach(cleanAll);

// A clock near the real one, on a minute: the card store and the topic lock use the real time.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const NEW_PANE = 30;
const NEW_KEY = `thread:pane:${NEW_PANE}`;

/** Pane 8 is in the second workspace; a start from its card opens the new pane there. */
const THREADS: LiveThread[] = [
  { pane: 7, title: "Lake drawdown" },
  { pane: 8, title: "Weekly check-in", workspace: 2 },
];

type Clock = { now: number };

function setup(tabNewSays = `pane ${NEW_PANE} (tab 31, workspace 2)\n`) {
  const clock: Clock = { now: T0 };
  const h = harness({ now: () => clock.now, threads: THREADS });
  h.corgi.hold = false;
  h.corgi.answer = args => (args[0] === "tab" ? ok(tabNewSays) : ok("ok\n"));
  return { h, clock };
}

const tabNews = (h: Harness) => h.corgi.writes().filter(w => w.args[0] === "tab");
const lines = (h: Harness) => h.sink.lines.map(l => l ?? "");
const startedRow = (h: Harness) => h.sink.row("you started");
/** The nearest non-blank line above row `i`. */
const above = (h: Harness, i: number) => {
  for (let j = i - 1; j >= 0; j--) if (lines(h)[j].trim()) return lines(h)[j];
  return "";
};
/** Rows of the list that name `title`, leaving out the trace's own line and the status line's quoted mention. */
const rowsNaming = (h: Harness, title: string) =>
  lines(h).filter(l => l.includes(title) && !l.includes("you started") && !l.includes(`"${title}`));

async function redraw(h: Harness) {
  await settle();
  h.app.draw();
}

/** Corgi's list and watch now hold `extra` beside the first threads (pane 30 is in the second workspace). */
async function corgiShows(h: Harness, extra: LiveThread[], base: LiveThread[] = THREADS) {
  const list = JSON.parse(h.corgi.list);
  list.result.panes = list.result.panes.filter((p: { id: number }) => base.some(t => t.pane === p.id));
  for (const t of extra)
    list.result.panes.push({ id: t.pane, tab: t.pane + 1, workspace: 2, cwd: "/w/second", dormant: false, agent: { provider: "claude", session: `s-${t.pane}` } });
  h.corgi.list = JSON.stringify(list);
  h.app.onWatch(h.watch([...base, ...extra]));
  await (h.app as any).refreshList();
  h.app.loadCards();
  await redraw(h);
}

/** From a report of pane 8: `/new WORDS`, Enter on the proposal starts it; back on the report, Enter marks it
 * seen, and the list shows. Returns the launch the new pane would read. */
async function startFromReport(h: Harness, question: string, words: string): Promise<Launch> {
  const c = h.file(8, { kind: "report", question, options: [], pick: null });
  await h.ready();
  h.app.screen.openCard(c.id);
  h.app.draw();
  await h.keys(`/new${words ? " " + words : ""}` + ENTER);
  expect(h.openId()).not.toBe(c.id);
  await h.keys(ENTER);
  await until("the start", () => tabNews(h).length === 1 && h.outboxFiles().length === 1);
  const launch = readLaunch(readFileSync(h.outboxFiles()[0], "utf8"));
  // The source card closes as seen, so its words are not in the list beside the start.
  if (h.openId() === c.id) await h.keys(ENTER);
  expect(h.where(c.id)).toBe("resolved");
  for (let i = 0; i < 3 && h.app.view().open; i++) await h.keys(ESC);
  expect(h.app.view().open).toBeNull();
  await redraw(h);
  return launch;
}

/** The new pane makes its topic file now, as `whistle launch-new` does; its id. */
function paneMakesTopic(h: Harness, launch: Launch, clock: Clock): string {
  const made = makeLaunchTopic(h.state, launch, NEW_PANE, new Date(clock.now));
  expect(made).not.toBeNull();
  return made!.id;
}

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

function newPaneAsker(): Asker {
  return { pane: NEW_PANE, headless: null, provider: "claude", session: `s-${NEW_PANE}`, workspace: { id: 2, name: "second" }, cwd: "/w/second", title: "pane 30" };
}

describe("a started topic leaves a trace", () => {
  test("while it works: one 'you started' row with your words' first line under its working header, outside the working fold; Enter on it opens its topic; it ends when the thread stops", async () => {
    const { h, clock } = setup();
    const title = "plan the gauge work";
    const launch = await startFromReport(h, "The survey notes are done.", title);
    expect(launch.topic?.title).toBe(title);
    const topicId = paneMakesTopic(h, launch, clock);

    clock.now = T0 + 20_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude", status: "working" }], [
      { pane: 7, title: "Lake drawdown", status: "working" },
      THREADS[1],
    ]);
    const at = startedRow(h);
    expect(at).toBeGreaterThan(-1);
    expect(lines(h)[at]).toContain(title);
    expect(lines(h).filter(l => l.includes("you started"))).toHaveLength(1);
    expect(h.sink.text()).not.toContain("you sent");
    // Its header is the thread's (an automatic title gives way to the session's own once it is listed): it works.
    expect(above(h, at)).toContain("working");
    // Pane 7 works too: the fold counts it alone.
    expect(h.sink.text()).toContain("1 working");
    expect(h.sink.text()).not.toContain("2 working");

    await walkTo(h, NEW_KEY);
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toBe("topic:" + topicId);
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();

    // It stops after it was seen working: the trace ends and the session folds away as any idle one.
    clock.now = T0 + 180_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude" }]);
    expect(h.sink.text()).not.toContain("you started");
  });

  test("before the pane is listed: a row with the topic's title when no words were given, never 'thread gone', one row for the topic even once its file exists; it waits for the pane", async () => {
    const { h, clock } = setup();
    const title = "Parser notes are in docs/parser.md";
    const launch = await startFromReport(h, title + "\nmore below", "");
    expect(launch.topic?.title).toBe(title);

    // A Corgi reload that does not list the pane yet: nothing crashes and the start shows.
    await corgiShows(h, []);
    let at = startedRow(h);
    expect(at).toBeGreaterThan(-1);
    expect(lines(h)[at]).toContain(title);
    expect(above(h, at)).toContain(title);
    expect(h.sink.text()).not.toContain("thread gone");

    // The new pane has made its topic file; Corgi still does not list the pane.
    paneMakesTopic(h, launch, clock);
    clock.now = T0 + TRACE_UNSTARTED_MS / 2;
    await corgiShows(h, []);
    at = startedRow(h);
    expect(at).toBeGreaterThan(-1);
    expect(lines(h)[at]).toContain(title);
    expect(rowsNaming(h, title)).toHaveLength(1);
    expect(h.sink.text()).not.toContain("thread gone");
    expect(h.sink.text()).not.toContain("no agent on it");

    // The pane shows, idle and not yet seen working: the start still shows.
    clock.now = T0 + TRACE_UNSTARTED_MS - 5_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude" }]);
    expect(startedRow(h)).toBeGreaterThan(-1);
    expect(h.sink.text()).not.toContain("thread gone");
  });

  test("before the pane is listed, the start belongs to the new pane's topic, not an older one that still names the reused pane", async () => {
    const { h, clock } = setup();
    // An earlier session in pane 30 ended without being marked as left.
    new TopicStore(h.state).spawn(newPaneAsker(), "the old weir topic", {}, undefined, new Date(T0 - 86_400_000));
    const title = "plan the gauge work";
    const launch = await startFromReport(h, "The survey notes are done.", title);
    const topicId = paneMakesTopic(h, launch, clock);
    await corgiShows(h, []);
    const at = startedRow(h);
    expect(at).toBeGreaterThan(-1);
    expect(above(h, at)).toContain(title);
    expect(above(h, at)).not.toContain("the old weir topic");
    await walkTo(h, NEW_KEY);
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toBe("topic:" + topicId);
  });

  test("a start whose pane is never seen working ends once TRACE_UNSTARTED_MS has passed; its topic then has its ordinary home row", async () => {
    const { h, clock } = setup();
    const title = "plan the weir survey";
    const launch = await startFromReport(h, "The survey notes are done.", title);
    paneMakesTopic(h, launch, clock);
    await corgiShows(h, []);
    expect(startedRow(h)).toBeGreaterThan(-1);

    clock.now = T0 + TRACE_UNSTARTED_MS + 1_000;
    await corgiShows(h, []);
    expect(h.sink.text()).not.toContain("you started");
    expect(rowsNaming(h, title)).toHaveLength(1);
  });

  test("its first card ends it, and the card shows in its place", async () => {
    const { h, clock } = setup();
    const launch = await startFromReport(h, "The survey notes are done.", "plan the gauge work");
    paneMakesTopic(h, launch, clock);
    clock.now = T0 + 30_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude", status: "working" }]);
    expect(startedRow(h)).toBeGreaterThan(-1);

    h.file(NEW_PANE, { from: newPaneAsker(), question: "Which gauge comes first?" });
    h.app.loadCards();
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude", status: "working" }]);
    for (let i = 0; i < 3 && h.app.view().open; i++) await h.keys(ESC);
    await redraw(h);
    expect(h.sink.text()).not.toContain("you started");
    expect(h.sink.text()).toContain("Which gauge comes first?");
  });

  test("it ends when the pane goes after it had appeared, though a minute has not passed", async () => {
    const { h, clock } = setup();
    await startFromReport(h, "The survey notes are done.", "plan the gauge work");
    clock.now = T0 + 5_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude" }]);
    expect(startedRow(h)).toBeGreaterThan(-1);

    clock.now = T0 + 10_000;
    await corgiShows(h, []);
    expect(h.sink.text()).not.toContain("you started");
    expect(h.sink.text()).not.toContain("thread gone");
  });

  test("words sent from its topic's input replace it with a 'you sent' trace", async () => {
    const { h, clock } = setup();
    const launch = await startFromReport(h, "The survey notes are done.", "plan the gauge work");
    paneMakesTopic(h, launch, clock);
    clock.now = T0 + 30_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude", status: "working" }]);
    expect(startedRow(h)).toBeGreaterThan(-1);

    await walkTo(h, NEW_KEY);
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toStartWith("topic:");
    await h.keys("check the north weir first" + ENTER);
    await until("the words sent", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toContain(String(NEW_PANE));
    for (let i = 0; i < 3 && h.app.view().open; i++) await h.keys(ESC);
    await redraw(h);
    const sent = h.sink.row("you sent");
    expect(sent).toBeGreaterThan(-1);
    expect(lines(h)[sent]).toContain("check the north weir first");
    expect(h.sink.text()).not.toContain("you started");
  });
});

describe("a plain new thread from the bottom line", () => {
  test("shows 'you started' with the first line of its text, before and after its pane is listed", async () => {
    const { h, clock } = setup();
    await h.ready();
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    h.app.screen.select("thread:pane:8");
    h.app.draw();
    await h.keys("/new write the parser" + ENTER);
    await h.keys(ENTER);
    await until("the start", () => tabNews(h).length === 1 && h.outboxFiles().length === 1);
    expect(readLaunch(readFileSync(h.outboxFiles()[0], "utf8")).topic).toBeUndefined();
    for (let i = 0; i < 3 && h.app.view().open; i++) await h.keys(ESC);

    await corgiShows(h, []);
    let at = startedRow(h);
    expect(at).toBeGreaterThan(-1);
    expect(lines(h)[at]).toContain("write the parser");
    expect(above(h, at)).toContain("write the parser");
    expect(h.sink.text()).not.toContain("thread gone");

    clock.now = T0 + 20_000;
    await corgiShows(h, [{ pane: NEW_PANE, title: "claude", status: "working" }]);
    at = startedRow(h);
    expect(at).toBeGreaterThan(-1);
    expect(lines(h)[at]).toContain("write the parser");
    expect(h.sink.text()).not.toMatch(/\b1 working/);
  });
});

describe("what does not change", () => {
  test("a start whose tab new output names no pane starts as before and leaves no trace", async () => {
    const { h } = setup("opened\n");
    const launch = await startFromReport(h, "The survey notes are done.", "plan the gauge work");
    expect(launch.topic?.title).toBe("plan the gauge work");
    expect(tabNews(h)).toHaveLength(1);
    await corgiShows(h, []);
    expect(h.sink.text()).not.toContain("you started");
    expect(h.sink.text()).not.toContain("thread gone");
    // The proposal closed as started: nothing of yours waits open.
    expect(h.store.open().filter(c => c.origin === "owner")).toEqual([]);
  });
});
