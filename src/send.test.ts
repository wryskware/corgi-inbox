import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudePromptArgs, deliver, findViewer, goTo, launchArgv, readLaunch, startNewThread } from "./send";
import { ReadOnlyCorgi } from "./corgi";
import { launchedFrom } from "./launched";
import { FAKE_CORGI, fakeCorgi, listJson, thread } from "../test/helpers";

const nasty = "line one\n  'quoted' \"double\" $(rm -rf ~) `x` \\ back\ttab — ünïcødé 🐕\r\n--flag\n\n";

describe("deliver", () => {
  test("delivers the text byte for byte, once, through corgi message --stdin", async () => {
    const f = fakeCorgi({ message: { code: 0, stdout: "messaged pane 7 (tab 1, workspace 1), queued while it works\n" } });
    const r = await deliver(f.runner, thread(), nasty);
    expect(r).toEqual({ ok: true, reply: "messaged pane 7 (tab 1, workspace 1), queued while it works" });
    const calls = f.calls();
    expect(calls.map(c => c.args)).toEqual([["message", "7", "--stdin"]]);
    expect(calls[0].stdin.equals(Buffer.from(nasty, "utf8"))).toBe(true);
  });

  test("a headless thread is addressed as headless:ID", async () => {
    const f = fakeCorgi({ message: { code: 0, stdout: "messaged headless:4\n" } });
    await deliver(f.runner, thread({ key: "headless:4", pane: null, headless: 4 }), "hi");
    expect(f.calls()[0].args).toEqual(["message", "headless:4", "--stdin"]);
  });

  for (const name of ["AgentBlocked", "AgentBusy", "AgentNotRunning", "AmbiguousAgent", "DeliveryUnknown"]) {
    test(`${name}: shown, not retried`, async () => {
      const f = fakeCorgi({ message: { code: 1, stderr: `corgi: ${name}\n` } });
      const r = await deliver(f.runner, thread(), "hello");
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error).toBe(name);
      expect(r.message).toContain(name);
      expect(r.mayHaveArrived).toBe(name === "DeliveryUnknown");
      expect(f.calls().filter(c => c.args[0] === "message").length).toBe(1);
    });
  }

  test("a sleeping thread is woken, waited for, then messaged", async () => {
    const asleep = listJson({ panes: [{ id: 7, tab: 1, workspace: 1, dormant: true, exited: true, agent: { state: "unknown" } }] });
    const starting = listJson({ panes: [{ id: 7, tab: 1, workspace: 1, dormant: false, agent: { state: "initializing" } }] });
    const up = listJson({ panes: [{ id: 7, tab: 1, workspace: 1, dormant: false, agent: { state: "idle" } }] });
    const f = fakeCorgi({
      "pane wake": { code: 0, stdout: "ok\n" },
      list: [{ stdout: asleep }, { stdout: starting }, { stdout: up }],
      message: { code: 0, stdout: "messaged pane 7\n" },
    });
    const r = await deliver(f.runner, thread({ dormant: true }), "wake up", { wakePollMs: 1 });
    expect(r.ok).toBe(true);
    expect(f.calls().map(c => c.args[0] + (c.args[0] === "pane" ? " " + c.args[1] : ""))).toEqual([
      "pane wake",
      "list",
      "list",
      "list",
      "message",
    ]);
  });

  test("a thread that does not wake in time gets nothing", async () => {
    const asleep = listJson({ panes: [{ id: 7, tab: 1, workspace: 1, dormant: true, agent: null }] });
    const f = fakeCorgi({ "pane wake": { code: 0 }, list: { stdout: asleep } });
    const r = await deliver(f.runner, thread({ dormant: true }), "x", { wakeTimeoutMs: 30, wakePollMs: 5 });
    expect(r).toMatchObject({ ok: false, error: "WakeTimeout" });
    expect(f.calls().some(c => c.args[0] === "message")).toBe(false);
  });
});

