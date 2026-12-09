// Independent tests of the dispatcher's progress on the tab (PROGRESS P6 to
// P11). Expectations come from the requirements, not the code:
// - the open card's line keeps its spinner and reads, per activity, the words
//   of the table in P8 ("looking", "thinking", "reading ~/…", "reading a
//   file", `searching for "…"`, "searching", "listing …", "listing files",
//   "writing the answer"), then "… N s", then two spaces, the call's model
//   (shortModel of the preset runDispatch chose: the escalation preset after
//   Ctrl+O) and "· Esc cancels";
// - `what` on screen: `~` for the home folder (only for a path under it), at
//   most 48 cells, a path keeping its end and a pattern its start, cells not
//   characters, line breaks as spaces;
// - the card's row says the one word, no seconds and no `what`, in the same
//   columns as "looking N s";
// - only the running call's activity counts: none at a new call's start;
//   nothing after its answer, its failure, Esc, or from a call replaced by a
//   later one; one card's activity never shows on another's;
// - the line goes when the answer or a failure comes; inFlight follows.
// Driven through `App` with raw bytes (test/indep_harness.ts), a fixed clock,
// and the hand-answered model whose `req.onActivity` the test calls.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { homedir } from "node:os";
import { dispatch, type DispatchContext } from "./dispatch";
import type { Activity, ModelRequest } from "./model";
import { shortModel } from "./tui/render";
import { ENTER, ESC, PRESETS, cleanAll, click, harness, settle, until, type Harness } from "../test/indep_harness";

afterEach(cleanAll);

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const T0 = Date.parse("2026-12-09T12:00:00Z");
const CTRL_O = "\x0f";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cells = (s: string) => Bun.stringWidth(s);
const TAIL = (model: string) => `  ${shortModel(model, "medium")} · Esc cancels`;

/** A harness on a clock the test moves, wide enough that the card's line never wraps. */
function clocked() {
  const clock = { now: T0 };
  const h = harness({ now: () => clock.now, columns: 180 });
  h.corgi.hold = false;
  return { h, clock };
}

/** Types `words` with no card open and presses Enter: the dispatcher's call is the (k+1)th. */
async function ask(h: Harness, words: string) {
  const k = h.modelCalls.length;
  await h.keys(words);
  await h.keys(ENTER);
  await until("the dispatcher call", () => h.modelCalls.length === k + 1);
  h.app.draw();
  return k;
}

/** Sends an activity through call `i`'s listener, as the model call would. */
async function act(h: Harness, i: number, a: Activity) {
  h.modelCalls[i].req.onActivity!(a);
  await settle();
}

/** The open card's dispatcher line (spinner, words, seconds, model), without the box's sides; null when none. */
function cardLine(h: Harness): string | null {
  const re = new RegExp(`[${SPIN}] .*… \\d+ s`);
  const ls = h.sink.lines.filter(l => re.test(l ?? ""));
  expect(ls.length).toBeLessThanOrEqual(1);
  return ls.length ? ls[0].replace(/^[\s│]+|[\s│]+$/g, "") : null;
}

/** The line must read: a spinner glyph, `words`, "… N s", and the model's tail. */
function expectLine(h: Harness, words: string, secs: number, model = "model-dispatch") {
  const l = cardLine(h);
  expect(l).not.toBeNull();
  expect(l!).toMatch(new RegExp(`^[${SPIN}] ${esc(words)}… ${secs} s${esc(TAIL(model))}$`));
}

/** The `what` the open card's line shows for the activity just sent. */
function shownWhat(h: Harness): string {
  const m = new RegExp(`^[${SPIN}] (?:reading|searching for|listing) (.*)… \\d+ s  `).exec(cardLine(h) ?? "");
  expect(m).not.toBeNull();
  const w = m![1];
  return w.startsWith('"') && w.endsWith('"') ? w.slice(1, -1) : w;
}

