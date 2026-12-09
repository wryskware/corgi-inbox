// Independent tests of the model call read line by line (PROGRESS P1 to P5).
// Expectations come from the requirements and the shape of Claude Code's
// `stream-json` lines, not from the code:
// - with a listener the call asks for `stream-json --verbose
//   --include-partial-messages`; without one the arguments are exactly those
//   of before the change (written out below by hand);
// - the run's answer is `structured_output` of the last line whose `type` is
//   "result", wherever it stands; `is_error: true`, a subtype other than
//   success, or no `structured_output` fail as before; with no result line the
//   whole output is one JSON object (the plain `json` format) or the call fails
//   with `ModelFailed: exit N: …`;
// - lines that are not JSON, or of kinds not named, are skipped;
// - activity is reported for the main run only, in order, never twice in a
//   row, never an empty `what` after the known one for the same tool call;
// - a throwing listener stops nothing; a cancel or a timeout in mid-stream
//   kills the process group, rejects, and nothing is reported after.
// Each call runs a stand-in `claude` (a sh script in a temp folder); the real
// program is never run.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, tmpDir } from "../test/helpers";
import { claudeArgs, claudeCli, type Activity, type ModelMeta, type ModelRequest } from "./model";

let root = "";
let oldState: string | undefined;
let n = 0;
beforeAll(() => {
  root = tmpDir();
  oldState = process.env.WHISTLE_STATE;
  process.env.WHISTLE_STATE = join(root, "state");
});
afterAll(() => {
  if (oldState === undefined) delete process.env.WHISTLE_STATE;
  else process.env.WHISTLE_STATE = oldState;
  cleanup(root);
});

const REQ: ModelRequest = { model: "model-x", system: "be brief", prompt: "the question", schema: { type: "object" }, timeoutMs: 10_000 };

/** A stand-in `claude`: a sh script with `body` as its lines. Returns its path. */
function standIn(body: string): string {
  const bin = join(root, `claude-${++n}`);
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
}
/** A sh line printing `s` and a new line. */
const say = (s: string) => {
  if (s.includes("'")) throw Error("a stand-in line may not hold a single quote");
  return `printf '%s\\n' '${s}'`;
};
const line = (v: object) => say(JSON.stringify(v));
/** A stand-in that prints these lines, in order. */
const printing = (...lines: (object | string)[]) => standIn(lines.map(l => (typeof l === "string" ? l : line(l))).join("\n"));

// Claude Code's lines, as the requirement shows them.
const start = (block: object, parent: string | null = null) => ({ type: "stream_event", parent_tool_use_id: parent, event: { type: "content_block_start", index: 0, content_block: block } });
const assistant = (blocks: object[], parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { id: "msg", content: blocks } });
const toolResult = (id: string, parent: string | null = null) => ({ type: "user", parent_tool_use_id: parent, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "…" }] } });
const use = (id: string, name: string, input: object = {}) => ({ type: "tool_use", id, name, input });
const result = (out: unknown, over: object = {}) => ({ type: "result", subtype: "success", is_error: false, num_turns: 3, duration_ms: 8123, total_cost_usd: 0.01, result: "done", structured_output: out, ...over });

/** Runs the stand-in with a recording listener. */
async function run(bin: string, over: Partial<ModelRequest> = {}) {
  const seen: Activity[] = [];
  const value = await claudeCli(bin)({ ...REQ, onActivity: a => seen.push(a), ...over });
  return { value, seen };
}

describe("the arguments", () => {
  // Before the change (5dc8f22) the call was always plain `json` with exactly these arguments.
  const BEFORE_NO_TOOLS = [
    "--print", "--output-format", "json", "--model", "model-x", "--system-prompt", "be brief", "--json-schema", '{"type":"object"}',
    "--safe-mode", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--tools", "",
    "--disable-slash-commands", "--no-session-persistence", "--effort", "low",
  ];
  const withTools: ModelRequest = { ...REQ, effort: "medium", tools: ["Read", "Grep", "Glob"], dirs: ["/w/a", "/w/b"] };
  const BEFORE_TOOLS = [
    "--print", "--output-format", "json", "--model", "model-x", "--system-prompt", "be brief", "--json-schema", '{"type":"object"}',
    "--safe-mode", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--tools", "Read,Grep,Glob",
    "--disable-slash-commands", "--no-session-persistence", "--effort", "medium",
    "--restricted", "--permission-mode", "dontAsk", "--allowedTools", "Read,Grep,Glob",
    "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Agent,Task,Skill,SlashCommand",
    "--add-dir", "/w/a", "--add-dir", "/w/b",
  ];
  /** Flags followed by their value: no other argument may come between. */
  const TAKES_VALUE = new Set(["--output-format", "--model", "--system-prompt", "--json-schema", "--setting-sources", "--mcp-config", "--tools", "--effort", "--permission-mode", "--allowedTools", "--disallowedTools", "--add-dir"]);

  test("without a listener the arguments are exactly those of before, with tools or without", () => {
    expect(claudeArgs(REQ)).toEqual(BEFORE_NO_TOOLS);
    expect(claudeArgs(withTools)).toEqual(BEFORE_TOOLS);
  });

  test("with a listener: stream-json, --verbose and --include-partial-messages, and every other argument as before, in order", () => {
    for (const [r, before] of [
      [REQ, BEFORE_NO_TOOLS],
      [withTools, BEFORE_TOOLS],
    ] as const) {
      const a = claudeArgs({ ...r, onActivity: () => {} });
      expect(a[a.indexOf("--output-format") + 1]).toBe("stream-json");
      for (const f of ["--verbose", "--include-partial-messages"]) {
        expect(a.filter(x => x === f)).toHaveLength(1);
        expect(TAKES_VALUE.has(a[a.indexOf(f) - 1])).toBe(false); // not wedged between a flag and its value
      }
      const rest = a.filter(x => x !== "--verbose" && x !== "--include-partial-messages");
      expect(rest).toEqual(before.map(x => (x === "json" ? "stream-json" : x)));
    }
  });
});