describe("going to a thread", () => {
  test("focuses in the viewer that shows this program's pane", async () => {
    const f = fakeCorgi({
      list: { stdout: listJson({ viewers: [{ id: 3, workspace: 1, pane: 50 }, { id: 4, workspace: 2, pane: 140 }] }) },
      focus: { code: 0, stdout: "ok\n" },
    });
    const r = await goTo(f.runner, thread({ pane: 91 }), 140);
    expect(r.ok).toBe(true);
    expect(f.calls().map(c => c.args)).toEqual([["list", "--json"], ["focus", "91", "--viewer", "4"]]);
  });
  test("never guesses a viewer", async () => {
    const f = fakeCorgi({ list: { stdout: listJson({ viewers: [{ id: 3, workspace: 1, pane: 50 }] }) } });
    const r = await goTo(f.runner, thread(), 140);
    expect(r).toMatchObject({ ok: false, error: "NoViewer" });
    expect(f.calls().some(c => c.args[0] === "focus")).toBe(false);
    expect(findViewer({ panes: [], workspaces: [], headless: [], viewers: [] }, null).ok).toBe(false);
    const two = { panes: [], workspaces: [], headless: [], viewers: [{ id: 1, workspace: 1, pane: 5, active: 9 }, { id: 2, workspace: 1, pane: 5, active: 9 }] };
    expect(findViewer(two, 5).ok).toBe(false);
    two.viewers[1].active = 10;
    expect(findViewer(two, 5)).toEqual({ ok: true, viewer: 2 });
  });
});

