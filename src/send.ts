//! Everything that writes to Corgi. Nothing here runs without the owner's
//! confirming key: the screen (screen.ts) only asks for a send after
//! Enter on a proposal, and nothing here retries.
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { errorName, parseList, type CorgiRunner, type ListSnapshot } from "./corgi";
import type { Thread } from "./threads";
import type { WorkspaceInfo } from "./dispatch";
import { isAgent, presetArgs, type Agent, type Preset } from "./presets";
import { readLaunchTopic, type LaunchTopic } from "./spawn";

export type Outcome =
  | { ok: true; reply: string }
  | {
      ok: false;
      /** Corgi's error name, such as AgentBusy, or one of ours. */
      error: string;
      /** Shown to the owner. */
      message: string;
      /** DeliveryUnknown: it may have arrived; read the thread before sending again. */
      mayHaveArrived: boolean;
    };

/** What the owner is told for each error `corgi message` can give. */
export const errorText: Record<string, string> = {
  AgentBlocked: "it is waiting on a prompt; answer it there first",
  AgentBusy: "its composer holds a draft or it is still starting",
  AgentNotRunning: "it is not running",
  AmbiguousAgent: "the conversation runs in more than one session",
  DeliveryUnknown: "it may have arrived; read the thread before sending again",
  PasteUnsupported: "that program cannot take a multi-line paste",
  NoAgent: "there is no agent there",
  WakeTimeout: "it did not wake in time; nothing was sent",
  WakeFailed: "it could not be woken; nothing was sent",
  ReadOnlyMode: "read-only mode (WHISTLE_READONLY=1); nothing was changed",
  NoPreset: "a new thread needs a preset; nothing was started",
  UnsafePreset: "the preset's model or effort is not a plain word; nothing was started",
  UnknownAgent: "the preset names an agent Whistle cannot start; nothing was started",
};

function failed(error: string, raw = ""): Outcome {
  return {
    ok: false,
    error,
    message: `${error}: ${errorText[error] ?? (raw.trim().split("\n")[0].replace(/^corgi: /, "") || "failed")}`,
    mayHaveArrived: error === "DeliveryUnknown",
  };
}

/** The `corgi message` target for a thread. */
export function messageTarget(t: Pick<Thread, "pane" | "headless">): string {
  if (t.pane !== null) return String(t.pane);
  if (t.headless !== null) return `headless:${t.headless}`;
  throw Error("NoTarget");
}

