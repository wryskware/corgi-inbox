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
}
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
export const DISPATCH_MODEL = setting("DISPATCH_MODEL", "ROUTE_MODEL") || "claude-sonnet-5-5";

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
  const args = [
    "--print",
    "--output-format",
    "json",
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
    try {
      const [out, err, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      if (cancelled) throw Error("ModelCancelled");
      if (timedOut) throw Error("ModelTimeout");
      let v: any;
      try {
        v = JSON.parse(out);
      } catch {
        throw Error(`ModelFailed: exit ${code}: ${(err || out).trim().slice(0, 200)}`);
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
      clearTimeout(timer);
      r.signal?.removeEventListener("abort", onAbort);
    }
  };
}