describe("a new thread", () => {
  const opus = { name: "Opus high", agent: "claude" as const, model: "claude-opus-5-5", effort: "high" };
  const sol = { name: "Sol high", agent: "codex" as const, model: "gpt-6.2-sol", effort: "high" };

  test("opens a tab whose launch file holds the agent, the preset's flags and the exact text; no shell sees them", async () => {
    const f = fakeCorgi({ "tab new": { code: 0, stdout: "pane 200 (tab 201, workspace 2)\n" } });
    const outbox = join(f.dir, "outbox");
    const r = await startNewThread(f.runner, { id: 2, name: "cub", cwd: "/home/x/cub" }, nasty, opus, { exe: "/opt/whistle/whistle", outbox });
    expect(r).toEqual({ ok: true, reply: "pane 200 (tab 201, workspace 2)" });
    const args = f.calls()[0].args;
    expect(args.slice(0, 6)).toEqual(["tab", "new", "--workspace", "2", "--cwd", "/home/x/cub"]);
    const m = /^'\/opt\/whistle\/whistle' launch-new '([^']+)'$/.exec(args[7]);
    expect(args[6]).toBe("--command");
    expect(m).not.toBeNull();
    const file = m![1];
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const launch = readLaunch(readFileSync(file, "utf8"));
    expect(launch).toEqual({ agent: "claude", args: ["--model", "claude-opus-5-5", "--effort", "high"], prompt: nasty });
    expect(claudePromptArgs("--x")).toEqual(["--", "--x"]);
    expect(claudePromptArgs("x")).toEqual(["x"]);
  });

  test("a Codex preset starts Codex on its model and effort", async () => {
    const f = fakeCorgi({ "tab new": { code: 0, stdout: "ok\n" } });
    await startNewThread(f.runner, { id: 1, name: "w", cwd: "/w" }, "-starts with a dash", sol, { exe: "/e/whistle", outbox: join(f.dir, "outbox") });
    const file = /'([^']+\.json)'$/.exec(f.calls()[0].args[7])![1];
    const launch = readLaunch(readFileSync(file, "utf8"));
    expect(launchArgv("corgi", launch)).toEqual(["corgi", "agent", "codex", "-m", "gpt-6.2-sol", "-c", 'model_reasoning_effort="high"', "--", "-starts with a dash"]);
  });

  test("reads an Antigravity launch with its model, effort and interactive prompt", async () => {
    const f = fakeCorgi({ "tab new": { code: 0, stdout: "ok\n" } });
    const hydrogen = { name: "Hydrogen high", agent: "antigravity" as const, model: "gemini-4-hydrogen-high", effort: "high" };
    const prompt = "-starts with a dash\nand keeps its new line";
    await startNewThread(f.runner, { id: 1, name: "w", cwd: "/w" }, prompt, hydrogen, { exe: "/e/whistle", outbox: join(f.dir, "outbox") });
    const file = /'([^']+\.json)'$/.exec(f.calls()[0].args[7])![1];
    const launch = readLaunch(readFileSync(file, "utf8"));
    expect(launchArgv("corgi", launch)).toEqual(["corgi", "agent", "antigravity", "--model", hydrogen.model, `--prompt-interactive=${prompt}`]);
    expect(launchedFrom(launch, 7)).toMatchObject({ agent: "antigravity", model: hydrogen.model, effort: "high" });
  });

  test("no preset, no thread: nothing is opened", async () => {
    const f = fakeCorgi({});
    const r = await startNewThread(f.runner, { id: 1, name: "w", cwd: "/w" }, "t", undefined as any, { exe: "/e/whistle", outbox: join(f.dir, "outbox") });
    expect(r).toMatchObject({ ok: false, error: "NoPreset" });
    expect(f.calls()).toEqual([]);
  });

  test("a refused tab removes the waiting launch file", async () => {
    const f = fakeCorgi({ "tab new": { code: 1, stderr: "corgi: NoWorkspace\n" } });
    const outbox = join(f.dir, "outbox");
    const r = await startNewThread(f.runner, { id: 9, name: "x", cwd: "/x" }, "t", opus, { exe: "/e/whistle", outbox });
    expect(r).toMatchObject({ ok: false, error: "NoWorkspace" });
    const file = /'([^']+\.json)'$/.exec(f.calls()[0].args[7])![1];
    expect(existsSync(file)).toBe(false);
  });

  test("an old plain-text prompt file starts nothing", () => {
    expect(() => readLaunch("just a prompt")).toThrow("NoPreset");
    expect(() => readLaunch(JSON.stringify({ agent: "sh", args: [], prompt: "x" }))).toThrow("BadLaunch");
    expect(() => readLaunch(JSON.stringify({ agent: "claude", args: [1], prompt: "x" }))).toThrow("BadLaunch");
  });

  test("launch-new reads the file, removes it, and becomes corgi agent AGENT FLAGS PROMPT", async () => {
    const f = fakeCorgi({ "tab new": { code: 0, stdout: "ok\n" } });
    await startNewThread(f.runner, { id: 1, name: "w", cwd: "/w" }, nasty, opus, { exe: "/e/whistle", outbox: join(f.dir, "outbox") });
    const file = /'([^']+\.json)'$/.exec(f.calls()[0].args[7])![1];
    const send = join(import.meta.dir, "send.ts");
    const p = Bun.spawn(["bun", "-e", `const { launchNew } = await import(${JSON.stringify(send)}); launchNew(${JSON.stringify(file)}, ${JSON.stringify(FAKE_CORGI)});`], {
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await p.exited).toBe(0);
    expect(existsSync(file)).toBe(false);
    const last = f.calls().at(-1)!;
    expect(last.args).toEqual(["agent", "claude", "--model", "claude-opus-5-5", "--effort", "high", nasty]);
  });
});

describe("read-only mode", () => {
  test("refuses every write and lets reads through", async () => {
    const f = fakeCorgi({});
    const ro = new ReadOnlyCorgi(f.runner);
    for (const a of [["message", "7", "--stdin"], ["pane", "send", "7", "x"], ["pane", "keys", "7", "esc"], ["pane", "wake", "7"], ["tab", "new"], ["focus", "7", "--viewer", "1"], ["action", "next"], ["workspace", "new", "x"]])
      expect((await ro.run(a, "x")).stderr).toContain("ReadOnlyMode");
    await ro.run(["list", "--json"]);
    await ro.run(["pane", "read", "7"]);
    expect(f.calls().map(c => c.args[0])).toEqual(["list", "pane"]);
  });
});
