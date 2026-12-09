// Independent tests of the working indicator (the spinner, the "sent" trace a
// send leaves when it closes its card, and the live state of a card kept open
// on its thread). Expectations come from the requirements, not the code:
// - the spinner is one glyph of ⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏, a pure function of the App's
//   clock, advancing one glyph every 150 ms;
// - Enter that sends and closes a card (an answer that resolves, or a card
//   typed on a thread's row) leaves the thread listed with one line saying the
//   words were sent, with their first words, even while Corgi reports it
//   working; the "N working" fold does not count it again;
// - the trace's thread shows the spinner, "working" and the time since the
//   send while it works, "not started yet" before it has been seen working;
// - the trace ends when a card of the thread becomes your turn, when the
//   thread stops after being seen working, when it is gone, or 60 s after the
//   send if never seen working; a failed send leaves none; a restart forgets;
// - the trace line is the thread's row (Enter opens its card, Tab focuses its thread);
// - a card kept open on its thread shows the thread's live state;
// - the dispatcher looking shows the spinner beside "looking";
// - `inFlight()` follows all of these; nothing here sends anything.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording
// Corgi, a hand-answered model, a real CardStore in a temporary folder, a fixed
// clock the test moves.
import { afterEach, describe, expect, test } from "bun:test";
import { ALT_ENTER, CTRL_J, DOWN, ENTER, ESC, UP, click, cleanAll, harness, refused, settle, until, type Harness, type LiveThread } from "../test/indep_harness";

afterEach(cleanAll);

