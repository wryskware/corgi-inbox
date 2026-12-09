//! What Whistle started each pane on. `launch-new` runs in the new tab, where
//! Corgi names the pane (`CORGI_PANE`); it writes the agent, model and effort
//! here before it becomes the agent, so the tab can show a thread's model and
//! effort as started rather than guess them.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { antigravityEffort } from "./presets";
import type { Launch } from "./send";

export interface Launched {
  pane: number;
  agent: string;
  model: string;
  effort: string;
  at: string;
}

/** The model and effort in a launch's flags. Antigravity includes the effort in the model id. */
export function launchedFrom(l: Launch, pane: number, now = new Date()): Launched | null {
  let model = "",
    effort = "";
  for (let i = 0; i < l.args.length; i++) {
    const a = l.args[i];
    if (a === "--model" || a === "-m") model = l.args[i + 1] ?? "";
    if (a === "--effort") effort = l.args[i + 1] ?? "";
    if (a === "-c") {
      const m = /^model_reasoning_effort="?([^"]*)"?$/.exec(l.args[i + 1] ?? "");
      if (m) effort = m[1];
    }
  }
  if (!model) return null;
  if (l.agent === "antigravity") effort = antigravityEffort(model) ?? "";
  return { pane, agent: l.agent, model, effort, at: now.toISOString() };
}

/** The state folder a launch file belongs to: launch files are written to `STATE/outbox/`,
 * and the new tab does not inherit the tab's settings, so the record goes beside the file
 * and not wherever this process's own settings point. */
export function stateOfLaunchFile(file: string, fallback: string): string {
  const dir = dirname(resolve(file));
  return basename(dir) === "outbox" ? dirname(dir) : fallback;
}

export function writeLaunched(state: string, r: Launched): void {
  const dir = join(state, "launched");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `pane-${r.pane}.json`), JSON.stringify(r) + "\n", { mode: 0o600 });
}

/** Every record, by pane. Unreadable files are skipped. */
export function readLaunched(state: string): Map<number, Launched> {
  const out = new Map<number, Launched>();
  let names: string[] = [];
  try {
    names = readdirSync(join(state, "launched"));
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const v = JSON.parse(readFileSync(join(state, "launched", n), "utf8"));
      if (typeof v.pane === "number" && typeof v.model === "string") out.set(v.pane, v);
    } catch {}
  }
  return out;
}
