import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, FAKE_CORGI, tmpDir } from "../test/helpers";
import { launchedFrom, readLaunched, stateOfLaunchFile } from "./launched";

describe("what a pane was started on", () => {
  test("the model and effort come from the launch's flags, for Claude and for Codex", () => {
    const at = new Date("2026-12-08T00:00:00Z");
    expect(launchedFrom({ agent: "claude", args: ["--model", "claude-opus-5-5", "--effort", "high"], prompt: "x" }, 7, at)).toEqual({
      pane: 7,
      agent: "claude",
      model: "claude-opus-5-5",
      effort: "high",
      at: at.toISOString(),
    });
    expect(launchedFrom({ agent: "codex", args: ["-m", "gpt-6.2-sol", "-c", 'model_reasoning_effort="high"'], prompt: "x" }, 8, at)).toMatchObject({
      model: "gpt-6.2-sol",
      effort: "high",
    });
    expect(launchedFrom({ agent: "claude", args: [], prompt: "x" }, 9, at)).toBeNull();
  });

  test("a launch file's state folder is the one its outbox is in", () => {
    expect(stateOfLaunchFile("/s/state/outbox/a.json", "/elsewhere")).toBe("/s/state");
    expect(stateOfLaunchFile("/tmp/a.json", "/elsewhere")).toBe("/elsewhere");
  });

  // 2026-12-08: the new tab does not inherit the tab's settings, so the record
  // went to the default state folder while the tab read its own.
  test("launch-new writes the record beside the launch file, whatever the new tab's own settings say", () => {
    const root = tmpDir();
    try {
      const state = join(root, "state");
      mkdirSync(join(state, "outbox"), { recursive: true });
      const file = join(state, "outbox", "n1.json");
      writeFileSync(file, JSON.stringify({ agent: "claude", args: ["--model", "claude-haiku-5-5", "--effort", "low"], prompt: "say hello" }));
      const r = spawnSync(resolve(import.meta.dir, "..", "whistle"), ["launch-new", file], {
        cwd: root,
        // No WHISTLE_STATE: the default would be $XDG_STATE_HOME/whistle.
        env: { PATH: process.env.PATH, HOME: join(root, "home"), XDG_STATE_HOME: join(root, "xdg"), WHISTLE_CORGI_BIN: FAKE_CORGI, FAKE_CORGI_DIR: root, CORGI_PANE: "41" },
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      expect(readLaunched(state).get(41)).toMatchObject({ pane: 41, agent: "claude", model: "claude-haiku-5-5", effort: "low" });
      expect(existsSync(join(root, "xdg", "whistle"))).toBe(false);
      expect(existsSync(file)).toBe(false);
    } finally {
      cleanup(root);
    }
  });
});