describe("the result", () => {
  test("comes from the result line even when lines follow it; with several, the last; onMeta has its figures", async () => {
    let meta: ModelMeta | null = null;
    const bin = printing(
      { type: "system", subtype: "init", tools: ["Read"] },
      result({ n: 1 }, { num_turns: 1 }),
      assistant([{ type: "text", text: "after" }]),
      "printf 'not json after the result\\n'",
      result({ n: 2 }, { num_turns: 5, duration_ms: 900, total_cost_usd: 0.25 }),
      { type: "system", subtype: "status" },
    );
    const { value } = await run(bin, { onMeta: m => (meta = m) });
    expect(value).toEqual({ n: 2 });
    expect(meta!).toEqual({ turns: 5, costUsd: 0.25, durationMs: 900 });
  });

  test("a result line with is_error true fails with its text, even when it says success; onMeta still has its figures", async () => {
    let meta: ModelMeta | null = null;
    const bin = printing(start({ type: "thinking" }), result({ n: 1 }, { is_error: true, result: "Not logged in", num_turns: 0 }));
    await expect(run(bin, { onMeta: m => (meta = m) })).rejects.toThrow("ModelFailed: Not logged in");
    expect(meta!).toEqual({ turns: 0, costUsd: 0.01, durationMs: 8123 });
  });

  test("a result line of another subtype fails", async () => {
    const bin = printing(result(undefined, { subtype: "error_max_turns", is_error: false, result: undefined }));
    await expect(run(bin)).rejects.toThrow("ModelFailed: error_max_turns");
  });

  test("a result line without structured_output fails, even with the answer in a StructuredOutput call before it", async () => {
    const bin = printing(assistant([use("t9", "StructuredOutput", { n: 7 })]), toolResult("t9"), result(undefined));
    await expect(run(bin)).rejects.toThrow("ModelFailed: no structured output");
  });

  test("lines that are not JSON, or JSON of other kinds and shapes, are skipped and never fail the call", async () => {
    const bin = printing(
      "printf 'Warning: something on stdout\\n'",
      "printf '\\n'",
      "printf '{ broken json\\n'",
      "printf '[1, 2, 3]\\n'",
      "printf 'null\\n'",
      { type: "mystery", parent_tool_use_id: null },
      { type: "stream_event", parent_tool_use_id: null },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start" } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"file_pa' } } },
      { type: "assistant", parent_tool_use_id: null, message: null },
      { type: "assistant", parent_tool_use_id: null, message: { content: "a string, not blocks" } },
      { type: "assistant", parent_tool_use_id: null, message: { content: [null, 3, { type: "tool_use" }] } },
      { type: "user", parent_tool_use_id: null, message: { content: "the prompt as text" } },
      result({ ok: true }),
    );
    const { value } = await run(bin);
    expect(value).toEqual({ ok: true });
  });

  test("with no result line the whole output is one object (plain json, spread over lines), with a listener or without", async () => {
    const pretty = `cat <<'EOF'\n{\n  "type": "result",\n  "subtype": "success",\n  "is_error": false,\n  "num_turns": 2,\n  "structured_output": {\n    "say": "hi"\n  }\n}\nEOF`;
    let meta: ModelMeta | null = null;
    expect(await claudeCli(standIn(pretty))({ ...REQ, onMeta: m => (meta = m) })).toEqual({ say: "hi" });
    expect(meta!).toEqual({ turns: 2, costUsd: null, durationMs: null });
    expect((await run(standIn(pretty))).value).toEqual({ say: "hi" });
  });

  test("a stream that ends without a result line fails as before: exit code and what the program said", async () => {
    const bin = standIn([line({ type: "system", subtype: "init" }), line(start({ type: "thinking" })), "echo 'overloaded, try later' >&2", "exit 2"].join("\n"));
    const seen: Activity[] = [];
    await expect(claudeCli(bin)({ ...REQ, onActivity: a => seen.push(a) })).rejects.toThrow("ModelFailed: exit 2: overloaded, try later");
    expect(seen).toEqual([{ kind: "thinking" }]);
  });
});

