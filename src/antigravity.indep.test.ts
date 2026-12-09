// Independent tests of Google Antigravity (`agy`) threads (README "Teach your agents", docs/reference.md
// "Presets", "Starting", "Who asked" and the summaries section): its presets carry the effort in the
// model id, a new thread gets its first prompt as one `--prompt-interactive=` argument, a thread outside
// a pane is known by ANTIGRAVITY_AGENT / ANTIGRAVITY_CONVERSATION_ID, and its step transcript is read for
// summaries and the thread's model. Expectations come from those documents, not the code. Program runs use
// a temporary state folder and the fake Corgi only.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CardStore, type Asker } from "./cards";
import { loadPresets, presetArgs, validatePresets, type Preset } from "./presets";
import { readStored } from "./proposals";
import { launchArgv, readLaunch, startNewThread } from "./send";
import { transcriptExcerpt, transcriptModel } from "./transcript";
import { cleanup, FAKE_CORGI, fakeCorgi, tmpDir } from "../test/helpers";

const EXE = resolve(import.meta.dir, "..", "whistle");
const SEND = resolve(import.meta.dir, "send.ts");
const dirs: string[] = [];
const dir = () => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach(cleanup));

/** Made-up ids, so nothing here pins the built-in list. */
const agy = (model: string, effort: string): Preset => ({ name: `agy ${model} ${effort}`, agent: "antigravity", model, effort });

describe("an Antigravity preset", () => {
  test("is a preset whose model id ends in its effort, and starts with that id as its only flag", () => {
    const p = agy("gemini-test-high", "high");
    expect(validatePresets({ presets: [p] }).presets).toEqual([p]);
    expect(presetArgs(p)).toEqual(["--model", "gemini-test-high"]);
  });

  // `-xhigh` ends in "high" as text: a check by `endsWith(effort)` would take it.
  const disagree: [string, string][] = [
    ["gemini-test-xhigh", "high"],
    ["gemini-test-high", "xhigh"],
    ["gemini-test-high", "low"],
    ["gemini-test", "high"],
  ];
  for (const [model, effort] of disagree)
    test(`whose id ${model} does not end in -${effort} is refused by the file check and never started`, () => {
      expect(() => validatePresets({ presets: [agy(model, effort)] })).toThrow();
      expect(() => presetArgs(agy(model, effort))).toThrow();
    });

  test("sits in a presets file beside Claude and Codex presets, which keep their own flags", () => {
    const f = join(dir(), "presets.json");
    const file = {
      presets: [
        { name: "C", agent: "claude", model: "claude-test", effort: "xhigh" },
        { name: "X", agent: "codex", model: "gpt-test", effort: "medium" },
        { name: "G", agent: "antigravity", model: "gemini-test-low", effort: "low" },
      ],
      default: "G",
    };
    writeFileSync(f, JSON.stringify(file));
    const loaded = loadPresets(f);
    expect(loaded.error).toBeNull();
    expect(loaded.source).toBe("file");
    expect(loaded.presets.presets.map(p => [p.agent, ...presetArgs(p)])).toEqual([
      ["claude", "--model", "claude-test", "--effort", "xhigh"],
      ["codex", "-m", "gpt-test", "-c", 'model_reasoning_effort="medium"'],
      ["antigravity", "--model", "gemini-test-low"],
    ]);
  });

  test("an agent Whistle does not know is still refused", () => {
    expect(() => validatePresets({ presets: [{ name: "G", agent: "gemini", model: "gemini-test-high", effort: "high" }] })).toThrow();
  });
});