describe("the open card's line (P8)", () => {
  test("reads the words of each activity, the seconds, the model and Esc cancels", async () => {
    const { h, clock } = clocked();
    await h.ready();
    await ask(h, "where is the gauge read");
    clock.now = T0 + 3000;
    h.app.draw();
    expectLine(h, "looking", 3);
    const home = homedir();
    const table: [Activity, string][] = [
      [{ kind: "thinking" }, "thinking"],
      [{ kind: "reading", what: `${home}/work/app/src/app.ts` }, "reading ~/work/app/src/app.ts"],
      [{ kind: "reading", what: "" }, "reading a file"],
      [{ kind: "searching", what: "gauge" }, 'searching for "gauge"'],
      [{ kind: "searching", what: "" }, "searching"],
      [{ kind: "listing", what: "src/**/*.ts" }, "listing src/**/*.ts"],
      [{ kind: "listing", what: "" }, "listing files"],
      [{ kind: "writing" }, "writing the answer"],
    ];
    for (const [a, words] of table) {
      await act(h, 0, a);
      expectLine(h, words, 3);
    }
    // The seconds go on with the clock; the words stay.
    clock.now = T0 + 12_000;
    h.app.draw();
    expectLine(h, "writing the answer", 12);
    expect(h.app.inFlight()).toBe(true);
  });

  test("after Ctrl+O the line names the escalation model, and the new call starts with no activity", async () => {
    const { h, clock } = clocked();
    await h.ready();
    await ask(h, "where is the gauge read");
    await act(h, 0, { kind: "writing" });
    expectLine(h, "writing the answer", 0);
    expect(h.modelCalls[0].req.model).toBe("model-dispatch");
    h.modelCalls[0].resolve({ say: "It is in the shared folder.", proposals: [] });
    await until("the answer", () => h.store.open().some(c => c.messages.some(m => m.from === "dispatcher")));
    h.app.draw();
    expect(cardLine(h)).toBeNull();

    clock.now = T0 + 5000;
    await h.keys(CTRL_O);
    await until("the escalated call", () => h.modelCalls.length === 2);
    h.app.draw();
    expect(h.modelCalls[1].req.model).toBe("model-escalate");
    expectLine(h, "looking", 0, "model-escalate");
    await act(h, 1, { kind: "thinking" });
    clock.now = T0 + 7000;
    h.app.draw();
    expectLine(h, "thinking", 2, "model-escalate");
  });
});

describe("what the line shows of a path or a pattern (P9)", () => {
  async function asking() {
    const { h } = clocked();
    await h.ready();
    await ask(h, "where is the gauge read");
    return h;
  }

  test("a path under the home folder starts with ~; one that only shares the folder's name does not", async () => {
    const h = await asking();
    const home = homedir();
    await act(h, 0, { kind: "reading", what: `${home}/notes/plan.md` });
    expect(shownWhat(h)).toBe("~/notes/plan.md");
    await act(h, 0, { kind: "reading", what: `${home}-other/x.ts` });
    expect(shownWhat(h).startsWith("~")).toBe(false);
  });

  test("a path of 48 cells is shown whole; a longer one keeps its end within 48 cells", async () => {
    const h = await asking();
    const p48 = "/data/" + "x".repeat(39) + ".ts";
    expect(cells(p48)).toBe(48);
    await act(h, 0, { kind: "reading", what: p48 });
    expect(shownWhat(h)).toBe(p48);

    const p49 = "/data/" + "y".repeat(40) + ".ts";
    await act(h, 0, { kind: "reading", what: p49 });
    const s = shownWhat(h);
    expect(cells(s)).toBeLessThanOrEqual(48);
    expect(s.startsWith("…")).toBe(true);
    expect(p49.endsWith(s.slice(1))).toBe(true);
    expect(s.endsWith(".ts")).toBe(true);

    const deep = `${homedir()}/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/src/tui/render.ts`;
    await act(h, 0, { kind: "reading", what: deep });
    const t = shownWhat(h);
    expect(cells(t)).toBeLessThanOrEqual(48);
    expect(t.startsWith("…")).toBe(true);
    expect(t.endsWith("/src/tui/render.ts")).toBe(true);
    expect(("~" + deep.slice(homedir().length)).endsWith(t.slice(1))).toBe(true);
  });

  test("a pattern of 48 cells is shown whole; a longer one keeps its start within 48 cells, counted in cells", async () => {
    const h = await asking();
    const q48 = "p".repeat(48);
    await act(h, 0, { kind: "searching", what: q48 });
    expect(shownWhat(h)).toBe(q48);

    const long = "a very long pattern that goes on and on and on past the limit";
    await act(h, 0, { kind: "searching", what: long });
    const s = shownWhat(h);
    expect(cells(s)).toBeLessThanOrEqual(48);
    expect(s.startsWith("a very long patt")).toBe(true);
    expect(s.endsWith("…")).toBe(true);
    expect(long.startsWith(s.slice(0, -1))).toBe(true);

    await act(h, 0, { kind: "listing", what: "src/" + "deep/".repeat(12) + "*.ts" });
    const g = shownWhat(h);
    expect(cells(g)).toBeLessThanOrEqual(48);
    expect(g.startsWith("src/deep/deep/")).toBe(true);

    // Wide characters: 30 of them are 60 cells.
    await act(h, 0, { kind: "searching", what: "湖".repeat(30) });
    const w = shownWhat(h);
    expect(cells(w)).toBeLessThanOrEqual(48);
    expect(w.startsWith("湖湖湖")).toBe(true);
  });

  test("line breaks show as spaces and an escape sequence is not drawn", async () => {
    const h = await asking();
    await act(h, 0, { kind: "reading", what: "/w/gauge\nlog\x1b[31m.ts" });
    expect(shownWhat(h)).toBe("/w/gauge log.ts");
  });
});