const FRAMES = [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"];
const T0 = Date.parse("2026-12-09T12:00:00Z");
const LAKE = "Lake drawdown",
  WEEKLY = "Weekly check-in",
  OTHER = "Survey worker";

/** Three threads: 7 and 8 idle, 9 working (so "1 working" is there before any send). */
const three = (over: Record<number, Partial<LiveThread> | null> = {}): LiveThread[] =>
  [
    { pane: 7, title: LAKE },
    { pane: 8, title: WEEKLY },
    { pane: 9, title: OTHER, status: "working" },
  ]
    .filter(t => over[t.pane] !== null)
    .map(t => ({ ...t, ...(over[t.pane] ?? {}) }));

/** A harness on a clock the test moves. */
function clocked(o: { threads?: LiveThread[] } = {}) {
  const clock = { now: T0 };
  const h = harness({ now: () => clock.now, threads: o.threads ?? three() });
  h.corgi.hold = false;
  return { h, clock };
}

/** Tells the App what Corgi reports now, and redraws. */
async function report(h: Harness, ts: LiveThread[]) {
  h.app.onWatch(h.watch(ts));
  await settle();
  h.app.draw();
}

const line = (h: Harness, needle: string) => {
  const r = h.sink.row(needle);
  return r < 0 ? null : h.sink.lines[r];
};
const glyphIn = (s: string | null) => [...(s ?? "")].find(ch => FRAMES.includes(ch)) ?? null;
const countRows = (h: Harness, needle: string) => h.sink.lines.filter(l => (l ?? "").includes(needle)).length;
/** The rows of the open card's box. */
function box(h: Harness): string[] {
  const top = h.sink.lines.findIndex(l => (l ?? "").includes("┌"));
  const bottom = h.sink.lines.findIndex((l, i) => i > top && (l ?? "").includes("└"));
  return top < 0 || bottom < 0 ? [] : h.sink.lines.slice(top, bottom + 1);
}
/** The trace's line: the row holding the sent words. It says they were sent. */
function traceLine(h: Harness, words: string): string | null {
  const l = line(h, words);
  return l && /\bsent\b/i.test(l) ? l : null;
}

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 20 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 20 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

/** Files a card from pane 7, starts the App (the card opens), types `words` and presses Enter: sent and resolved. */
async function answerOnLake(h: Harness, words: string) {
  const c = h.file(7, { question: "Which gauge for the drawdown?" });
  await h.ready();
  expect(h.openId()).toBe(c.id);
  await h.keys(words);
  await h.keys(ENTER);
  await until("the answer sent", () => h.corgi.messages().length === 1);
  h.app.draw();
  expect(h.where(c.id)).toBe("resolved");
  return c;
}

describe("the sent trace", () => {
  test("an answer that resolves leaves the thread listed with its first words; not started yet, then working with the spinner and the time, never counted in the working fold; it ends when the thread stops", async () => {
    const { h, clock } = clocked();
    await answerOnLake(h, "Use the north gauge" + CTRL_J + "and log it hourly");
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    const head = () => line(h, LAKE);
    expect(head()).toContain("not started yet");
    expect(glyphIn(head())).toBeNull();

    // Corgi reports it working two minutes later: it stays listed, once, and the working fold counts only the other thread.
    clock.now = T0 + 120_000;
    await report(h, three({ 7: { status: "working" } }));
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    expect(countRows(h, LAKE)).toBe(1);
    expect(head()).toMatch(/working 2m/);
    expect(glyphIn(head())).not.toBeNull();
    expect(head()).not.toContain("not started yet");
    expect(h.sink.text()).toContain("1 working");
    expect(h.sink.text()).not.toContain("2 working");

    // Still working five minutes on: a trace seen working is not ended by the clock.
    clock.now = T0 + 300_000;
    h.app.draw();
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    expect(head()).toMatch(/working 5m/);

    // It stops after having been seen working: the trace is gone and the thread folds with the idle ones.
    await report(h, three());
    expect(line(h, "Use the north gauge")).toBeNull();
    expect(line(h, LAKE)).toBeNull();
    expect(h.sink.text()).toContain("2 idle or asleep");
    // Nothing was sent but the answer.
    expect(h.corgi.writes().map(c => c.args)).toEqual([["message", "7", "--stdin"]]);
  });

  test("a card typed on an idle thread's row and sent with Enter leaves a trace that keeps the thread listed while it works", async () => {
    const { h, clock } = clocked();
    await h.ready();
    await walkTo(h, "fold:quiet");
    await h.keys(ENTER); // list the idle threads
    await walkTo(h, "thread:pane:8");
    await h.keys("please rerun the survey tonight");
    await h.keys(ENTER);
    await until("the card's words sent", () => h.corgi.messages().length === 1);
    h.app.draw();
    expect(h.corgi.messages()[0].args).toEqual(["message", "8", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toContain("please rerun the survey tonight");
    expect(traceLine(h, "please rerun the survey")).not.toBeNull();

    clock.now = T0 + 30_000;
    await report(h, three({ 8: { status: "working" } }));
    expect(traceLine(h, "please rerun the survey")).not.toBeNull();
    expect(countRows(h, WEEKLY)).toBe(1);
    expect(glyphIn(line(h, WEEKLY))).not.toBeNull();
    expect(h.sink.text()).toContain("1 working");
    expect(h.sink.text()).not.toContain("2 working");
  });

  test("never seen working: still there at 59 s, gone at 61 s; nothing is sent when it ends", async () => {
    const { h, clock } = clocked();
    await answerOnLake(h, "Use the north gauge");
    clock.now = T0 + 59_000;
    h.app.draw();
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    expect(line(h, LAKE)).toContain("not started yet");
    clock.now = T0 + 61_000;
    h.app.draw();
    expect(line(h, "Use the north gauge")).toBeNull();
    expect(h.corgi.writes()).toHaveLength(1);
  });

  test("the thread gone ends the trace", async () => {
    const { h, clock } = clocked();
    await answerOnLake(h, "Use the north gauge");
    clock.now = T0 + 10_000;
    await report(h, three({ 7: { status: "working" } }));
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    await report(h, three({ 7: null }));
    expect(line(h, "Use the north gauge")).toBeNull();
  });

  test("a reply from the thread on the card ends the trace", async () => {
    const { h, clock } = clocked();
    const c = await answerOnLake(h, "Use the north gauge");
    clock.now = T0 + 5_000;
    await report(h, three({ 7: { status: "working" } }));
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    h.store.reply(c.id, { text: "The north gauge reads 3.2 m; go on?" }, h.asker(7));
    h.app.loadCards();
    h.app.draw();
    expect(line(h, "Use the north gauge")).toBeNull();
  });

  test("a card already your turn at the send does not end the trace; a new card from the thread does", async () => {
    const { h, clock } = clocked();
    const waiting = h.file(7, { question: "Which spillway first?", priority: "low" }); // ranks after the card answered below
    await answerOnLake(h, "Use the north gauge");
    expect(h.where(waiting.id)).toBe("open");
    clock.now = T0 + 5_000;
    await report(h, three({ 7: { status: "working" } }));
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();

    h.file(7, { question: "Shall I lower the outflow now?" });
    h.app.loadCards();
    h.app.draw();
    expect(line(h, "Use the north gauge")).toBeNull();
  });

  test("a send that fails leaves no trace, and nothing is in flight after it", async () => {
    const { h } = clocked();
    h.corgi.answer = args => (args[0] === "message" ? refused("AgentBlocked") : { code: 0, stdout: "ok\n", stderr: "" });
    const c = h.file(7, { question: "Which gauge for the drawdown?" });
    await h.ready();
    await h.keys("Use the north gauge");
    await h.keys(ENTER);
    await until("the refused send", () => h.corgi.messages().length === 1);
    h.app.draw();
    expect(h.where(c.id)).toBe("open");
    expect(h.sink.lines.some(l => /\bsent\b/i.test(l ?? "") && (l ?? "").includes("Use the north gauge") && !(l ?? "").includes("│"))).toBe(false);
    expect(h.app.inFlight()).toBe(false);
  });

  test("traces are in memory: a second App on the same state folder shows none", async () => {
    const { h } = clocked();
    await answerOnLake(h, "Use the north gauge");
    expect(traceLine(h, "Use the north gauge")).not.toBeNull();
    const again = harness({ now: () => T0 + 1_000, state: h.state, threads: three() });
    again.corgi.hold = false;
    await again.ready();
    expect(again.sink.row("Use the north gauge")).toBe(-1);
    expect(again.app.inFlight()).toBe(false);
  });

  test("the trace line stands for its thread: Enter opens its topic and sends nothing; Tab goes to the thread", async () => {
    const { h } = clocked();
    await answerOnLake(h, "Use the north gauge");
    await walkTo(h, "thread:pane:7");
    expect(traceLine(h, "Use the north gauge")).toContain("▌"); // the selection is drawn on the trace line
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toMatch(/^topic:/); // was a new card to the thread, before topics
    expect(h.app.view().open?.topic?.lead?.key).toBe("pane:7");
    expect(h.corgi.writes()).toHaveLength(1);
    await h.keys("\t");
    await until("the focus", () => h.corgi.writes().length === 2);
    expect(h.corgi.writes()[1].args).toEqual(["focus", "7", "--viewer", "42"]);
    expect(h.corgi.messages()).toHaveLength(1);

    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys("and the south one too");
    expect(h.app.view().open).not.toBeNull();
    expect(h.app.view().open!.thread?.key).toBe("pane:7");
    await h.keys(ENTER);
    await until("the new card's words", () => h.corgi.messages().length === 2);
    expect(h.corgi.messages()[1].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[1].stdin).toContain("and the south one too");
  });
});

describe("the spinner", () => {
  test("is one of the ten glyphs, the same at the same clock, and the next one 150 ms later", async () => {
    const { h, clock } = clocked();
    await answerOnLake(h, "Use the north gauge");
    clock.now = T0 + 120_000 + 75; // mid-frame, wherever the frames are anchored
    await report(h, three({ 7: { status: "working" } }));
    const first = h.sink.text();
    const g = glyphIn(line(h, LAKE));
    expect(g).not.toBeNull();
    h.app.draw();
    h.app.draw();
    expect(h.sink.text()).toBe(first);
    for (let step = 1; step <= FRAMES.length; step++) {
      clock.now += 150;
      h.app.draw();
      expect(glyphIn(line(h, LAKE))).toBe(FRAMES[(FRAMES.indexOf(g!) + step) % FRAMES.length]);
    }
  });
});

describe("a card kept open on its thread", () => {
  test("its row and the open card show the thread's live state: not started yet, working with the spinner, needs input, thread gone", async () => {
    const { h, clock } = clocked();
    const c = h.file(7, { question: "Which gauge for the drawdown?" });
    await h.ready();
    await h.keys("try the east gauge first");
    await h.keys(ALT_ENTER);
    await until("the kept-open send", () => h.corgi.messages().length === 1);
    h.app.draw();
    expect(h.openId()).toBe(c.id);
    expect(h.where(c.id)).toBe("open");

    const states: [string, LiveThread[] | null, (s: string) => void][] = [
      ["not started yet", null, s => expect(s).toContain("not started yet")],
      [
        "working",
        three({ 7: { status: "working" } }),
        s => {
          expect(s).toMatch(/working/);
          expect(glyphIn(s)).not.toBeNull();
        },
      ],
      ["needs input", three({ 7: { section: "needs_input", needs_input: true } }), s => expect(s).toContain("needs input")],
      ["thread gone", three({ 7: null }), s => expect(s).toContain("thread gone")],
    ];
    for (const [, ts, check] of states) {
      clock.now += 20_000;
      if (ts) await report(h, ts);
      else h.app.draw();
      // The open card: the state is inside its box, below the question.
      expect(h.openId()).toBe(c.id);
      const b = box(h);
      const q = b.findIndex(l => l.includes("Which gauge for the drawdown?"));
      expect(q).toBeGreaterThanOrEqual(0);
      check(b.slice(q + 1).join("\n"));
      // Its row in the list.
      await h.keys(ESC);
      expect(h.openId()).toBeNull();
      check(line(h, "Which gauge for the drawdown?") ?? "");
      await walkTo(h, `card:${c.id}`);
      await h.keys(ENTER);
    }
    expect(h.corgi.messages()).toHaveLength(1);
  });
});

describe("the dispatcher looking", () => {
  test("the card's open box and its row show the spinner beside looking, while the call is pending", async () => {
    const { h } = clocked();
    await h.ready();
    await h.keys("where is the north gauge log");
    await h.keys(ENTER);
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    h.app.draw();
    const looking = (rows: string[]) => rows.find(l => /looking/.test(l)) ?? null;
    expect(glyphIn(looking(box(h)))).not.toBeNull();
    expect(h.app.inFlight()).toBe(true);

    // Open another card with a click (Esc would cancel the call): the asked card is a row in the list.
    h.file(8, { question: "Which week for the check-in?" });
    h.app.loadCards();
    h.app.draw();
    await h.keys(click(10, h.sink.row("Which week for the check-in?") + 1));
    const row = line(h, "where is the north gauge log");
    expect(row).not.toBeNull();
    expect(row).toMatch(/looking/);
    expect(glyphIn(row)).not.toBeNull();
    expect(h.app.inFlight()).toBe(true);

    // The call answers: no spinner on the row, and nothing in flight.
    h.modelCalls[0].resolve({ say: "It is in the shared folder.", proposals: [] });
    await until("the dispatcher's answer on the card", () => h.store.open().some(x => x.messages.some(m => m.from === "dispatcher")));
    h.app.draw();
    expect(glyphIn(line(h, "where is the north gauge log"))).toBeNull();
    expect(h.app.inFlight()).toBe(false);
    expect(h.corgi.messages()).toEqual([]);
  });
});

describe("inFlight", () => {
  test("false at rest; true while a send is in flight; true while a kept-open card's thread works; true while a trace shows; false again after each", async () => {
    const clock = { now: T0 };
    const h = harness({ now: () => clock.now, threads: three() });
    const c = h.file(7, { question: "Which gauge for the drawdown?" });
    h.file(8, { question: "Which week for the check-in?" });
    await h.ready();
    expect(h.app.inFlight()).toBe(false);

    // A held send, kept open: in flight until Corgi answers.
    expect(h.openId()).toBe(c.id);
    await h.keys("try the east gauge first");
    await h.keys(ALT_ENTER);
    expect(h.corgi.held).toHaveLength(1);
    expect(h.app.inFlight()).toBe(true);
    h.corgi.held[0].resolve({ code: 0, stdout: "messaged\n", stderr: "" });
    await settle(6);
    expect(h.where(c.id)).toBe("open");
    expect(h.app.inFlight()).toBe(false); // its thread is idle, and no card closed

    // The kept-open card's thread works, then stops.
    await report(h, three({ 7: { status: "working" } }));
    expect(h.app.inFlight()).toBe(true);
    await report(h, three());
    expect(h.app.inFlight()).toBe(false);

    // A trace: an answer on pane 8's card that resolves it.
    h.corgi.hold = false;
    await h.keys(ESC);
    await walkTo(h, `card:${h.store.open().find(x => x.from?.pane === 8)!.id}`);
    await h.keys(ENTER);
    await h.keys("the second week");
    await h.keys(ENTER);
    await until("the answer", () => h.corgi.messages().length === 2);
    h.app.draw();
    expect(traceLine(h, "the second week")).not.toBeNull();
    expect(h.app.inFlight()).toBe(true);
    clock.now = T0 + 61_000;
    h.app.draw();
    expect(line(h, "the second week")).toBeNull();
    expect(h.app.inFlight()).toBe(false);
  });
});
