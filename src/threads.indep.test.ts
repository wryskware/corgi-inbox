// Independent tests: which threads wait on the owner and in what order
// (brief, "Screen" 2 and the "leaves Needs you" rule), and that the viewer
// to focus is never guessed (brief, "Screen", focus rule).
import { describe, expect, test } from "bun:test";
import { findViewer, goTo } from "./send";
import { parseList, type CorgiRunner, type ListSnapshot, type RunResult, type WatchAgent, type WatchSummary } from "./corgi";
import { mergeThreads, updateSince, waitingThreads, type Thread } from "./threads";

function agent(pane: number, over: Partial<WatchAgent> = {}): WatchAgent {
  return {
    pane,
    headless: null,
    title: `t${pane}`,
    provider: "claude",
    section: "idle",
    needs_input: false,
    unread: false,
    status: "idle",
    detail: "",
    ...over,
  };
}
const summary = (agents: WatchAgent[]): WatchSummary => ({ running: true, workspaces: [{ id: 1, name: "main", agents }] });

/** Feeds watch snapshots at given times (ms) and returns the waiting panes after each. */
function follow(steps: { at: number; agents: WatchAgent[]; list?: ListSnapshot | null }[]) {
  let since = new Map<string, number>();
  return steps.map(s => {
    const threads = mergeThreads(summary(s.agents), s.list ?? null);
    since = updateSince(since, threads, s.at);
    return waitingThreads(threads, since).map(t => t.pane);
  });
}

describe("who waits on the owner, and in what order", () => {
  test("needs_input first (even when newer), then oldest first within each group", () => {
    // Seen in this order: 1 ready, 2 needs_input, 3 unread, 4 needs_input.
    const ready1 = agent(1, { section: "ready" });
    const needs2 = agent(2, { needs_input: true, section: "working" });
    const unread3 = agent(3, { unread: true, section: "working" });
    const needs4 = agent(4, { needs_input: true });
    const idle5 = agent(5);
    const working6 = agent(6, { section: "working" });
    const [, , , last] = follow([
      { at: 1_000, agents: [idle5, working6, agent(4), ready1] },
      { at: 2_000, agents: [idle5, working6, agent(4), ready1, needs2] },
      { at: 3_000, agents: [idle5, working6, agent(4), ready1, needs2, unread3] },
      { at: 4_000, agents: [needs4, idle5, unread3, needs2, working6, ready1] },
    ]);
    expect(last).toEqual([2, 4, 1, 3]);
  });

  test("a thread leaves the list when Corgi stops reporting it waiting; waiting again starts a new wait", () => {
    const steps = follow([
      { at: 1_000, agents: [agent(1, { section: "ready" }), agent(2)] },
      { at: 2_000, agents: [agent(1, { section: "ready" }), agent(2, { unread: true })] },
      { at: 3_000, agents: [agent(1, { section: "idle" }), agent(2, { unread: true })] }, // 1 was read in Corgi
      { at: 4_000, agents: [agent(1, { section: "ready" }), agent(2, { unread: true })] }, // 1 finished again
      { at: 5_000, agents: [agent(2, { unread: true })] }, // 1 closed
    ]);
    expect(steps).toEqual([[1], [1, 2], [2], [2, 1], [2]]);
  });

  test("Corgi's own state-change time (microseconds in corgi list) dates the wait", () => {
    const now = 1_765_000_000_000; // ms
    // Corgi stamps changed_at as Date.now() * 1000 (src/detection.ts in Corgi).
    const list = parseList(
      JSON.stringify({
        ok: true,
        result: {
          panes: [
            { id: 1, tab: 1, workspace: 1, agent: { provider: "claude", session: "a", changed_at: (now - 60_000) * 1000 } },
            { id: 2, tab: 1, workspace: 1, agent: { provider: "claude", session: "b", changed_at: (now - 600_000) * 1000 } },
          ],
          workspaces: [],
          headless_sessions: [],
        },
      }),
    );
    // Both first seen at the same moment; Corgi says 2 has waited ten minutes, 1 one minute.
    const threads = mergeThreads(summary([agent(1, { section: "ready" }), agent(2, { section: "ready" })]), list);
    const since = updateSince(new Map(), threads, now);
    expect(waitingThreads(threads, since).map(t => t.pane)).toEqual([2, 1]);
    expect(now - since.get("pane:2")!).toBe(600_000);
  });
});

describe("the viewer is never guessed", () => {
  const view = (viewers: ListSnapshot["viewers"]): ListSnapshot => ({ panes: [], workspaces: [], headless: [], viewers });

  test("no CORGI_PANE, nobody showing our pane, or a tie: no viewer, with a reason", () => {
    const one = view([{ id: 9, workspace: 1, pane: 5, active: 100 }]);
    expect(findViewer(one, null).ok).toBe(false); // the only viewer is not ours to assume
    expect(findViewer(one, 3).ok).toBe(false); // it shows some other pane
    const tie = view([
      { id: 9, workspace: 1, pane: 3, active: 100 },
      { id: 10, workspace: 2, pane: 3, active: 100 },
    ]);
    expect(findViewer(tie, 3).ok).toBe(false);
    const unknownActivity = view([
      { id: 9, workspace: 1, pane: 3 },
      { id: 10, workspace: 2, pane: 3 },
    ]);
    const r = findViewer(unknownActivity, 3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why.length).toBeGreaterThan(0);
  });

  test("the viewer showing our pane is found among others", () => {
    const v = view([
      { id: 9, workspace: 1, pane: 5, active: 900 },
      { id: 10, workspace: 1, pane: 3, active: 100 },
      { id: 11, workspace: 2, pane: 6, active: 999 },
    ]);
    expect(findViewer(v, 3)).toEqual({ ok: true, viewer: 10 });
  });

  test("going to a thread without a known viewer focuses nothing and says why", async () => {
    const calls: string[][] = [];
    const corgi: CorgiRunner = {
      async run(args: string[]): Promise<RunResult> {
        calls.push(args);
        const stdout = JSON.stringify({ ok: true, result: { panes: [], workspaces: [], headless_sessions: [] }, viewers: [{ id: 9, workspace: 1, pane: 5 }] });
        return { code: 0, stdout, stderr: "" };
      },
    };
    const t = mergeThreads(summary([agent(7)]), null)[0] as Thread;
    const r = await goTo(corgi, t, 3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/viewer/);
    expect(calls.filter(a => a[0] !== "list")).toEqual([]);
  });
});
