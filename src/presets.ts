//! Presets: a named agent, model and effort for a new thread, plus the models
//! the dispatcher runs on. The list is a small file the owner can edit
//! (`$XDG_CONFIG_HOME/whistle/presets.json`); without it, or with a bad one,
//! the built-in list is used. No thread ever starts without a preset.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setting } from "./paths";

const AGENTS = ["claude", "codex", "antigravity"] as const;
export type Agent = (typeof AGENTS)[number];

export function isAgent(v: unknown): v is Agent {
  return AGENTS.some(agent => agent === v);
}

export interface Preset {
  name: string;
  agent: Agent;
  model: string;
  effort: string;
}
export interface ModelChoice {
  model: string;
  effort: string;
}
export interface PresetFile {
  presets: Preset[];
  /** The name of the preset a new thread starts on unless another is picked. */
  default: string;
  dispatcher: ModelChoice;
  escalate: ModelChoice;
}

export const CLAUDE_MODELS = {
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
} as const;

/** Checked on 2026-12-08 with `corgi launcher models claude --json` and
 * `corgi launcher models codex --json`. Codex's effort is the config key
 * `model_reasoning_effort` (~/.codex/config.toml), which `-c` overrides. */
export const BUILTIN: PresetFile = {
  presets: [
    { name: "Opus high", agent: "claude", model: CLAUDE_MODELS.opus, effort: "high" },
    { name: "Opus xhigh", agent: "claude", model: CLAUDE_MODELS.opus, effort: "xhigh" },
    { name: "Fable high", agent: "claude", model: CLAUDE_MODELS.fable, effort: "high" },
    { name: "Fable xhigh", agent: "claude", model: CLAUDE_MODELS.fable, effort: "xhigh" },
    { name: "Sol high", agent: "codex", model: "gpt-6.2-sol", effort: "high" },
    { name: "Astra high", agent: "codex", model: "gpt-6.2-astra", effort: "high" },
    { name: "Neon high", agent: "antigravity", model: "gemini-4-neon-high", effort: "high" },
    { name: "Hydrogen high", agent: "antigravity", model: "gemini-4-hydrogen-high", effort: "high" },
  ],
  default: "Opus high",
  dispatcher: { model: CLAUDE_MODELS.sonnet, effort: "medium" },
  escalate: { model: CLAUDE_MODELS.opus, effort: "medium" },
};

/** Model ids and efforts go onto a command line (and, for Codex, into a TOML
 * value), so only plain words are taken. */
const word = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A session override accepts a short name or a full Claude model id. */
export function dispatcherChoice(args: string, current: ModelChoice): ModelChoice {
  const [name, effort = current.effort, ...extra] = args.trim().split(/\s+/);
  const model = Object.entries(CLAUDE_MODELS).find(([alias]) => alias === name.toLowerCase())?.[1] ?? name;
  if (!/^claude-[a-z0-9]/.test(model) || !word.test(model)) throw Error("use a Claude model id or " + Object.keys(CLAUDE_MODELS).join(", "));
  if (extra.length || !word.test(effort)) throw Error("use /model NAME [EFFORT]");
  return { model, effort };
}

/** The effort in an Antigravity model id listed by Corgi. */
export function antigravityEffort(model: string): string | undefined {
  return /-(none|low|medium|high|xhigh|max)$/.exec(model)?.[1];
}

type Env = Record<string, string | undefined>;

/** `WHISTLE_PRESETS`, else `$XDG_CONFIG_HOME/whistle/presets.json`. */
export function presetsPath(env: Env = process.env): string {
  return setting("PRESETS", "PRESETS", env) || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "whistle", "presets.json");
}

function modelChoice(v: any, what: string, fallback: ModelChoice): ModelChoice {
  if (v === undefined) return fallback;
  if (!v || typeof v !== "object" || !word.test(String(v.model ?? "")) || !word.test(String(v.effort ?? "")))
    throw Error(`${what} needs a model and an effort, plain words`);
  return { model: v.model, effort: v.effort };
}

