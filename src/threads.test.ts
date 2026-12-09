import { describe, expect, test } from "bun:test";
import { isWaiting, mergeThreads, otherThreads, tagFor, updateSince, waitingThreads } from "./threads";
import { thread } from "../test/helpers";

describe("which threads wait", () => {
  test("needs_input, ready, or unread wait; idle, working and done do not", () => {
    expect(isWaiting({ needsInput: true, section: "working", unread: false })).toBe(true);
    expect(isWaiting({ needsInput: false, section: "ready", unread: false })).toBe(true);
    expect(isWaiting({ needsInput: false, section: "idle", unread: true })).toBe(true);
    for (const section of ["idle", "working", "done"])
      expect(isWaiting({ needsInput: false, section, unread: false })).toBe(false);
  });

  test("needs_input first, then oldest first", () => {
    const a = thread({ key: "pane:1", section: "ready" }),
      b = thread({ key: "pane:2", needsInput: true, section: "working" }),
      c = thread({ key: "pane:3", unread: true }),
      d = thread({ key: "pane:4", needsInput: true }),
      idle = thread({ key: "pane:5" });
    const since = new Map([
      ["pane:1", 300],
      ["pane:2", 500],
      ["pane:3", 100],
      ["pane:4", 200],
    ]);
    expect(waitingThreads([a, b, c, d, idle], since).map(t => t.key)).toEqual(["pane:4", "pane:2", "pane:3", "pane:1"]);
    expect(otherThreads([a, b, c, d, idle]).map(t => t.key)).toEqual(["pane:5"]);
  });

  test("a thread Corgi stops reporting as waiting leaves the list and its wait time", () => {
    const t = thread({ key: "pane:1", section: "ready" });
    let since = updateSince(new Map(), [t], 1000);
    expect(since.get("pane:1")).toBe(1000);
    since = updateSince(since, [t], 5000);
    expect(since.get("pane:1")).toBe(1000);
    const seen = { ...t, section: "idle" };
    since = updateSince(since, [seen], 6000);
    expect(waitingThreads([seen], since)).toEqual([]);
    expect(since.has("pane:1")).toBe(false);
  });

  test("Corgi's state change time is the wait start when it is known", () => {
    const since = updateSince(new Map(), [thread({ section: "ready", changedAt: 400 })], 1000);
    expect(since.get("pane:7")).toBe(400);
    // Seen first without it, then the list catches up.
    let later = updateSince(new Map(), [thread({ section: "ready" })], 1000);
    later = updateSince(later, [thread({ section: "ready", changedAt: 300 })], 2000);
    expect(later.get("pane:7")).toBe(300);
  });

  test("tags: a Corgi prompt is an approval; else the summary's kind, else done", () => {
    expect(tagFor(thread({ needsInput: true }), "question")).toBe("approval");
    expect(tagFor(thread({ section: "ready" }), "question")).toBe("question");
    expect(tagFor(thread({ section: "ready" }), "blocked")).toBe("blocked");
    expect(tagFor(thread({ section: "ready" }), "none")).toBe("done");
    expect(tagFor(thread({ section: "ready" }), undefined)).toBe("done");
  });

  test("merge joins watch rows with list panes", () => {
    const threads = mergeThreads(
      {
        running: true,
        workspaces: [
          {
            id: 2,
            name: "cub",
            agents: [
              { pane: 9, headless: null, title: "T", provider: "claude", section: "ready", needs_input: false, unread: true, status: "ready", detail: "" },
              { pane: null, headless: 4, title: "H", provider: "codex", section: "idle", needs_input: false, unread: false, status: "idle", detail: "" },
            ],
          },
        ],
      },
      {
        panes: [{ id: 9, tab: 1, workspace: 2, dormant: true, agent: { provider: "claude", session: "abc", transcript: "/t.jsonl", cwd: "/c", changed_at: 5_000_000 } }],
        workspaces: [],
        headless: [],
        viewers: [],
      },
    );
    expect(threads[0]).toMatchObject({ key: "pane:9", session: "abc", transcript: "/t.jsonl", cwd: "/c", dormant: true, changedAt: 5000, workspace: { id: 2, name: "cub" } });
    expect(threads[1]).toMatchObject({ key: "headless:4", pane: null, session: null });
  });
});