describe("the card's row in the list (P10)", () => {
  test("looking N s with no activity; then the one word, no seconds and no what, in the same columns", async () => {
    const { h, clock } = clocked();
    const theirs = h.file(8, { question: "Which week for the check-in?" });
    await h.ready();
    await h.keys(ESC); // the agent's card opened at the start
    await ask(h, "where is the gauge read");
    // Open the agent's card with a click (Esc would cancel the call): the asked card is a row.
    await h.keys(click(10, h.sink.row("Which week for the check-in?") + 1));
    expect(h.openId()).toBe(theirs.id);
    clock.now = T0 + 3000;
    h.app.draw();
    const row = () => h.sink.lines[h.sink.row("where is the gauge read")] ?? "";
    // As before the change; the state's column is narrow, so "looking 3 s" may end cut with an ellipsis.
    expect(row()).toMatch(new RegExp(`[${SPIN}] looking 3(?: s|…)`));
    const col = row().indexOf("where is the gauge read");
    const width = cells(row());
    const words: [Activity, string][] = [
      [{ kind: "thinking" }, "thinking"],
      [{ kind: "reading", what: "/w/gauge-file.ts" }, "reading"],
      [{ kind: "searching", what: "gaugepattern" }, "searching"],
      [{ kind: "listing", what: "src/**/*.md" }, "listing"],
      [{ kind: "writing" }, "writing"],
    ];
    for (const [a, word] of words) {
      await act(h, 0, a);
      const r = row();
      expect(r).toMatch(new RegExp(`[${SPIN}] ${word}\\b`));
      expect(r).not.toMatch(/\d+ s\b/);
      expect(r).not.toMatch(/gauge-file|gaugepattern|\*\*|the answer|looking/);
      expect(r.indexOf("where is the gauge read")).toBe(col);
      expect(cells(r)).toBe(width);
    }
  });
});

