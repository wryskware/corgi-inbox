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
}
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

/** Claude Code's arguments for one tool-less, sessionless structured call,
 * as Corgi's own summariser runs it, in plain print mode. */
export function claudeArgs(r: ModelRequest): string[] {
  return [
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
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--effort",
    "low",
  ];
}

/** Runs `claude` from an empty folder, in its own session (`setsid`): no
 * controlling terminal and out of this pane's foreground job, which is where
 * Corgi looks for an agent process. Session variables are cleared. */
export function claudeCli(bin = setting("CLAUDE") || "claude"): ModelFn {
  const cwd = join(stateDir(), "empty");
  return async r => {
    mkdirSync(cwd, { recursive: true });
    const p = Bun.spawn(["setsid", bin, ...claudeArgs(r)], {
      cwd,
      env: scrubEnv(process.env),
      stdin: new Blob([r.prompt]),
      stdout: "pipe",
      stderr: "pipe",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill();
    }, r.timeoutMs);
    try {
      const [out, err, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      if (timedOut) throw Error("ModelTimeout");
      let v: any;
      try {
        v = JSON.parse(out);
      } catch {
        throw Error(`ModelFailed: exit ${code}: ${(err || out).trim().slice(0, 200)}`);
      }
      if (v.is_error || v.subtype !== "success") throw Error(`ModelFailed: ${String(v.result ?? v.subtype).slice(0, 200)}`);
      if (v.structured_output == null) throw Error("ModelFailed: no structured output");
      return v.structured_output;
    } finally {
      clearTimeout(timer);
    }
  };
}
