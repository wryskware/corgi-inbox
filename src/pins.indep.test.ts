// Independent tests of pinned threads. Expectations come from the requirements,
// not the code:
// - Ctrl+P (\x10) on a thread's row pins it and again unpins it; on a card's
//   row it is still the card's priority and pins nothing;
// - a pinned thread that would be folded away is listed in a block headed
//   "pinned" above the folds line, and the fold no longer counts it;
// - a pinned thread that already shows (it has a card) is listed once, with
//   "pinned" on its header;
// - typing on a pinned thread's row opens a card to it, and Enter sends there;
// - pins are kept in `pins.json` in the App's state folder (0600) across a
//   restart, follow a thread's provider and session into another pane, wait
//   for an absent thread, are dropped after more than 30 days unseen; an
//   unreadable file is no pins and a note, never a throw; with no state folder
//   a pin lasts for that App only;
// - a workspace view hides pinned threads of other workspaces;
// - the hint says "Ctrl+P pin" or "Ctrl+P unpin".
// Driven through `App` with raw bytes (test/indep_harness.ts). The pins file's
// contents are never read or written by hand except to make it unreadable.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DOWN, ENTER, UP, cleanAll, harness, until, type Harness, type LiveThread } from "../test/indep_harness";

afterEach(cleanAll);

const CTRL_P = "\x10",
  CTRL_F = "\x06";
const T0 = Date.parse("2026-12-09T12:00:00Z");
const DAY = 86_400_000;
const LAKE = "Lake drawdown",
  WEEKLY = "Weekly check-in";

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 20 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 20 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

/** Lists the idle threads (Enter on their fold), so their rows can be selected. */
async function openQuiet(h: Harness) {
  await walkTo(h, "fold:quiet");
  await h.keys(ENTER);
}

/** The list's rows (between the header's rule and the rule above the bottom line); the status line, which names what was pinned, is not in it. */
function list(h: Harness): string[] {
  const rule = (l: string | undefined) => (l ?? "").startsWith("────");
  const top = h.sink.lines.findIndex(rule);
  const end = h.sink.lines.findIndex((l, i) => i > top && rule(l));
  return h.sink.lines.slice(0, end).map((l, i) => (i > top ? (l ?? "") : ""));
}
const rowOf = (h: Harness, needle: string) => list(h).findIndex(l => l.includes(needle));
const countRows = (h: Harness, needle: string) => list(h).filter(l => l.includes(needle)).length;
const listed = (h: Harness, needle: string) => countRows(h, needle) > 0;
/** The row of the block's heading: a line that is the word "pinned" alone. */
const headingRow = (h: Harness) => list(h).findIndex(l => l.trim() === "pinned");
const foldsRow = (h: Harness) => rowOf(h, "idle or asleep");
const idleCount = (h: Harness) => Number(/(\d+) idle or asleep/.exec(list(h).join("\n"))?.[1] ?? 0);

/** `title` is listed in the pinned block: below its heading and above the folds line. */
function inPinnedBlock(h: Harness, title: string) {
  const head = headingRow(h),
    row = rowOf(h, title),
    folds = foldsRow(h);
  return head >= 0 && row > head && (folds < 0 || row < folds);
}

/** Pins (or unpins) the thread on `pane` from its row, opening the idle fold first when it is folded. */
async function togglePin(h: Harness, pane: number) {
  const key = `thread:pane:${pane}`;
  if (!h.app.view().entries.some(e => (e as { key?: string }).key === key)) await openQuiet(h);
  await walkTo(h, key);
  await h.keys(CTRL_P);
}