describe("only the running call's activity counts (P7, P11)", () => {
  test("after the answer an activity changes nothing; the line went with the answer", async () => {
    const { h } = clocked();
    await h.ready();
    await ask(h, "where is the gauge read");
    await act(h, 0, { kind: "reading", what: "/w/a.ts" });
    expect(cardLine(h)).toContain("reading /w/a.ts");
    h.modelCalls[0].resolve({ say: "It is in the shared folder.", proposals: [] });
    await until("the answer", () => h.store.open().some(c => c.messages.some(m => m.from === "dispatcher")));
    h.app.draw();
    expect(cardLine(h)).toBeNull();
    expect(h.sink.text()).toContain("It is in the shared folder.");
    expect(h.app.inFlight()).toBe(false);
    const before = h.sink.text();
    await act(h, 0, { kind: "searching", what: "late" });
    h.app.draw();
    expect(h.sink.text()).toBe(before);
    expect(h.app.inFlight()).toBe(false);
  });

  test("a failure takes the line away and leaves the failure note", async () => {
    const { h } = clocked();
    await h.ready();
    await ask(h, "where is the gauge read");
    await act(h, 0, { kind: "thinking" });
    expect(cardLine(h)).not.toBeNull();
    h.modelCalls[0].reject(Error("ModelFailed: exit 1: overloaded"));
    await until("the failure note", () => h.store.open().some(c => c.messages.some(m => m.from === "note")));
    h.app.draw();
    expect(cardLine(h)).toBeNull();
    expect(h.sink.text()).toContain("the dispatcher failed");
    expect(h.app.inFlight()).toBe(false);
    await act(h, 0, { kind: "writing" });
    h.app.draw();
    expect(h.sink.text()).not.toMatch(/writing the answer/);
  });

  test("after Esc, and from a call replaced by a later one on the same card, an activity changes nothing; the new call starts with none", async () => {
    const { h, clock } = clocked();
    await h.ready();
    await ask(h, "where is the gauge read");
    await act(h, 0, { kind: "thinking" });
    expectLine(h, "thinking", 0);
    await h.keys(ESC);
    expect(cardLine(h)).toBeNull();
    const id = h.store.open().find(c => c.origin === "owner")!.id;
    await act(h, 0, { kind: "writing" });
    h.app.draw();
    expect(h.sink.text()).not.toMatch(/writing the answer|\bwriting\b/);

    // The card is open still: new words ask again, a second call on the same card.
    if (h.openId() !== id) {
      await h.keys(click(10, h.sink.row("where is the gauge read") + 1));
    }
    expect(h.openId()).toBe(id);
    clock.now = T0 + 4000;
    await h.keys("and the south one");
    await h.keys(ENTER);
    await until("the second call", () => h.modelCalls.length === 2);
    h.app.draw();
    expectLine(h, "looking", 0);
    await act(h, 0, { kind: "reading", what: "/from/the/old/call.ts" });
    h.app.draw();
    expectLine(h, "looking", 0);
    await act(h, 1, { kind: "searching", what: "south" });
    expectLine(h, 'searching for "south"', 0);
    await act(h, 0, { kind: "writing" });
    expectLine(h, 'searching for "south"', 0);
  });

  test("one card's activity never shows on another card's line or row", async () => {
    const { h } = clocked();
    const theirs = h.file(8, { question: "Which week for the check-in?" });
    await h.ready();
    await h.keys(ESC);
    await ask(h, "first question about the lake");
    await h.keys(click(10, h.sink.row("Which week for the check-in?") + 1));
    expect(h.openId()).toBe(theirs.id);
    await h.keys(ESC); // the agent's card: Esc only goes back to the list
    expect(h.openId()).toBeNull();
    await ask(h, "second question about the marsh");
    expect(h.modelCalls).toHaveLength(2);

    await act(h, 0, { kind: "reading", what: "/w/lake.ts" });
    expectLine(h, "looking", 0); // the open card is the second
    const rowOf = (q: string) => h.sink.lines[h.sink.row(q)] ?? "";
    expect(rowOf("first question about the lake")).toMatch(/\breading\b/);
    await act(h, 1, { kind: "thinking" });
    expectLine(h, "thinking", 0);
    expect(rowOf("first question about the lake")).toMatch(/\breading\b/);
    expect(rowOf("first question about the lake")).not.toMatch(/\bthinking\b/);
  });
});

describe("dispatch() hands the listener on (P6)", () => {
  const ctx: DispatchContext = { threads: [], summaries: new Map(), workspaces: [], presets: PRESETS, open: [], resolved: [] };

  test("the request carries the very listener given; without one the request is as before, with no onActivity", async () => {
    setSystemTime(new Date(T0));
    try {
      const seen: ModelRequest[] = [];
      const model = async (r: ModelRequest) => (seen.push(r), { say: "fine", proposals: [] });
      const listener = (_: Activity) => {};
      await dispatch(model, null, "where is the gauge read", ctx, { model: "model-dispatch", effort: "medium" });
      await dispatch(model, null, "where is the gauge read", ctx, { model: "model-dispatch", effort: "medium", onActivity: listener });
      expect("onActivity" in seen[0]).toBe(false);
      expect(seen[1].onActivity).toBe(listener);
      const strip = (r: ModelRequest) => {
        const { onActivity: _a, onMeta: _m, signal: _s, ...rest } = r;
        return rest;
      };
      expect(strip(seen[1])).toEqual(strip(seen[0]));
    } finally {
      setSystemTime();
    }
  });
});
