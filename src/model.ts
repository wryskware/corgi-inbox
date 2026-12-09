//! The one model interface: a request in, structured JSON out. `claudeCli`
//! runs Claude Code in print mode; another CLI can replace it by providing
//! a different `ModelFn`.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setting, stateDir } from "./paths";

export interface ModelRequest {
  model: string;
  /** Instructions; the prompt carries untrusted data, fenced. */
  system: string;
  prompt: string;
  schema: object;
  timeoutMs: number;
  /** Effort level; "low" when not given. */
  effort?: string;
  /** Read-only file tools to allow (a subset of READ_TOOLS). None when not given. */
  tools?: string[];
  /** Folders the read tools may look in, besides the empty working folder. */
  dirs?: string[];
  /** Stops the call: the process group is killed and the call throws ModelCancelled. */
  signal?: AbortSignal;
  /** What the run reported about itself, when it ends with a result. */
  onMeta?: (m: ModelMeta) => void;
  /** What the model is doing, as it goes. With it the call asks Claude Code for its line-by-line output. */
  onActivity?: (a: Activity) => void;
}

/** What the model is doing at the moment, as far as its output shows. */
export type Activity =
  | { kind: "thinking" }
  | { kind: "reading"; what: string } // a file path, "" when not known yet
  | { kind: "searching"; what: string } // a pattern, "" when not known yet
  | { kind: "listing"; what: string } // a glob pattern, "" when not known yet
  | { kind: "writing" }; // the answer
export interface ModelMeta {
  turns: number | null;
  costUsd: number | null;
  durationMs: number | null;
}

/** The only tools a model call may ever have: they read files and nothing else. */
export const READ_TOOLS = ["Read", "Grep", "Glob"] as const;
/** Named as denied as well, in case a later Claude adds one to a list. */
const DENIED_TOOLS = ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task", "Skill", "SlashCommand"];
export type ModelFn = (r: ModelRequest) => Promise<unknown>;

export const SUMMARY_MODEL = setting("SUMMARY_MODEL", "CARD_MODEL") || "claude-haiku-5-5";

/** Variables that tie a process to a Corgi pane or a Claude Code session.
 * With them the call could report to Corgi as an agent or nest under a session. */
const sessionVars = [
  "CORGI_PANE",
  "CORGI_SOCKET",
  "CORGI_BIN",
  "CORGI_VIEWER",
  "CORGI_HEADLESS_ID",
  "CORGI_APP_EXE",
  "CORGI_HANDOFF_RESERVED_FDS",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_KIND",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "AI_AGENT",
];

export function scrubEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (sessionVars.includes(k) || k.startsWith("CORGI_")) continue;
    out[k] = v;
  }
  return out;
}

/** Claude Code's arguments for one sessionless structured call, as Corgi's
 * own summariser runs it, in plain print mode. Without `tools` it has no tools
 * at all. With `tools` it gets only the read tools named (Read, Grep, Glob),
 * confined to the empty working folder and `dirs`; every other tool is denied,
 * and `dontAsk` refuses anything not allowed instead of asking. */
export function claudeArgs(r: ModelRequest): string[] {
  const tools = (r.tools ?? []).filter(t => (READ_TOOLS as readonly string[]).includes(t));
  // With a listener the run prints one JSON line per step (`--verbose` is required
  // for that in print mode); without one the arguments are as they always were.
  const format = r.onActivity ? ["stream-json", "--verbose", "--include-partial-messages"] : ["json"];
  const args = [
    "--print",
    "--output-format",
    ...format,
    "--model",
    r.model,
    "--system-prompt",
    r.system,
    "--json-schema",
    JSON.stringify(r.schema),
    "--safe-mode",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--tools",
    tools.join(","),
    "--disable-slash-commands",
    "--no-session-persistence",
    "--effort",
    r.effort ?? "low",
  ];
  if (tools.length) {
    args.push("--restricted", "--permission-mode", "dontAsk", "--allowedTools", tools.join(","), "--disallowedTools", DENIED_TOOLS.join(","));
    for (const d of r.dirs ?? []) args.push("--add-dir", d);
  }
  return args;
}

/** One step of activity, with the tool call it belongs to (when it is one). */
export interface Step {
  a: Activity;
  call: string | null;
}

const isThought = (t: unknown) => t === "thinking" || t === "redacted_thinking" || t === "text";

/** A tool call as an activity. `input` is null where the call's input is not known yet. */
function toolActivity(name: unknown, input: any): Activity {
  const s = (k: string) => (typeof input?.[k] === "string" ? input[k] : "");
  if (name === "Read") return { kind: "reading", what: s("file_path") };
  if (name === "Grep") return { kind: "searching", what: s("pattern") };
  if (name === "Glob") return { kind: "listing", what: s("pattern") };
  if (name === "StructuredOutput") return { kind: "writing" };
  return { kind: "thinking" };
}

/** What one parsed line of `--output-format stream-json` says the main run is
 * doing, in order (an `assistant` line can hold several blocks). `answers`
 * keeps the ids of the StructuredOutput calls: their results mean the answer is
 * given, not that the model goes on thinking. Lines of a sub-run, and kinds not
 * named here, give nothing. */
