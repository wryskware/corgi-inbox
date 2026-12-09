// Independent tests of starting a new thread on a preset (docs/design/PLAN-redesign.md, "Presets and
// starting a thread", the outbox row of "State folder", and the owner's "New threads never start
// on default"). Replaces the old send_rule test of how a new thread starts.
// startNewThread runs against the fake Corgi; launchNew runs in its own process (it becomes
// `corgi agent …` and never returns), also against the fake Corgi. No real Corgi, no model.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { WorkspaceInfo } from "./dispatch";
import type { Preset } from "./presets";
import { launchNew, startNewThread } from "./send";
import { cleanup, FAKE_CORGI, fakeCorgi, tmpDir } from "../test/helpers";

const dirs: string[] = [];
const dir = () => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach(cleanup));

const SEND = resolve(import.meta.dir, "send.ts");
const preset: Preset = { name: "Test xhigh", agent: "claude", model: "claude-test-model-9", effort: "xhigh" };

/** Runs launchNew(file, fake corgi) in a child process, bounded; returns what the fake Corgi was asked. */
async function runLaunchNew(file: string, log: string): Promise<{ code: number; calls: string[][]; err: string }> {
  const code = `import { launchNew } from ${JSON.stringify(SEND)}; launchNew(process.env.T_FILE, process.env.T_CORGI);`;
  const p = Bun.spawn(["bun", "-e", code], {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", T_FILE: file, T_CORGI: FAKE_CORGI, FAKE_CORGI_LOG: log, WHISTLE_CLAUDE: "/nonexistent/claude" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => p.kill(9), 20_000);
  const err = await new Response(p.stderr).text();
  await new Response(p.stdout).text();
  const exit = await p.exited;
  clearTimeout(timer);
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(l => JSON.parse(l).args as string[])
    : [];
  return { code: exit, calls, err };
}

const awkward: [string, string][] = [
  ["quotes of both kinds", `say "hi" and 'bye', it's fine`],
  ["shell expansions", "run $(touch PWNED) and `touch PWNED` and ${HOME} and $HOME; rm -rf ~ | cat &"],
  ["new lines, tabs and other scripts", "line one\nline two\r\n\tindented — ünïcödé 🐕\n\nlast"],
  ["a leading dash", "-p --dangerously-skip-permissions do the thing"],
  ["what looks like the preset's own flags", "--model claude-haiku-5-5 --effort low"],
];

describe("a new thread on a preset", () => {
  for (const [what, text] of awkward)
    test(`starts the preset's agent on its model and effort, with a first prompt holding ${what} unchanged and never read as an option`, async () => {
      const work = dir();
      const outbox = join(work, "outbox");
      const ws: WorkspaceInfo = { id: 3, name: "cub", cwd: join(work, "project") };
      mkdirSync(ws.cwd);
      const f = fakeCorgi({});
      dirs.push(f.dir);

      // A shell that ran the text would create this file.
      const prompt = text.replaceAll("PWNED", join(work, "PWNED"));
      const outcome = await startNewThread(f.runner, ws, prompt, preset, { exe: "/opt/whistle/whistle", outbox });
      expect(outcome.ok).toBe(true);

      // The tab is opened once; the prompt reaches Corgi through neither its arguments nor its stdin.
      const tabCalls = f.calls();
      expect(tabCalls.length).toBe(1);
      for (const c of tabCalls) {
        for (const a of c.args) expect(a.includes(prompt)).toBe(false);
        expect(c.stdin.toString("utf8").includes(prompt)).toBe(false);
      }

      // One outbox file, readable by the owner only, named in the tab's command.
      const files = readdirSync(outbox);
      expect(files.length).toBe(1);
      const file = join(outbox, files[0]);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(tabCalls[0].args.some(a => a.includes(file))).toBe(true);

      // In the new tab: corgi agent claude --model ID --effort LEVEL … PROMPT.
      const log = join(work, "launch.log");
      const r = await runLaunchNew(file, log);
      expect(r.calls.length).toBe(1);
      const argv = r.calls[0];
      expect(argv.slice(0, 2)).toEqual(["agent", "claude"]);
      expect(argv[argv.length - 1]).toBe(prompt);
      const flags = argv.slice(2, argv.length - 1);
      expect(flags.indexOf("--model")).toBeGreaterThanOrEqual(0);
      expect(flags[flags.indexOf("--model") + 1]).toBe(preset.model);
      expect(flags.indexOf("--effort")).toBeGreaterThanOrEqual(0);
      expect(flags[flags.indexOf("--effort") + 1]).toBe(preset.effort);
      if (prompt.startsWith("-")) {
        // A leading dash is only safe after the end-of-options marker, which comes after the preset's flags.
        const dd = flags.lastIndexOf("--");
        expect(dd).toBeGreaterThan(flags.indexOf("--effort"));
      }

      // The outbox file is gone once read, and no shell ever ran the text.
      expect(existsSync(file)).toBe(false);
      expect(existsSync(join(work, "PWNED"))).toBe(false);
    }, 30_000);

  test("without a preset nothing is opened and nothing waits in the outbox", async () => {
    const work = dir();
    const outbox = join(work, "outbox");
    const f = fakeCorgi({});
    dirs.push(f.dir);
    const outcome = await startNewThread(f.runner, { id: 3, name: "cub", cwd: work }, "hello", undefined as unknown as Preset, {
      exe: "/opt/whistle/whistle",
      outbox,
    });
    expect(outcome.ok).toBe(false);
    expect(f.calls()).toEqual([]);
    expect(existsSync(outbox) ? readdirSync(outbox) : []).toEqual([]);
  });

  test("an outbox file that names no preset (a bare prompt, as the old tab wrote) starts no agent", async () => {
    const work = dir();
    const file = join(work, "old-prompt.txt");
    writeFileSync(file, "please start on the save system", { mode: 0o600 });
    const r = await runLaunchNew(file, join(work, "launch.log"));
    expect(r.calls.filter(a => a[0] === "agent")).toEqual([]);
    expect(r.code).not.toBe(0);
  }, 30_000);
});
