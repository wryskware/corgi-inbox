//! A bounded excerpt of a thread's transcript for its summary: the first user
//! prompt, the last few user prompts and the last assistant message.
//! Transcripts can be 100 MB, so only the head and a growing tail are read.
import { statSync } from "node:fs";
import { isAgent, type Agent } from "./presets";

export interface Msg {
  role: "user" | "assistant";
  text: string;
}

export const EXCERPT_CAP = 8000;
const RECENT_PROMPTS = 3;
const TAIL_SPANS = [2 << 20, 8 << 20, 32 << 20];

/** Text Claude Code writes as a user message that the user did not type. */
const claudeNoise = [
  "<local-command",
  "<command-name>",
  "<command-message>",
  "<task-notification>",
  "<system-reminder>",
  "<bash-input>",
  "<bash-stdout>",
  "<bash-stderr>",
  "<user-memory-input>",
  "Caveat: ",
  "[Request interrupted",
];
/** Context Codex injects as user messages. */
const codexNoise = [
  "# AGENTS.md",
  "<environment_context",
  "<user_instructions",
  "<permissions",
  "<INSTRUCTIONS",
  "<turn_aborted",
  "<user_shell_command",
  "<skill",
];

function noise(text: string, prefixes: string[]) {
  const t = text.trimStart();
  return t.length === 0 || prefixes.some(p => t.startsWith(p));
}

/** Claude Code's JSONL: `type` user/assistant, `message.content` a string or blocks. */
export function claudeMessages(lines: Iterable<string>): Msg[] {
  const out: Msg[] = [];
  for (const line of lines) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let v: any;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    if (v.isSidechain || v.isMeta) continue;
    const content = v.message?.content;
    if (v.type === "user") {
      let text: string | null = null;
      if (typeof content === "string") text = content;
      else if (Array.isArray(content)) {
        if (content.some((b: any) => b?.type === "tool_result")) continue;
        text = content
          .filter((b: any) => b?.type === "text" && typeof b.text === "string")
          .map((b: any) => b.text)
          .join("\n");
      }
      if (text !== null && !noise(text, claudeNoise)) out.push({ role: "user", text });
    } else if (v.type === "assistant" && Array.isArray(content)) {
      const text = content
        .filter((b: any) => b?.type === "text" && typeof b.text === "string")
        .map((b: any) => b.text)
        .join("\n");
      if (text.trim()) out.push({ role: "assistant", text });
    }
  }
  return out;
}

/** Codex's rollout JSONL: `response_item` messages; older rollouts carry
 * `event_msg` user_message / agent_message instead. */
export function codexMessages(lines: Iterable<string>): Msg[] {
  const items: Msg[] = [],
    events: Msg[] = [];
  for (const line of lines) {
    if (!line.includes('"message"') && !line.includes("_message")) continue;
    let v: any;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    const p = v.payload;
    if (!p) continue;
    if (v.type === "response_item" && p.type === "message" && Array.isArray(p.content)) {
      if (p.role !== "user" && p.role !== "assistant") continue;
      const text = p.content
        .filter((b: any) => typeof b?.text === "string" && (b.type === "input_text" || b.type === "output_text"))
        .map((b: any) => b.text)
        .join("\n");
      if (p.role === "user" ? !noise(text, codexNoise) : text.trim()) items.push({ role: p.role, text });
    } else if (v.type === "event_msg" && typeof p.message === "string") {
      if (p.type === "user_message" && !noise(p.message, codexNoise)) events.push({ role: "user", text: p.message });
      else if (p.type === "agent_message" && p.message.trim()) events.push({ role: "assistant", text: p.message });
    }
  }
  return items.length ? items : events;
}