/** Checks a parsed file; throws with a plain reason. `dispatcher` and
 * `escalate` may be left out and take the built-in values. */
export function validatePresets(v: any): PresetFile {
  if (!v || typeof v !== "object") throw Error("the file is not a JSON object");
  if (!Array.isArray(v.presets) || v.presets.length === 0) throw Error("presets must be a non-empty list");
  const presets: Preset[] = [];
  for (const [i, p] of v.presets.entries()) {
    const at = `preset ${i + 1}`;
    if (!p || typeof p !== "object") throw Error(`${at} is not an object`);
    const name = typeof p.name === "string" ? p.name.trim() : "";
    if (!name || name.length > 40) throw Error(`${at} needs a name of 1 to 40 characters`);
    if (presets.some(q => q.name === name)) throw Error(`two presets are called "${name}"`);
    if (!isAgent(p.agent)) throw Error(`${at} ("${name}"): agent must be one of ${AGENTS.join(", ")}`);
    if (typeof p.model !== "string" || !word.test(p.model)) throw Error(`${at} ("${name}"): model must be a plain id`);
    if (typeof p.effort !== "string" || !word.test(p.effort)) throw Error(`${at} ("${name}"): effort must be a plain word`);
    if (p.agent === "antigravity" && antigravityEffort(p.model) !== p.effort)
      throw Error(`${at} ("${name}"): Antigravity's model id must end in the named effort (${p.effort})`);
    presets.push({ name, agent: p.agent, model: p.model, effort: p.effort });
  }
  const def = typeof v.default === "string" ? v.default : presets[0].name;
  if (!presets.some(p => p.name === def)) throw Error(`default "${def}" is not one of the presets`);
  return {
    presets,
    default: def,
    dispatcher: modelChoice(v.dispatcher, "dispatcher", BUILTIN.dispatcher),
    escalate: modelChoice(v.escalate, "escalate", BUILTIN.escalate),
  };
}

export interface LoadedPresets {
  file: string;
  /** Where the list came from. */
  source: "file" | "builtin";
  /** Why the file was not used, when it exists and is bad. */
  error: string | null;
  presets: PresetFile;
}

export function loadPresets(file = presetsPath()): LoadedPresets {
  if (!existsSync(file)) return { file, source: "builtin", error: null, presets: BUILTIN };
  try {
    return { file, source: "file", error: null, presets: validatePresets(JSON.parse(readFileSync(file, "utf8"))) };
  } catch (e) {
    return { file, source: "builtin", error: (e as Error).message, presets: BUILTIN };
  }
}

/** Writes the built-in list to `file`; refuses to overwrite one that exists. */
export function initPresets(file = presetsPath()): { ok: true } | { ok: false; why: string } {
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, JSON.stringify(BUILTIN, null, 2) + "\n", { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return { ok: false, why: `${file} already exists; edit it, or remove it first` };
    throw e;
  }
  return { ok: true };
}

export function defaultPreset(pf: PresetFile = loadPresets().presets): Preset {
  return pf.presets.find(p => p.name === pf.default) ?? pf.presets[0];
}

/** The flags that put an agent on a preset's model and effort. */
export function presetArgs(p: Preset): string[] {
  if (!word.test(p.model) || !word.test(p.effort)) throw Error("UnsafePreset");
  if (p.agent === "claude") return ["--model", p.model, "--effort", p.effort];
  if (p.agent === "codex") return ["-m", p.model, "-c", `model_reasoning_effort="${p.effort}"`];
  if (p.agent === "antigravity") {
    // Checked on 2026-12-09: agy --model gemini-4-neon-high recorded that exact model in its transcript.
    if (antigravityEffort(p.model) !== p.effort) throw Error("UnsafePreset: Antigravity's model id must end in the named effort");
    return ["--model", p.model];
  }
  throw Error("UnknownAgent");
}

/** "Opus high: claude-opus-5-5, high" for the screen and the command line. */
export function describePreset(p: Preset): string {
  return `${p.name}: ${p.agent} ${p.model}, effort ${p.effort}`;
}