describe("activity", () => {
  test("a realistic run: thinking, a Read and its path, going on after the result, a Grep, a Glob, the answer; in order, once each", async () => {
    const bin = printing(
      { type: "system", subtype: "init", tools: ["Glob", "Grep", "Read", "StructuredOutput"] },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: {} } },
      start({ type: "thinking", thinking: "" }),
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } } },
      assistant([{ type: "thinking", thinking: "hm" }]),
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 0 } },
      start(use("toolu_1", "Read")),
      assistant([use("toolu_1", "Read", { file_path: "/work/app/src/app.ts" })]),
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_stop" } },
      toolResult("toolu_1"),
      // The next turn; this line has no parent_tool_use_id at all: still the main run.
      { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
      assistant([{ type: "text", text: "Let me search." }]),
      start(use("toolu_2", "Grep")),
      assistant([use("toolu_2", "Grep", { pattern: "gauge", path: "/work" })]),
      toolResult("toolu_2"),
      start(use("toolu_3", "Glob")),
      assistant([use("toolu_3", "Glob", { pattern: "src/**/*.ts" })]),
      toolResult("toolu_3"),
      start(use("toolu_4", "StructuredOutput")),
      assistant([use("toolu_4", "StructuredOutput", { say: "in the wrong place" })]),
      toolResult("toolu_4"),
      result({ say: "It is in app.ts." }),
    );
    const { value, seen } = await run(bin);
    expect(value).toEqual({ say: "It is in app.ts." });
    expect(seen).toEqual([
      { kind: "thinking" },
      { kind: "reading", what: "" },
      { kind: "reading", what: "/work/app/src/app.ts" },
      { kind: "thinking" },
      { kind: "searching", what: "" },
      { kind: "searching", what: "gauge" },
      { kind: "thinking" },
      { kind: "listing", what: "" },
      { kind: "listing", what: "src/**/*.ts" },
      { kind: "thinking" },
      { kind: "writing" },
    ]);
  });

  test("without partial messages (assistant lines only) activity still comes; another tool counts as thinking; a missing or non-string input gives an empty what", async () => {
    const bin = printing(
      assistant([use("a", "Read", { file_path: "/one.ts" })]),
      assistant([use("b", "Read", { file_path: 42 })]),
      assistant([use("c", "Grep", {})]),
      assistant([use("d", "TodoWrite", { todos: [] })]),
      assistant([{ type: "redacted_thinking", data: "x" }, use("e", "Glob", { pattern: "*.md" })]),
      result({}),
    );
    const { seen } = await run(bin);
    expect(seen).toEqual([
      { kind: "reading", what: "/one.ts" },
      { kind: "reading", what: "" },
      { kind: "searching", what: "" },
      { kind: "thinking" },
      { kind: "listing", what: "*.md" },
    ]);
  });

  test("the same activity twice in a row once; a late start line never blanks a known what; a new call of the same tool does start empty", async () => {
    const bin = printing(
      start(use("r1", "Read")),
      assistant([use("r1", "Read", { file_path: "/a.ts" })]),
      start(use("r1", "Read")), // a repeat of r1's start after its full input: not an unknown what
      assistant([use("r1", "Read", { file_path: "/a.ts" })]),
      toolResult("r1"),
      start(use("r2", "Read")), // a second Read: its path is not known yet
      assistant([use("r2", "Read", { file_path: "/b.ts" })]),
      assistant([use("r3", "Read", { file_path: "/b.ts" })]), // the same file again, straight after: once
      start({ type: "thinking" }),
      start({ type: "text" }),
      assistant([{ type: "thinking" }, { type: "text", text: "so" }]),
      result({}),
    );
    const { seen } = await run(bin);
    expect(seen).toEqual([
      { kind: "reading", what: "" },
      { kind: "reading", what: "/a.ts" },
      { kind: "thinking" },
      { kind: "reading", what: "" },
      { kind: "reading", what: "/b.ts" },
      { kind: "thinking" },
    ]);
  });

  test("a sub-run's lines (parent_tool_use_id set) give nothing", async () => {
    const bin = printing(
      start({ type: "thinking" }),
      start(use("s1", "Grep"), "toolu_main"),
      assistant([use("s1", "Grep", { pattern: "inner" })], "toolu_main"),
      toolResult("s1", "toolu_main"),
      assistant([use("s2", "StructuredOutput", { x: 1 })], "toolu_main"),
      result({ x: 2 }),
    );
    const { value, seen } = await run(bin);
    expect(value).toEqual({ x: 2 });
    expect(seen).toEqual([{ kind: "thinking" }]);
  });

  test("a listener that throws neither fails nor stops the call: later activity still comes", async () => {
    const bin = printing(start({ type: "thinking" }), assistant([use("g", "Grep", { pattern: "lake" })]), assistant([use("w", "StructuredOutput", {})]), result({ fine: true }));
    const seen: Activity[] = [];
    const value = await claudeCli(bin)({
      ...REQ,
      onActivity: a => {
        seen.push(a);
        if (seen.length === 1) throw Error("a broken listener");
      },
    });
    expect(value).toEqual({ fine: true });
    expect(seen).toEqual([{ kind: "thinking" }, { kind: "searching", what: "lake" }, { kind: "writing" }]);
  });

  test("lines and a character split across reads are put back together", async () => {
    // 湖 is \346\271\226: the Read line arrives in three pieces, the character split between two of them.
    const json = JSON.stringify(assistant([use("r", "Read", { file_path: "/w/湖.md" })]));
    const [head, tail] = json.split("湖");
    const bin = standIn(
      [
        `printf '%s' '${head}'`,
        "sleep 0.05",
        `printf '\\346\\271'`,
        "sleep 0.05",
        `printf '\\226%s\\n' '${tail}'`,
        line(result({ ok: 1 })),
      ].join("\n"),
    );
    const { value, seen } = await run(bin);
    expect(value).toEqual({ ok: 1 });
    expect(seen).toEqual([{ kind: "reading", what: "/w/湖.md" }]);
  });
});