describe("Ctrl+P on a thread's row", () => {
  test("pins an idle thread into a block above the folds that the fold no longer counts; again unpins it back into the fold; the hint names each; nothing is sent", async () => {
    const h = harness({ now: () => T0 });
    await h.ready();
    expect(idleCount(h)).toBe(2);
    expect(headingRow(h)).toBe(-1);

    await openQuiet(h);
    await walkTo(h, "thread:pane:8");
    expect(h.app.view().hint).toContain("Ctrl+P pin");
    expect(h.app.view().hint).not.toContain("unpin");
    await h.keys(CTRL_P);
    expect(inPinnedBlock(h, WEEKLY)).toBe(true);
    expect(idleCount(h)).toBe(1);
    expect(countRows(h, WEEKLY)).toBe(1); // not also listed in the open fold

    await walkTo(h, "thread:pane:8");
    expect(h.app.view().hint).toContain("Ctrl+P unpin");
    expect(h.sink.text()).toContain("Ctrl+P unpin");
    await h.keys(CTRL_P);
    expect(headingRow(h)).toBe(-1);
    expect(idleCount(h)).toBe(2);
    expect(inPinnedBlock(h, WEEKLY)).toBe(false);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("on a card's row Ctrl+P changes the card's priority and pins nothing", async () => {
    const h = harness({ now: () => T0 });
    const c = h.file(7, { question: "Which gauge for the drawdown?" });
    await h.ready();
    await h.keys("\x1b"); // back to the list
    await walkTo(h, `card:${c.id}`);
    await h.keys(CTRL_P);
    expect(h.store.get(c.id)!.priority).not.toBe(c.priority);
    expect(list(h).some(l => /\bpinned\b/.test(l))).toBe(false);
    // The thread's own row still offers to pin it.
    await walkTo(h, "thread:pane:7");
    expect(h.app.view().hint).toContain("Ctrl+P pin");
    expect(h.app.view().hint).not.toContain("unpin");
  });

  test("a pinned thread that has a card is listed once, with pinned on its header, and is in no block or fold", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE }, { pane: 8, title: WEEKLY }, { pane: 10, title: "Spare thread" }] });
    await h.ready();
    await togglePin(h, 7);
    expect(inPinnedBlock(h, LAKE)).toBe(true);
    expect(idleCount(h)).toBe(2);

    h.file(7, { question: "Which gauge for the drawdown?" });
    h.app.loadCards();
    h.app.draw();
    expect(countRows(h, LAKE)).toBe(1);
    expect(list(h)[rowOf(h, LAKE)]).toMatch(/\bpinned\b/);
    expect(headingRow(h)).toBe(-1);
    expect(idleCount(h)).toBe(2);
  });

  test("typing on a pinned thread's row opens a card to it, and Enter sends the words there", async () => {
    const h = harness({ now: () => T0 });
    h.corgi.hold = false;
    await h.ready();
    await togglePin(h, 8);
    await walkTo(h, "thread:pane:8");
    await h.keys("please rerun the survey");
    expect(h.app.view().open?.thread?.key).toBe("pane:8");
    await h.keys(ENTER);
    await until("the words sent", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "8", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toContain("please rerun the survey");
  });
});

