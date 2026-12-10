// Mechanism tests for THREADS: the spinner, sent traces and pinned threads, through the real App.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, ENTER, harness, ok, settle } from "../test/indep_harness";
import { Pins, readPins } from "./pins";
import { readLaunch } from "./send";
import { makeLaunchTopic } from "./spawn";
import { TRACE_UNSTARTED_MS } from "./sent";
import { spinFrame, SPIN_FRAMES } from "./tui/spinner";

afterEach(cleanAll);

const T0 = Date.parse("2026-06-01T12:00:00Z");
const CTRL_P = "\x10";

describe("spinner", () => {
  test("its frame is a function of the clock alone", () => {
    expect(spinFrame(T0)).toBe(spinFrame(T0));
    expect(spinFrame(0)).toBe(SPIN_FRAMES[0]);
    expect(spinFrame(150)).toBe(SPIN_FRAMES[1]);
    expect(spinFrame(150 * 10)).toBe(SPIN_FRAMES[0]);
  });
});

describe("a send that closes its card", () => {
  test("leaves a sent trace that shows the thread working, outside the working fold, until it stops", async () => {
    let now = T0;
    const h = harness({ now: () => now });
    h.corgi.hold = false;
    const c = h.file(7);
    await h.ready();
    h.app.screen.openCard(c.id);
    await h.keys("1");
    await h.keys(ENTER);
    expect(h.where(c.id)).toBe("resolved");
    let text = h.sink.text();
    expect(text).toContain("you sent");
    expect(text).toContain("A: the first way");
    expect(text).toContain("not started yet");

    // Corgi reports it working: the header shows the spinner and how long since the send; no fold counts it.
    now = T0 + 120_000;
    h.app.onWatch(h.watch([{ pane: 7, title: "Lake drawdown", status: "working" }, { pane: 8, title: "Weekly check-in", status: "working" }]));
    await settle();
    h.app.draw();
    text = h.sink.text();
    const head = h.sink.lines[h.sink.row("Lake drawdown")];
    expect(head).toContain(`${spinFrame(now)} working 2m`);
    expect(text).toContain("1 working");
    expect(text).not.toContain("2 working");
    expect(h.app.inFlight()).toBe(true);

    // It stops after having been seen working: the trace ends.
    h.app.onWatch(h.watch());
    await settle();
    h.app.draw();
    expect(h.sink.text()).not.toContain("you sent");
  });

  test("a trace never seen working ends after a minute", async () => {
    let now = T0;
    const h = harness({ now: () => now });
    h.corgi.hold = false;
    const c = h.file(7);
    await h.ready();
    h.app.screen.openCard(c.id);
    await h.keys("1");
    await h.keys(ENTER);
    expect(h.sink.text()).toContain("you sent");
    now = T0 + 61_000;
    h.app.draw();
    expect(h.sink.text()).not.toContain("you sent");
  });

  test("a failed send leaves no trace", async () => {
    const h = harness({ now: () => T0 });
    h.corgi.hold = false;
    h.corgi.answer = args => (args[0] === "message" ? { code: 1, stdout: "", stderr: "corgi: AgentBlocked\n" } : { code: 0, stdout: "ok\n", stderr: "" });
    const c = h.file(7);
    await h.ready();
    h.app.screen.openCard(c.id);
    await h.keys("1");
    await h.keys(ENTER);
    expect(h.where(c.id)).toBe("open");
    expect(h.sink.text()).not.toContain("you sent");
  });
});

describe("a start in a new pane", () => {
  test("an offer keeps one row as its topic file and working session appear", async () => {
    const h = harness({ now: () => T0 });
    const card = h.file(7, { offer: { title: "Survey maps" } });
    h.corgi.answer = () => ok("pane 42 (tab 43, workspace 1)");
    await h.ready();
    h.app.screen.openCard(card.id);
    await h.keys("/new Check the scale\nand the legend" + ENTER);
    await h.keys(ENTER);
    h.app.screen.select("thread:pane:42");
    h.app.draw();
    expect(h.sink.lines[h.sink.row("Survey maps")]).toContain("starting");
    expect(h.sink.lines[h.sink.row("you started")]).toContain("Check the scale");
    await h.keys(ENTER);
    expect(h.app.view().open?.topic?.title).toBe("Survey maps");

    const launch = readLaunch(readFileSync(h.outboxFiles()[0], "utf8"));
    const topic = makeLaunchTopic(h.state, launch, 42, new Date(T0))!;
    h.app.loadCards();
    expect(h.app.screen.openKey).toBe("topic:" + topic.id);
    expect(h.app.view().open?.topic?.starting).toBe(true);
    expect(h.app.queue().entries.filter(e => e.t === "group" && e.title === topic.title)).toHaveLength(1);

    h.app.screen.select("thread:pane:42");
    h.app.onWatch(h.watch([{ pane: 42, title: topic.title, status: "working" }, { pane: 8, title: "Other work", status: "working" }]));
    expect(h.sink.text()).toContain("you started");
    expect(h.sink.text()).toContain("1 working");
    h.file(42);
    h.app.loadCards();
    h.app.draw();
    expect(h.sink.text()).not.toContain("you started");
  });

  test.each(["timeout", "disappearance", "first card", "end of work"])("a plain thread's trace ends on %s", async end => {
    let now = T0;
    const h = harness({ now: () => now });
    h.corgi.answer = () => ok("pane 42 (tab 43, workspace 1)");
    await h.ready();
    h.app.screen.view = { workspace: 1 };
    await h.keys("/new Read the gauges" + ENTER);
    await h.keys(ENTER);
    expect(h.sink.text()).toContain("you started   Read the gauges");
    if (end === "timeout") {
      now += TRACE_UNSTARTED_MS;
    } else if (end === "disappearance") {
      h.app.onWatch(h.watch([{ pane: 42, title: "Read the gauges" }]));
      h.app.onWatch(h.watch([]));
    } else if (end === "end of work") {
      h.app.onWatch(h.watch([{ pane: 42, title: "Read the gauges", status: "working" }]));
      h.app.onWatch(h.watch([{ pane: 42, title: "Read the gauges" }]));
    } else {
      h.file(42);
      h.app.loadCards();
    }
    h.app.draw();
    expect(h.sink.text()).not.toContain("you started");
  });

  test("sending from the new thread's row replaces its start", async () => {
    const h = harness();
    h.corgi.hold = false;
    h.corgi.answer = args => ok(args[0] === "tab" ? "pane 42 (tab 43, workspace 1)" : "messaged");
    await h.ready();
    h.app.screen.view = { workspace: 1 };
    await h.keys("/new Read the gauges" + ENTER);
    await h.keys(ENTER);
    h.app.onWatch(h.watch([{ pane: 42, title: "Gauges", status: "working" }]));
    h.app.screen.select("thread:pane:42");
    await h.keys(ENTER);
    await h.keys("Check the units" + ENTER);
    h.app.screen.select(null);
    h.app.draw();
    expect(h.sink.text()).toContain("you sent   Check the units");
    expect(h.sink.text()).not.toContain("you started");
    expect(h.app.queue().order.filter(key => key === "thread:pane:42")).toHaveLength(1);
  });

  test("a successful reply without a pane still closes the proposal", async () => {
    const h = harness();
    await h.ready();
    h.app.screen.view = { workspace: 1 };
    await h.keys("/new Read the gauges" + ENTER);
    const proposal = h.openId()!;
    await h.keys(ENTER);
    expect(h.where(proposal)).toBe("resolved");
    expect(h.sink.text()).not.toContain("you started");
  });
});

