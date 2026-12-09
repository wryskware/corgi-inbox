//! The Corgi CLI, run as a child process. Every call goes through one binary,
//! chosen by `corgiBin`, so tests can put a fake `corgi` in its place.
import { basename } from "node:path";
import { setting } from "./paths";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Anything that runs `corgi ARGS` with optional stdin: the real CLI or a test double. */
export interface CorgiRunner {
  run(args: string[], stdin?: string, timeoutMs?: number): Promise<RunResult>;
}

/** Which `corgi` to run. `WHISTLE_CORGI_BIN` (or the old `CORGI_INBOX_BIN`) wins; then `CORGI_BIN`, except that
 * Corgi itself sets `CORGI_BIN` in every pane to its native hook sender
 * (`corgi-hook`), which is not the CLI; then `corgi` on PATH. */
export function corgiBin(env: Record<string, string | undefined> = process.env): string {
  const own = setting("CORGI_BIN", "BIN", env);
  if (own) return own;
  const b = env.CORGI_BIN;
  if (b && basename(b) !== "corgi-hook") return b;
  return "corgi";
}

export class CorgiCli implements CorgiRunner {
  constructor(readonly bin: string = corgiBin()) {}
  async run(args: string[], stdin?: string, timeoutMs = 30_000): Promise<RunResult> {
    const p = Bun.spawn([this.bin, ...args], {
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const timer = setTimeout(() => p.kill(), timeoutMs);
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---- read-only snapshots ----

export interface WatchAgent {
  pane: number | null;
  headless: number | null;
  title: string;
  provider: string | null;
  section: string;
  needs_input: boolean;
  unread: boolean;
  status: string;
  detail: string;
}
export interface WatchWorkspace {
  id: number;
  name: string;
  agents: WatchAgent[];
}
export interface WatchSummary {
  running: boolean;
  counts?: Record<string, number>;
  workspaces?: WatchWorkspace[];
}

export interface ListAgent {
  provider?: string;
  session?: string;
  transcript?: string;
  cwd?: string;
  name?: string;
  state?: string;
  attention?: string;
  changed_at?: number;
}
export interface ListPane {
  id: number;
  tab: number;
  workspace: number;
  cwd?: string;
  dormant?: boolean;
  exited?: boolean;
  agent: ListAgent | null;
}
export interface ListViewer {
  id: number;
  workspace: number;
  pane: number;
  active?: number;
}
export interface ListSnapshot {
  panes: ListPane[];
  workspaces: { id: number; name: string; cwd: string }[];
  headless: { id: number; workspace?: number | null; agent: ListAgent | null }[];
  viewers: ListViewer[];
}

/** The parts of `corgi list --json` this program uses. */
export function parseList(text: string): ListSnapshot {
  const v = JSON.parse(text);
  const r = v.result ?? {};
  const headless = Array.isArray(r.headless_sessions)
    ? r.headless_sessions.map((h: any) => ({
        id: Number(h.id),
        workspace: typeof h.workspace === "number" ? h.workspace : null,
        agent: h.agent ?? null,
      }))
    : [];
  return {
    panes: Array.isArray(r.panes) ? r.panes : [],
    workspaces: Array.isArray(r.workspaces)
      ? r.workspaces.map((w: any) => ({ id: w.id, name: w.name, cwd: w.cwd }))
      : [],
    headless,
    viewers: Array.isArray(v.viewers) ? v.viewers : Array.isArray(r.viewers) ? r.viewers : [],
  };
}

export async function list(corgi: CorgiRunner): Promise<ListSnapshot> {
  const r = await corgi.run(["list", "--json"]);
  if (r.code !== 0) throw Error(errorName(r) ?? "ListFailed");
  return parseList(r.stdout);
}

/** `corgi: NAME` on stderr, or `{"ok":false,"err":NAME}`. */
export function errorName(r: RunResult): string | null {
  const text = (r.stderr || r.stdout).trim();
  const m = /^corgi: ([A-Za-z]+)\s*$/m.exec(text);
  if (m) return m[1];
  try {
    const v = JSON.parse(text);
    if (v && v.ok === false && typeof v.err === "string") return v.err;
  } catch {}
  return text ? text.split("\n")[0] : null;
}

/** Follows `corgi watch --json`; each parsed line goes to `onSummary`.
 * Returns a stop function. Read-only. */
export function watch(
  bin: string,
  onSummary: (s: WatchSummary) => void,
  onEnd: (why: string) => void,
): () => void {
  const p = Bun.spawn([bin, "watch", "--json"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let stopped = false;
  (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of p.stdout as any as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        try {
          onSummary(JSON.parse(line));
        } catch {}
      }
    }
    const code = await p.exited;
    if (!stopped) onEnd(`corgi watch ended (exit ${code})`);
  })().catch(e => {
    if (!stopped) onEnd(String(e));
  });
  return () => {
    stopped = true;
    p.kill();
  };
}

/** The first summary `corgi watch --json` prints, then the watcher is stopped. */
export async function watchOnce(bin: string, timeoutMs = 10_000): Promise<WatchSummary> {
  return new Promise((resolve, reject) => {
    let stop: () => void = () => {};
    const timer = setTimeout(() => {
      stop();
      reject(Error("WatchTimeout"));
    }, timeoutMs);
    stop = watch(
      bin,
      s => {
        clearTimeout(timer);
        stop();
        resolve(s);
      },
      why => {
        clearTimeout(timer);
        reject(Error(why));
      },
    );
  });
}

/** Commands that only read Corgi. Under WHISTLE_READONLY=1 nothing else runs. */
export function readOnlyAllowed(args: string[]): boolean {
  const [a, b] = args;
  if (["list", "watch", "current", "help", "history", "--version"].includes(a)) return true;
  if (a === "pane" && b === "read") return true;
  if (a === "launcher" && b === "list") return true;
  return false;
}

/** Refuses every command that could change Corgi, and records what it refused. */
export class ReadOnlyCorgi implements CorgiRunner {
  refused: string[][] = [];
  constructor(readonly inner: CorgiRunner) {}
  async run(args: string[], stdin?: string, timeoutMs?: number): Promise<RunResult> {
    if (!readOnlyAllowed(args)) {
      this.refused.push(args);
      return { code: 1, stdout: "", stderr: "corgi: ReadOnlyMode\n" };
    }
    return this.inner.run(args, stdin, timeoutMs);
  }
}