describe("pins are kept", () => {
  test("with a state folder a pin survives a restart, in pins.json private to its owner; without one it lasts for that App only", async () => {
    const h = harness({ now: () => T0, withState: true });
    await h.ready();
    await togglePin(h, 8);
    expect(inPinnedBlock(h, WEEKLY)).toBe(true);
    const file = join(h.state, "pins.json");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const again = harness({ now: () => T0 + 60_000, withState: true, state: h.state });
    await again.ready();
    expect(inPinnedBlock(again, WEEKLY)).toBe(true);
    expect(idleCount(again)).toBe(1);

    // Unpinned in the second App: a third one shows no pin.
    await togglePin(again, 8);
    const third = harness({ now: () => T0 + 120_000, withState: true, state: h.state });
    await third.ready();
    expect(headingRow(third)).toBe(-1);
    expect(idleCount(third)).toBe(2);

    // No state folder given: pinned here, gone in the next App on the same folder.
    const loose = harness({ now: () => T0 });
    await loose.ready();
    await togglePin(loose, 8);
    expect(inPinnedBlock(loose, WEEKLY)).toBe(true);
    expect(existsSync(join(loose.state, "pins.json"))).toBe(false);
    const after = harness({ now: () => T0, withState: true, state: loose.state });
    await after.ready();
    expect(headingRow(after)).toBe(-1);
  });

  test("a pin follows its provider and session into another pane; a new thread in the old pane is not pinned", async () => {
    const h = harness({ now: () => T0, withState: true, threads: [{ pane: 7, title: LAKE, session: "s-lake" }, { pane: 8, title: WEEKLY, session: "s-weekly" }] });
    await h.ready();
    await togglePin(h, 7);
    expect(inPinnedBlock(h, LAKE)).toBe(true);

    const moved = harness({
      now: () => T0 + 60_000,
      withState: true,
      state: h.state,
      threads: [
        { pane: 12, title: LAKE, session: "s-lake" },
        { pane: 7, title: "Fresh thread", session: "s-fresh" },
        { pane: 8, title: WEEKLY, session: "s-weekly" },
      ],
    });
    await moved.ready();
    expect(inPinnedBlock(moved, LAKE)).toBe(true);
    expect(listed(moved, "Fresh thread")).toBe(false); // folded, not pinned
    expect(idleCount(moved)).toBe(2);
    await walkTo(moved, "thread:pane:12");
    expect(moved.app.view().hint).toContain("Ctrl+P unpin");
  });

  test("a pin whose thread is absent is kept and shows when it returns, in the same App and after a restart; past 30 days unseen it is dropped", async () => {
    const both: LiveThread[] = [{ pane: 7, title: LAKE }, { pane: 8, title: WEEKLY }];
    const h = harness({ now: () => T0, withState: true, threads: both });
    await h.ready();
    await togglePin(h, 8);
    expect(inPinnedBlock(h, WEEKLY)).toBe(true);

    // Gone for a while in this App, then back.
    h.app.onWatch(h.watch([both[0]]));
    h.app.draw();
    expect(listed(h, WEEKLY)).toBe(false);
    h.app.onWatch(h.watch(both));
    h.app.draw();
    expect(inPinnedBlock(h, WEEKLY)).toBe(true);

    // A restart 29 days on without the thread keeps the pin; it shows when the thread is back.
    const absent29 = harness({ now: () => T0 + 29 * DAY, withState: true, state: h.state, threads: [both[0]] });
    await absent29.ready();
    expect(headingRow(absent29)).toBe(-1);
    const back = harness({ now: () => T0 + 29 * DAY + 60_000, withState: true, state: h.state, threads: both });
    await back.ready();
    expect(inPinnedBlock(back, WEEKLY)).toBe(true);

    // The 30 days count from when the thread was last seen, not from the pin: 45 days after pinning, 16 unseen, it is kept.
    const absent45 = harness({ now: () => T0 + 45 * DAY, withState: true, state: h.state, threads: [both[0]] });
    await absent45.ready();
    const back45 = harness({ now: () => T0 + 45 * DAY + 60_000, withState: true, state: h.state, threads: both });
    await back45.ready();
    expect(inPinnedBlock(back45, WEEKLY)).toBe(true);

    // Last seen at 45 days: a restart more than 30 days after that without it drops the pin for good.
    const seen = T0 + 45 * DAY + 60_000;
    const absent31 = harness({ now: () => seen + 30 * DAY + 3_600_000, withState: true, state: h.state, threads: [both[0]] });
    await absent31.ready();
    const later = harness({ now: () => seen + 30 * DAY + 7_200_000, withState: true, state: h.state, threads: both });
    await later.ready();
    expect(headingRow(later)).toBe(-1);
    expect(idleCount(later)).toBe(2);
  });

  test("an unreadable pins.json means no pins and a note on the status line, never a throw", async () => {
    const first = harness({ now: () => T0, withState: true });
    writeFileSync(join(first.state, "pins.json"), "{ this is not json");
    let h: Harness | null = null;
    expect(() => (h = harness({ now: () => T0, withState: true, state: first.state }))).not.toThrow();
    await h!.ready();
    expect(headingRow(h!)).toBe(-1);
    expect(idleCount(h!)).toBe(2);
    expect(h!.app.view().status).toMatch(/pins/i);
    expect(h!.sink.text()).toContain(h!.app.view().status);
  });
});

describe("the view", () => {
  test("a workspace view hides pinned threads of other workspaces", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, workspace: 1 }, { pane: 9, title: "Second-space thread", workspace: 2 }, { pane: 8, title: WEEKLY, workspace: 1 }] });
    await h.ready();
    await togglePin(h, 7);
    await togglePin(h, 9);
    expect(inPinnedBlock(h, LAKE)).toBe(true);
    expect(inPinnedBlock(h, "Second-space thread")).toBe(true);
    await walkTo(h, "thread:pane:7");
    const label = h.app.view().viewLabel;
    await h.keys(CTRL_F); // the selected row's workspace
    expect(h.app.view().viewLabel).not.toBe(label);
    expect(inPinnedBlock(h, LAKE)).toBe(true);
    expect(listed(h, "Second-space thread")).toBe(false);
  });
});