export function lineSteps(v: any, answers: Set<string>): Step[] {
  if (!v || typeof v !== "object" || v.parent_tool_use_id != null) return [];
  const id = (b: any) => (typeof b?.id === "string" ? b.id : null);
  if (v.type === "stream_event") {
    const e = v.event;
    if (e?.type !== "content_block_start") return [];
    const b = e.content_block;
    if (isThought(b?.type)) return [{ a: { kind: "thinking" }, call: null }];
    if (b?.type !== "tool_use") return [];
    if (b.name === "StructuredOutput" && id(b)) answers.add(id(b)!);
    return [{ a: toolActivity(b.name, null), call: id(b) }];
  }
  const content = v.message?.content;
  if (!Array.isArray(content)) return [];
  if (v.type === "assistant") {
    const out: Step[] = [];
    for (const b of content) {
      if (isThought(b?.type)) out.push({ a: { kind: "thinking" }, call: null });
      else if (b?.type === "tool_use") {
        if (b.name === "StructuredOutput" && id(b)) answers.add(id(b)!);
        out.push({ a: toolActivity(b.name, b.input), call: id(b) });
      }
    }
    return out;
  }
  if (v.type === "user" && content.some((b: any) => b?.type === "tool_result" && !answers.has(b.tool_use_id))) return [{ a: { kind: "thinking" }, call: null }];
  return [];
}

/** Reports activity from parsed lines: the same twice in a row once, and never
 * an unknown `what` for a tool call whose `what` was already given. A listener
 * that throws is ignored; nothing is reported once `live()` says the call is over. */
function reporter(on: (a: Activity) => void, live: () => boolean): (v: unknown) => void {
  const answers = new Set<string>();
  const known = new Set<string>();
  let last = "";
  return v => {
    for (const { a, call } of lineSteps(v, answers)) {
      const what = "what" in a ? a.what : "";
      if (call && known.has(call) && !what) continue;
      if (call && what) known.add(call);
      const key = `${a.kind}\u0000${what}`;
      if (key === last || !live()) continue;
      last = key;
      try {
        on(a);
      } catch {}
    }
  };
}

/** Reads a stream to its end, calling `f` with each line as it completes (the
 * last one also without a final new line), and returns the whole text. A line or
 * a character split across reads is put back together. */
async function eachLine(stream: ReadableStream<Uint8Array>, f: (line: string) => void): Promise<string> {
  const dec = new TextDecoder();
  const reader = stream.getReader();
  let all = "",
    rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    const s = done ? dec.decode() : dec.decode(value, { stream: true });
    all += s;
    let start = 0;
    for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", start)) {
      f(rest + s.slice(start, i));
      rest = "";
      start = i + 1;
    }
    rest += s.slice(start);
    if (done) break;
  }
  if (rest) f(rest);
  return all;
}

/** Runs `claude` from an empty folder, in its own session (`setsid`): no
 * controlling terminal and out of this pane's foreground job, which is where
 * Corgi looks for an agent process. Session variables are cleared. */
export function claudeCli(bin = setting("CLAUDE") || "claude"): ModelFn {
  const cwd = join(stateDir(), "empty");
  return async r => {
    mkdirSync(cwd, { recursive: true });
    if (r.signal?.aborted) throw Error("ModelCancelled");
    const p = Bun.spawn(["setsid", bin, ...claudeArgs(r)], {
      cwd,
      env: scrubEnv(process.env),
      stdin: new Blob([r.prompt]),
      stdout: "pipe",
      stderr: "pipe",
    });
    // `setsid` execs in place, so the child leads its own process group: kill
    // the group, which takes any search the call started with it.
    const kill = () => {
      try {
        process.kill(-p.pid, "SIGTERM");
      } catch {
        p.kill();
      }
    };
    let timedOut = false;
    let cancelled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, r.timeoutMs);
    const onAbort = () => {
      cancelled = true;
      kill();
    };
    r.signal?.addEventListener("abort", onAbort, { once: true });
    let over = false;
    const report = r.onActivity ? reporter(r.onActivity, () => !over && !cancelled && !timedOut) : null;
    // The run's result is its `result` line (the last, if more than one); every
    // other line is activity or nothing. Lines that are not JSON are skipped.
    let result: any = null;
    const onLine = (line: string) => {
      const t = line.trim();
      if (!t.startsWith("{")) return;
      let v: any;
      try {
        v = JSON.parse(t);
      } catch {
        return;
      }
      if (v?.type === "result") result = v;
      else report?.(v);
    };
    try {
      const [out, err, code] = await Promise.all([eachLine(p.stdout, onLine), new Response(p.stderr).text(), p.exited]);
      over = true;
      if (cancelled) throw Error("ModelCancelled");
      if (timedOut) throw Error("ModelTimeout");
      // No result line: the plain `json` format, which may span lines. A run that ended on one
      // line of another kind (its start, say) gave no result at all.
      let v: any = result;
      if (v === null) {
        try {
          v = JSON.parse(out);
        } catch {
          v = null;
        }
        const other = v && typeof v === "object" && typeof v.type === "string" && v.type !== "result";
        if (!v || typeof v !== "object" || other) throw Error(`ModelFailed: exit ${code}: ${(err || out).trim().slice(0, 200)}`);
      }
      r.onMeta?.({
        turns: typeof v.num_turns === "number" ? v.num_turns : null,
        costUsd: typeof v.total_cost_usd === "number" ? v.total_cost_usd : null,
        durationMs: typeof v.duration_ms === "number" ? v.duration_ms : null,
      });
      if (v.is_error || v.subtype !== "success") throw Error(`ModelFailed: ${String(v.result ?? v.subtype).slice(0, 200)}`);
      if (v.structured_output == null) throw Error("ModelFailed: no structured output");
      return v.structured_output;
    } finally {
      over = true;
      clearTimeout(timer);
      r.signal?.removeEventListener("abort", onAbort);
    }
  };
}