describe("a stored new-thread proposal and an outbox launch file naming antigravity", () => {
  const stored = (agent: string) => ({
    kind: "new_thread",
    text: "Start on the map",
    verbatim: true,
    reason: "the user asked for Gemini",
    workspace: 1,
    workspace_name: "main",
    cwd: "/w",
    preset: { name: "Neon", agent, model: "gemini-test-high", effort: "high" },
  });

  test("are read back with their agent", () => {
    expect(readStored(stored("antigravity"))).toMatchObject({ kind: "new_thread", preset: { agent: "antigravity", model: "gemini-test-high", effort: "high" } });
    const launch = readLaunch(JSON.stringify({ agent: "antigravity", args: ["--model", "gemini-test-high"], prompt: "hello" }));
    expect(launch).toEqual({ agent: "antigravity", args: ["--model", "gemini-test-high"], prompt: "hello" });
  });

  test("with an unknown agent are refused", () => {
    expect(readStored(stored("gemini"))).toBeNull();
    expect(() => readLaunch(JSON.stringify({ agent: "gemini", args: [], prompt: "hello" }))).toThrow("BadLaunch");
  });
});

/** Runs launchNew(file, fake corgi) in its own process (it becomes `corgi agent …`), bounded. */
async function runLaunchNew(file: string, log: string): Promise<string[][]> {
  const code = `import { launchNew } from ${JSON.stringify(SEND)}; launchNew(process.env.T_FILE, process.env.T_CORGI);`;
  const p = Bun.spawn(["bun", "-e", code], {
    env: { PATH: process.env.PATH ?? "", HOME: dirname(log), T_FILE: file, T_CORGI: FAKE_CORGI, FAKE_CORGI_LOG: log },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => p.kill(9), 20_000);
  try {
    await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  } finally {
    clearTimeout(timer);
  }
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l).args as string[]) : [];
}

describe("a new Antigravity thread", () => {
  test("becomes `corgi agent antigravity --model ID --prompt-interactive=PROMPT`, the prompt one argument even with a leading dash and new lines", async () => {
    const work = dir();
    const f = fakeCorgi({});
    dirs.push(f.dir);
    const prompt = "-p --model gemini-other-low\nsecond line\n\n  third";
    const preset = agy("gemini-test-high", "high");
    const outcome = await startNewThread(f.runner, { id: 1, name: "main", cwd: work }, prompt, preset, { exe: "/opt/whistle/whistle", outbox: join(work, "outbox") });
    expect(outcome.ok).toBe(true);
    const files = readdirSync(join(work, "outbox"));
    expect(files.length).toBe(1);

    const calls = await runLaunchNew(join(work, "outbox", files[0]), join(work, "launch.log"));
    expect(calls).toEqual([["agent", "antigravity", "--model", "gemini-test-high", `--prompt-interactive=${prompt}`]]);
  }, 30_000);

  test("Claude keeps its old prompt form: a leading dash only after `--`", () => {
    expect(launchArgv("corgi", { agent: "claude", args: ["--model", "m", "--effort", "high"], prompt: "-x\ny" })).toEqual([
      "corgi", "agent", "claude", "--model", "m", "--effort", "high", "--", "-x\ny",
    ]);
    expect(launchArgv("corgi", { agent: "claude", args: [], prompt: "plain" })).toEqual(["corgi", "agent", "claude", "plain"]);
  });
});

// ---- who asks: real `whistle ask` / `whistle report` runs ----

/** Corgi's list: pane 7 runs a Claude session; headless session 5 is the Antigravity conversation conv-1. */
const LIST = JSON.stringify({
  ok: true,
  result: {
    panes: [{ id: 7, tab: 7, workspace: 1, cwd: "/w", agent: { provider: "claude", session: "s-7", name: "pane thread" } }],
    workspaces: [{ id: 1, name: "main", cwd: "/w" }],
    headless_sessions: [{ id: 5, workspace: 1, agent: { provider: "antigravity", session: "conv-1", name: "agy thread" } }],
  },
  viewers: [],
});

async function cli(args: string[], extra: Record<string, string>, stdin?: string) {
  const home = dir();
  const state = join(home, "state");
  const plan = join(home, "plan.json");
  writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: LIST, stderr: "" } }));
  const p = Bun.spawn([EXE, ...args], {
    cwd: home,
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: home,
      XDG_STATE_HOME: join(home, "xdg-state"),
      XDG_CONFIG_HOME: join(home, "xdg-config"),
      WHISTLE_STATE: state,
      WHISTLE_CORGI_BIN: FAKE_CORGI,
      FAKE_CORGI_PLAN: plan,
      FAKE_CORGI_LOG: join(home, "corgi.log"),
      ...extra,
    },
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => p.kill(9), 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    const id = stdout.trim();
    const card = new CardStore(state).find(id)?.card;
    if (!card) throw Error(`no card ${JSON.stringify(id)} was filed`);
    return card.from as Asker;
  } finally {
    clearTimeout(timer);
  }
}