/** Waits, bounded, until `pid` is gone. */
async function gone(pid: number, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    if (Date.now() > end) return false;
    await Bun.sleep(20);
  }
}

/** A stand-in that prints one thinking line, then waits on a child; on SIGTERM it prints a Read line and exits 0. */
function stubborn(): { bin: string; pidFile: string; childFile: string } {
  const d = join(root, `run-${++n}`);
  const pidFile = `${d}.pid`,
    childFile = `${d}.child`;
  const late = JSON.stringify(assistant([use("late", "Read", { file_path: "/after/the/end.ts" })]));
  const done = JSON.stringify(result({ too: "late" }));
  const bin = standIn(
    [
      `echo $$ > ${pidFile}`,
      `trap 'printf "%s\\n%s\\n" '"'"'${late}'"'"' '"'"'${done}'"'"'; exit 0' TERM`,
      "sleep 30 &",
      `echo $! > ${childFile}`,
      line(start({ type: "thinking" })),
      "wait",
      "wait",
    ].join("\n"),
  );
  return { bin, pidFile, childFile };
}

describe("cancel and timeout in mid-stream", () => {
  test("a cancel after the first activity rejects with ModelCancelled, ends the process and its child, and reports nothing after", async () => {
    const { bin, pidFile, childFile } = stubborn();
    const ac = new AbortController();
    const seen: Activity[] = [];
    let first!: () => void;
    const firstSeen = new Promise<void>(r => (first = r));
    const call = claudeCli(bin)({
      ...REQ,
      timeoutMs: 20_000,
      signal: ac.signal,
      onActivity: a => {
        seen.push(a);
        first();
      },
    });
    call.catch(() => {});
    await Promise.race([firstSeen, Bun.sleep(5000).then(() => Promise.reject(Error("no activity within 5 s")))]);
    const t0 = Date.now();
    ac.abort();
    await expect(call).rejects.toThrow("ModelCancelled");
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(seen).toEqual([{ kind: "thinking" }]);
    expect(existsSync(childFile)).toBe(true);
    expect(await gone(Number(readFileSync(pidFile, "utf8")))).toBe(true);
    expect(await gone(Number(readFileSync(childFile, "utf8")))).toBe(true);
    expect(seen).toEqual([{ kind: "thinking" }]);
  });

  test("a timeout in mid-stream rejects with ModelTimeout, ends the process, and reports nothing after", async () => {
    const { bin, pidFile, childFile } = stubborn();
    const seen: Activity[] = [];
    const t0 = Date.now();
    await expect(claudeCli(bin)({ ...REQ, timeoutMs: 400, onActivity: a => seen.push(a) })).rejects.toThrow("ModelTimeout");
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(seen).toEqual([{ kind: "thinking" }]);
    expect(await gone(Number(readFileSync(pidFile, "utf8")))).toBe(true);
    expect(await gone(Number(readFileSync(childFile, "utf8")))).toBe(true);
  });
});