export interface DeliverOptions {
  /** How long to wait for a woken thread, in ms. */
  wakeTimeoutMs?: number;
  /** Between looks at a waking thread, in ms. */
  wakePollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Whether a woken pane's agent is running again, from `corgi list`. */
export function awake(list: ListSnapshot, pane: number): boolean {
  const p = list.panes.find(x => x.id === pane);
  if (!p || p.dormant || p.exited) return false;
  const s = p.agent?.state;
  return s === "idle" || s === "working" || s === "done" || s === "blocked";
}

/** Delivers `text` to the thread exactly as given, once. A sleeping thread
 * is woken first and given a bounded time to run. Called only after the
 * owner's confirming Enter. */
export async function deliver(corgi: CorgiRunner, t: Thread, text: string, o: DeliverOptions = {}): Promise<Outcome> {
  const sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  if (t.dormant && t.pane !== null) {
    const w = await corgi.run(["pane", "wake", String(t.pane)]);
    if (w.code !== 0) return failed("WakeFailed", errorName(w) ?? "");
    const until = Date.now() + (o.wakeTimeoutMs ?? 30_000);
    for (;;) {
      const l = await corgi.run(["list", "--json"]);
      if (l.code === 0) {
        try {
          if (awake(parseList(l.stdout), t.pane)) break;
        } catch {}
      }
      if (Date.now() >= until) return failed("WakeTimeout");
      await sleep(o.wakePollMs ?? 500);
    }
  }
  const r = await corgi.run(["message", messageTarget(t), "--stdin"], text, 60_000);
  if (r.code === 0) return { ok: true, reply: r.stdout.trim() };
  return failed(errorName(r) ?? `exit ${r.code}`, r.stderr);
}

export type ViewerResult = { ok: true; viewer: number } | { ok: false; why: string };

/** The viewer showing this program's pane: the one whose selected pane it is.
 * With several, the one with the latest input (that is where the click came
 * from). Never a guess: no match means no viewer. */
export function findViewer(list: ListSnapshot, ownPane: number | null): ViewerResult {
  if (ownPane === null) return { ok: false, why: "not running in a Corgi pane (no CORGI_PANE)" };
  const showing = list.viewers.filter(v => v.pane === ownPane);
  if (showing.length === 0) return { ok: false, why: `no viewer is showing pane ${ownPane}` };
  if (showing.length === 1) return { ok: true, viewer: showing[0].id };
  const sorted = [...showing].sort((a, b) => (b.active ?? 0) - (a.active ?? 0));
  if ((sorted[0].active ?? 0) === (sorted[1].active ?? 0))
    return { ok: false, why: `viewers ${showing.map(v => v.id).join(", ")} all show pane ${ownPane}` };
  return { ok: true, viewer: sorted[0].id };
}

/** Moves the viewer showing this program to the thread. */
export async function goTo(corgi: CorgiRunner, t: Thread, ownPane: number | null): Promise<Outcome> {
  if (t.pane === null) return failed("NoPane", "a headless thread has no pane to show");
  const l = await corgi.run(["list", "--json"]);
  if (l.code !== 0) return failed(errorName(l) ?? "ListFailed");
  let found: ViewerResult;
  try {
    found = findViewer(parseList(l.stdout), ownPane);
  } catch {
    return failed("ListFailed");
  }
  if (!found.ok) return { ok: false, error: "NoViewer", message: `can't tell which viewer: ${found.why}`, mayHaveArrived: false };
  const r = await corgi.run(["focus", String(t.pane), "--viewer", String(found.viewer)]);
  if (r.code !== 0) return failed(errorName(r) ?? `exit ${r.code}`, r.stderr);
  return { ok: true, reply: `showing pane ${t.pane} in viewer ${found.viewer}` };
}

/** Opens a picture in Corgi's own image view, in the viewer showing this program. */
export async function openImage(corgi: CorgiRunner, path: string, ownPane: number | null): Promise<Outcome> {
  const l = await corgi.run(["list", "--json"]);
  if (l.code !== 0) return failed(errorName(l) ?? "ListFailed");
  let found: ViewerResult;
  try {
    found = findViewer(parseList(l.stdout), ownPane);
  } catch {
    return failed("ListFailed");
  }
  if (!found.ok) return { ok: false, error: "NoViewer", message: `can't tell which viewer: ${found.why}`, mayHaveArrived: false };
  const r = await corgi.run(["action", "open-image", path, "--viewer", String(found.viewer)]);
  if (r.code !== 0) return failed(errorName(r) ?? `exit ${r.code}`, r.stderr);
  return { ok: true, reply: `opened ${path} in viewer ${found.viewer}` };
}

/** A path safe inside single quotes in sh, bash, zsh and fish. */
function quotable(path: string) {
  return /^[A-Za-z0-9_./@:+-]+$/.test(path);
}

export interface NewThreadOptions {
  /** This program's executable; the new tab runs `EXE launch-new FILE`. */
  exe: string;
  /** Where the first prompt waits for the new tab, 0600, removed once read. */
  outbox: string;
}

/** What waits in the outbox for a new tab: which agent, its flags, and the prompt; and, for a new topic
 * started from a card or a topic, the topic the new pane makes before it becomes the agent. */
export interface Launch {
  agent: Agent;
  args: string[];
  prompt: string;
  topic?: LaunchTopic;
}

/** Opens a tab in `ws` (in the folder `ws.cwd`) running the preset's agent on
 * its model and effort, with `text` as the first prompt. The text and the
 * flags go through a file, never a command line, so no shell touches them. */
export async function startNewThread(
  corgi: CorgiRunner,
  ws: WorkspaceInfo,
  text: string,
  preset: Preset,
  o: NewThreadOptions,
  topic?: LaunchTopic,
): Promise<Outcome> {
  if (!preset) return failed("NoPreset", "a new thread needs a preset");
  let launch: Launch;
  try {
    launch = { agent: preset.agent, args: presetArgs(preset), prompt: text, ...(topic && { topic }) };
  } catch (e) {
    return failed((e as Error).message);
  }
  mkdirSync(o.outbox, { recursive: true, mode: 0o700 });
  const file = join(o.outbox, `${randomUUID()}.json`);
  if (!quotable(file) || !quotable(o.exe)) return failed("UnsafePath", `${o.exe} or ${file}`);
  writeFileSync(file, JSON.stringify(launch), { mode: 0o600 });
  chmodSync(file, 0o600);
  const command = `'${o.exe}' launch-new '${file}'`;
  const r = await corgi.run(["tab", "new", "--workspace", String(ws.id), "--cwd", ws.cwd, "--command", command]);
  if (r.code !== 0) {
    try {
      unlinkSync(file);
    } catch {}
    return failed(errorName(r) ?? `exit ${r.code}`, r.stderr);
  }
  return { ok: true, reply: r.stdout.trim() || "opened a new tab" };
}

/** An agent's arguments for a first prompt: a prompt that starts with `-`
 * goes after `--` so it is not read as an option. */
export function claudePromptArgs(text: string): string[] {
  return text.startsWith("-") ? ["--", text] : [text];
}

/** Reads an outbox file. Throws on anything but a launch this program wrote:
 * an old plain-text prompt has no preset, and nothing starts on a default. */
export function readLaunch(raw: string): Launch {
  let v: any;
  try {
    v = JSON.parse(raw);
  } catch {
    throw Error("NoPreset: the prompt file names no agent, model or effort; nothing was started");
  }
  if (!v || !isAgent(v.agent)) throw Error("BadLaunch: unknown agent");
  if (!Array.isArray(v.args) || !v.args.every((a: unknown) => typeof a === "string")) throw Error("BadLaunch: bad arguments");
  if (typeof v.prompt !== "string") throw Error("BadLaunch: no prompt");
  // A topic that cannot be read is no topic: the agent starts all the same.
  const topic = readLaunchTopic(v.topic);
  return { agent: v.agent, args: v.args, prompt: v.prompt, ...(topic && { topic }) };
}

/** `corgi agent AGENT FLAGS… PROMPT`, with agy's interactive prompt flag. */
export function launchArgv(corgiBin: string, l: Launch): string[] {
  const prompt = l.agent === "antigravity" ? [`--prompt-interactive=${l.prompt}`] : claudePromptArgs(l.prompt);
  return [corgiBin, "agent", l.agent, ...l.args, ...prompt];
}

/** In the new tab: read the launch, remove the file, and become
 * `corgi agent AGENT FLAGS… PROMPT` (Corgi's discovered agent). A file that
 * cannot be read as a launch is left in place and nothing starts. */
export function launchNew(file: string, corgiBin: string): never {
  const launch = readLaunch(readFileSync(file, "utf8"));
  try {
    unlinkSync(file);
  } catch {}
  const argv = launchArgv(corgiBin, launch);
  const path = corgiBin.includes("/") ? corgiBin : (Bun.which(corgiBin) ?? corgiBin);
  (process as any).execve(path, argv, process.env);
  throw Error("ExecFailed");
}