const ASK = ["ask", "--kind", "chore", "--question", "Plug in the board?"];

describe("who asks, for an Antigravity thread", () => {
  test("outside a pane, its conversation id is the session, even with a Claude session id inherited from the shell", async () => {
    const from = await cli(ASK, { ANTIGRAVITY_CONVERSATION_ID: "conv-1", CLAUDE_CODE_SESSION_ID: "outer-claude" });
    expect(from).toMatchObject({ pane: null, headless: 5, provider: "antigravity", session: "conv-1", workspace: { id: 1, name: "main" } });
  }, 20_000);

  test("ANTIGRAVITY_AGENT alone marks a report as Antigravity's, and an inherited Codex thread id is not taken as its session", async () => {
    const from = await cli(["report", "--stdin"], { ANTIGRAVITY_AGENT: "1", CODEX_THREAD_ID: "outer-codex" }, "The build finished.\n");
    expect(from.pane).toBeNull();
    expect(from.provider).toBe("antigravity");
    expect(from.session).not.toBe("outer-codex");
  }, 20_000);

  test("in a Corgi pane, the pane's provider and session win over the environment", async () => {
    const from = await cli(ASK, { CORGI_PANE: "7", ANTIGRAVITY_AGENT: "1", ANTIGRAVITY_CONVERSATION_ID: "conv-1" });
    expect(from).toMatchObject({ pane: 7, provider: "claude", session: "s-7" });
  }, 20_000);
});

// ---- the step transcript ----

const step = (o: Record<string, unknown>) => JSON.stringify({ status: "DONE", ...o });
const TRANSCRIPT = [
  step({ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "SYSTEM-SETUP-TEXT" }),
  step({ step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", content: "<USER_REQUEST>\nSketch the harbour map.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>META-ONE</ADDITIONAL_METADATA>" }),
  '{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"<USER_REQUEST>TRUNCATED-LINE',
  step({ step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-test-low", content: "I will start with the coast." }),
  step({ step_index: 4, source: "MODEL", type: "GENERIC", content: "TOOL-OUTPUT-TEXT" }),
  step({ step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-test-low", tool_calls: [{ name: "draw" }] }),
  step({ step_index: 6, source: "USER_EXPLICIT", type: "USER_INPUT", content: "<USER_REQUEST>Add the lighthouse too.</USER_REQUEST>" }),
  step({ step_index: 7, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-test-high", content: "The map has its lighthouse." }),
  step({ step_index: 8, source: "SYSTEM", type: "SYSTEM_MESSAGE", model: "not-a-planner", content: "SYSTEM-NOTE-TEXT" }),
  "",
].join("\n");

describe("an Antigravity transcript", () => {
  test("gives the user's requests unwrapped and the model's replies, without tool or system steps, past a malformed line", async () => {
    const f = join(dir(), "transcript.jsonl");
    writeFileSync(f, TRANSCRIPT);
    const ex = await transcriptExcerpt("antigravity", f);
    expect(ex).not.toBeNull();
    const text = ex!.text;
    expect(text).toContain("Sketch the harbour map.");
    expect(text).toContain("Add the lighthouse too.");
    expect(text).toContain("The map has its lighthouse.");
    for (const absent of ["USER_REQUEST", "ADDITIONAL_METADATA", "META-ONE", "TRUNCATED-LINE", "TOOL-OUTPUT-TEXT", "SYSTEM-SETUP-TEXT", "SYSTEM-NOTE-TEXT"])
      expect(text).not.toContain(absent);
  });

  test("names the newest planner response's model as the thread's model, not a later system step's", async () => {
    const f = join(dir(), "transcript.jsonl");
    writeFileSync(f, TRANSCRIPT);
    expect(await transcriptModel("antigravity", f)).toBe("gemini-test-high");
  });
});