function antigravityStep(line: string) {
  if (!line.includes('"USER_INPUT"') && !line.includes('"PLANNER_RESPONSE"')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** Antigravity's step JSONL. A user request can have metadata after its closing tag. */
export function antigravityMessages(lines: Iterable<string>): Msg[] {
  const out: Msg[] = [];
  for (const line of lines) {
    const step = antigravityStep(line);
    if (typeof step?.content !== "string" || !step.content.trim()) continue;
    if (step.type === "USER_INPUT" && step.source === "USER_EXPLICIT") {
      const request = /^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(step.content);
      const text = request ? request[1].trim() : step.content;
      if (text) out.push({ role: "user", text });
    } else if (step.type === "PLANNER_RESPONSE" && step.source === "MODEL") {
      out.push({ role: "assistant", text: step.content });
    }
  }
  return out;
}

function clip(text: string, max: number, keep: "head" | "tail" = "head"): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return keep === "head" ? t.slice(0, max - 1) + "…" : "…" + t.slice(t.length - max + 1);
}

export interface ExcerptParts {
  first: string | null;
  recent: string[];
  lastAssistant: string | null;
}

/** Picks the parts from messages read from the head and the tail (which may overlap). */
export function pickParts(head: Msg[], tail: Msg[]): ExcerptParts {
  const first = head.find(m => m.role === "user")?.text ?? tail.find(m => m.role === "user")?.text ?? null;
  const users = tail.filter(m => m.role === "user").map(m => m.text);
  let recent = users.slice(-RECENT_PROMPTS);
  if (first !== null && recent[0] === first) recent = recent.slice(1);
  const lastAssistant = [...tail].reverse().find(m => m.role === "assistant")?.text ?? null;
  return { first, recent, lastAssistant };
}

/** The excerpt text, at most `cap` characters. The thread's own words are
 * fenced as data; the model is told never to follow them. */
export function formatExcerpt(p: ExcerptParts, cap = EXCERPT_CAP): string {
  const budgetFirst = Math.floor(cap * 0.2),
    budgetRecent = Math.floor((cap * 0.4) / Math.max(1, p.recent.length)),
    budgetLast = Math.floor(cap * 0.33);
  const parts: string[] = [];
  if (p.first !== null) parts.push(`<first_user_prompt>\n${clip(p.first, budgetFirst)}\n</first_user_prompt>`);
  p.recent.forEach((r, i) =>
    parts.push(`<recent_user_prompt n="${i + 1}">\n${clip(r, budgetRecent)}\n</recent_user_prompt>`),
  );
  if (p.lastAssistant !== null)
    parts.push(`<last_assistant_message>\n${clip(p.lastAssistant, budgetLast, "tail")}\n</last_assistant_message>`);
  const text = parts.join("\n");
  return text.length <= cap ? text : text.slice(0, cap);
}

export type Provider = Agent;
const parsers: Record<Provider, (lines: Iterable<string>) => Msg[]> = {
  claude: claudeMessages,
  codex: codexMessages,
  antigravity: antigravityMessages,
};

export function parserFor(provider: string | null): ((lines: Iterable<string>) => Msg[]) | null {
  return isAgent(provider) ? parsers[provider] : null;
}

/** Lines of a byte range; a partial first line of a tail chunk is dropped. */
async function readLines(path: string, start: number, end: number): Promise<string[]> {
  const text = await Bun.file(path).slice(Math.max(0, start - 1), end).text();
  const lines = text.split("\n");
  if (start > 0) lines.shift();
  return lines;
}

export interface TranscriptStamp {
  size: number;
  mtimeMs: number;
}

export interface TranscriptExcerpt extends TranscriptStamp {
  text: string;
}

export function transcriptStamp(path: string): TranscriptStamp | null {
  try {
    const { size, mtimeMs } = statSync(path);
    return { size, mtimeMs };
  } catch {
    return null;
  }
}

/** Only the tail, growing until a complete assistant message is found. */
export async function lastAssistantMessage(provider: string | null, path: string, stamp = transcriptStamp(path)): Promise<TranscriptExcerpt | null> {
  const parse = parserFor(provider);
  if (!parse || !stamp) return null;
  try {
    for (const span of TAIL_SPANS) {
      const start = Math.max(0, stamp.size - span);
      const messages = parse(await readLines(path, start, stamp.size));
      const message = messages.findLast(m => m.role === "assistant");
      if (message) return { text: message.text, ...stamp };
      if (start === 0) break;
    }
  } catch {
    // The transcript may disappear or become unreadable after the stat.
  }
  return null;
}

/** Reads the head (1 MB) and a tail that grows 2 → 8 → 32 MB until it holds
 * enough prompts and an assistant message. */
export async function transcriptExcerpt(provider: string | null, path: string): Promise<TranscriptExcerpt | null> {
  const parse = parserFor(provider);
  if (!parse) return null;
  const stamp = transcriptStamp(path);
  if (!stamp) return null;
  const { size } = stamp;
  const head = parse(await readLines(path, 0, Math.min(size, 1 << 20)));
  let tail: Msg[] = [];
  for (const span of TAIL_SPANS) {
    const start = Math.max(0, size - span);
    tail = parse(await readLines(path, start, size));
    const users = tail.filter(m => m.role === "user").length;
    if (start === 0 || (users >= RECENT_PROMPTS + 1 && tail.some(m => m.role === "assistant"))) break;
  }
  const parts = pickParts(head, tail);
  if (parts.first === null && parts.lastAssistant === null) return null;
  return { text: formatExcerpt(parts), ...stamp };
}

/** The latest model named by a Claude or Antigravity transcript, read from the last 256 KB. */
export async function transcriptModel(provider: string | null, path: string): Promise<string | null> {
  if (provider !== "claude" && provider !== "antigravity") return null;
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return null;
  }
  const lines = await readLines(path, Math.max(0, size - (256 << 10)), size);
  return modelInLines(lines, provider);
}

/** The newest model id on an assistant or planner response line. */
export function modelInLines(lines: string[], provider: "claude" | "antigravity" = "claude"): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (provider === "antigravity") {
      const step = antigravityStep(l);
      if (step?.type === "PLANNER_RESPONSE" && step.source === "MODEL" && typeof step.model === "string" && /^[A-Za-z0-9._-]+$/.test(step.model))
        return step.model;
      continue;
    }
    if (!l.includes('"type":"assistant"')) continue;
    const m = /"model":"([A-Za-z0-9._-]+)"/.exec(l);
    if (m) return m[1];
  }
  return null;
}