describe("pins", () => {
  test("Ctrl+P on an idle thread's row lists it above the folds, and the pin survives a restart", async () => {
    const h = harness({ now: () => T0, withState: true });
    await h.ready();
    expect(h.sink.text()).toContain("2 idle or asleep");
    h.app.screen.select("thread:pane:8");
    await h.keys(CTRL_P);
    let text = h.sink.text();
    expect(text).toContain("1 idle or asleep");
    const heading = h.sink.row(" pinned");
    const row = h.sink.row("Weekly check-in");
    const folds = h.sink.row("idle or asleep");
    expect(heading).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(heading);
    expect(folds).toBeGreaterThan(row);
    expect(text).toContain("Ctrl+P unpin");
    expect(statSync(join(h.state, "pins.json")).mode & 0o777).toBe(0o600);

    const again = harness({ now: () => T0, withState: true, state: h.state });
    await again.ready();
    expect(again.sink.text()).toContain("1 idle or asleep");
    expect(again.sink.row("Weekly check-in")).toBeGreaterThan(again.sink.row(" pinned"));

    // Unpinned, it folds away again.
    again.app.screen.select("thread:pane:8");
    await again.keys(CTRL_P);
    expect(again.sink.text()).toContain("2 idle or asleep");
    expect(readPins(h.state).pins).toEqual([]);
  });

  test("Ctrl+P on a card's row is still its priority", async () => {
    const h = harness({ now: () => T0 });
    const c = h.file(7);
    await h.ready();
    h.app.screen.select(`card:${c.id}`);
    await h.keys(CTRL_P);
    expect(h.store.get(c.id)?.priority).not.toBe(c.priority);
    expect(h.app.pins.list.length).toBe(0);
  });

  test("an unreadable pins file is no pins and a note; a pin unseen for 30 days is dropped", async () => {
    const h = harness({ now: () => T0, withState: true });
    writeFileSync(join(h.state, "pins.json"), "{not json");
    const p = new Pins(h.state, () => T0);
    expect(p.list).toEqual([]);
    expect(p.error).toContain("pins.json");
    // An App started on that folder says so on its status line, and runs.
    const started = harness({ now: () => T0, withState: true, state: h.state });
    await started.ready();
    expect(started.sink.text()).toContain("pins.json");

    const old = { session: "claude:gone", key: "pane:99", title: "old", seen: T0 - 31 * 86_400_000 };
    const fresh = { session: "claude:away", key: "pane:98", title: "away", seen: T0 - 29 * 86_400_000 };
    writeFileSync(join(h.state, "pins.json"), JSON.stringify({ pins: [old, fresh] }));
    const q = new Pins(h.state, () => T0);
    q.touch([]);
    expect(q.list.map(x => x.title)).toEqual(["away"]);
    expect(JSON.parse(readFileSync(join(h.state, "pins.json"), "utf8")).pins.length).toBe(1);
  });

  test("a pin follows the session into another pane", async () => {
    const h = harness({ now: () => T0, withState: true, threads: [{ pane: 7, title: "Lake drawdown", session: "s-lake" }] });
    await h.ready();
    h.app.screen.select("thread:pane:7");
    await h.keys(CTRL_P);
    const moved = harness({ now: () => T0, withState: true, state: h.state, threads: [{ pane: 12, title: "Lake drawdown", session: "s-lake" }] });
    await moved.ready();
    expect(moved.sink.row("Lake drawdown")).toBeGreaterThan(moved.sink.row(" pinned"));
    expect(moved.sink.row(" pinned")).toBeGreaterThan(-1);
  });
});
