// The model call read as it goes: a stand-in `claude` script prints Claude
// Code's line-by-line output (with lines and characters split across writes),
// and the call gives the result line's answer and the activity in order.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, tmpDir } from "../test/helpers";
import { claudeArgs, claudeCli, type Activity, type ModelMeta, type ModelRequest } from "./model";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(cleanup));

const base: ModelRequest = { model: "m", system: "s", prompt: "p", schema: {}, timeoutMs: 20_000 };

/** A stand-in `claude` that runs `body` (sh), and the call made with it, its state folder in a temp folder. */
async function withClaude<T>(body: string, f: (call: ReturnType<typeof claudeCli>, d: string) => Promise<T>): Promise<T> {
  const d = tmpDir();
  dirs.push(d);
  const bin = join(d, "claude");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  const old = process.env.WHISTLE_STATE;
  process.env.WHISTLE_STATE = d;
  try {
    return await f(claudeCli(bin), d);
  } finally {
    if (old === undefined) delete process.env.WHISTLE_STATE;
    else process.env.WHISTLE_STATE = old;
  }
}

const out = (line: string) => `printf '%s\\n' '${line}'`;
const ev = (block: object) => out(JSON.stringify({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: block } }));
const said = (blocks: object[], parent: string | null = null) => out(JSON.stringify({ type: "assistant", parent_tool_use_id: parent, message: { content: blocks } }));
const toolResult = (id: string) => out(JSON.stringify({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: "…" }] } }));

describe("the call reads Claude Code's lines as they come", () => {
  test("the arguments ask for the lines only when someone listens", () => {
    const a = claudeArgs({ ...base, onActivity: () => {} });
    expect(a[a.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(a).toContain("--verbose");
    expect(a).toContain("--include-partial-messages");
    expect(claudeArgs({ ...base, onActivity: () => {} }).filter(x => x !== "--verbose" && x !== "--include-partial-messages" && x !== "stream-json")).toEqual(claudeArgs(base).filter(x => x !== "json"));
    expect(claudeArgs(base)).not.toContain("--verbose");
  });

  test("split lines and a split character still give the result; activity comes in order, once each, and a throwing listener stops nothing", async () => {
    const body = [
      out('{"type":"system","subtype":"init","tools":["Read"]}'),
      "printf 'not json at all\\n'",
      ev({ type: "thinking" }),
      said([{ type: "thinking", thinking: "hm" }]),
      ev({ type: "tool_use", id: "t1", name: "Read", input: {} }),
      "sleep 0.05",
      // The full Read call, cut mid-line and mid-character (é is \303\251).
      `printf '%s' '{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_pa'`,
      "sleep 0.05",
      "printf 'th\":\"/w/caf\\303'",
      "sleep 0.05",
      "printf '\\251.ts\"}}]}}\\n'",
      // A sub-run's line: not the main run's activity.
      said([{ type: "tool_use", id: "t8", name: "Grep", input: { pattern: "inner" } }], "t1"),
      toolResult("t1"),
      ev({ type: "tool_use", id: "t2", name: "Grep", input: {} }),
      said([{ type: "tool_use", id: "t2", name: "Grep", input: { pattern: "gauge" } }]),
      said([{ type: "tool_use", id: "t2", name: "Grep", input: { pattern: "gauge" } }]),
      ev({ type: "tool_use", id: "t3", name: "StructuredOutput", input: {} }),
      said([{ type: "tool_use", id: "t3", name: "StructuredOutput", input: { x: "wrong place" } }]),
      toolResult("t3"),
      `printf '%s' '{"type":"result","subtype":"success","is_error":false,"num_turns":3,"total_cost_usd":0.01,"duration_ms":812,"result":"","structured_output":{"x":"caf'`,
      "printf '\\303'",
      "sleep 0.05",
      "printf '\\251\"}}\\n'",
      out('{"type":"system","subtype":"after the result"}'),
    ].join("\n");
    const seen: Activity[] = [];
    let meta: ModelMeta | null = null;
    const v = await withClaude(body, call =>
      call({
        ...base,
        onMeta: m => (meta = m),
        onActivity: a => {
          seen.push(a);
          throw Error("a listener that breaks");
        },
      }),
    );
    expect(v).toEqual({ x: "café" });
    expect(meta!).toEqual({ turns: 3, costUsd: 0.01, durationMs: 812 });
    expect(seen).toEqual([
      { kind: "thinking" },
      { kind: "reading", what: "" },
      { kind: "reading", what: "/w/café.ts" },
      { kind: "thinking" },
      { kind: "searching", what: "" },
      { kind: "searching", what: "gauge" },
      { kind: "writing" },
    ]);
  });

  test("with no result line the whole output is read as one object, as before; a failure says so", async () => {
    const pretty = `cat <<'EOF'\n{\n  "subtype": "success",\n  "is_error": false,\n  "structured_output": { "ok": true }\n}\nEOF`;
    expect(await withClaude(pretty, call => call({ ...base, onActivity: () => {} }))).toEqual({ ok: true });
    await expect(withClaude("echo boom >&2\nexit 3", call => call(base))).rejects.toThrow("ModelFailed: exit 3: boom");
    const signedOut = out('{"type":"result","subtype":"success","is_error":true,"result":"Not logged in"}');
    await expect(withClaude(signedOut, call => call(base))).rejects.toThrow("ModelFailed: Not logged in");
  });

  test("a run that ends after one line that is not a result fails with what the program said", async () => {
    const started = `${out('{"type":"system","subtype":"init","tools":[]}')}\necho "the program stopped" >&2\nexit 1`;
    await expect(withClaude(started, call => call({ ...base, onActivity: () => {} }))).rejects.toThrow("ModelFailed: exit 1: the program stopped");
  });

  test("a cancel in mid-stream stops the call and everything it started, and nothing is reported after", async () => {
    const seen: Activity[] = [];
    await withClaude("", async (_, d) => {
      const pidFile = join(d, "child.pid");
      const bin = join(d, "claude");
      writeFileSync(bin, `#!/bin/sh\nsleep 30 &\necho $! > ${pidFile}\n${ev({ type: "thinking" })}\nwait\n${ev({ type: "text" })}\n`);
      const ac = new AbortController();
      const t0 = Date.now();
      const p = claudeCli(bin)({ ...base, signal: ac.signal, onActivity: a => seen.push(a) });
      for (let i = 0; i < 100 && !seen.length; i++) await Bun.sleep(20);
      expect(seen).toEqual([{ kind: "thinking" }]);
      ac.abort();
      await expect(p).rejects.toThrow("ModelCancelled");
      expect(Date.now() - t0).toBeLessThan(5_000);
      const child = Number(await Bun.file(pidFile).text());
      await Bun.sleep(100);
      expect(() => process.kill(child, 0)).toThrow();
    });
    expect(seen).toEqual([{ kind: "thinking" }]);
  });
});
