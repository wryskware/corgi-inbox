// Mechanism tests for THREADS: the spinner, sent traces and pinned threads, through the real App.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, ENTER, harness, settle } from "../test/indep_harness";
import { Pins, readPins } from "./pins";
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
