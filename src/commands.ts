//! Local commands for the list input. The menu, help and Enter share these definitions.
import type { App } from "./app";
import { SORTS, type Sort } from "./order";
import { CLAUDE_MODELS, defaultPreset, type PresetFile } from "./presets";
import type { World } from "./screen";
import { cleanTitle } from "./topics";

export interface FilterTarget {
  name: string;
  view: { workspace: number } | { thread: string };
}

interface Choice {
  label: string;
  description: string;
}
export interface Command {
  name: string;
  args: string;
  description: string;
  /** The command owns its input through confirmation. */
  keepInput?: boolean;
  choices?: (w: World, args: string) => Choice[];
  run: (app: App, args: string, w: World) => void;
}

const names = (values: readonly string[], description: string) => values.map(label => ({ label, description }));

export type GroupCommand = "merge" | "move";
function groupCommand(name: GroupCommand, description: string): Command {
  return { name, args: "NAME", description, keepInput: true,
    choices: w => names(w.queue.topicNames(true).map(t => cleanTitle(t.title)), "Topic"),
    run: (app, args) => app.regroup(name, args) };
}

/** The sorts by the words `/sort` takes and offers: the list's unit is the topic. The stored value stays `thread`. */
const SORT_WORDS: string[] = SORTS.map(s => (s === "thread" ? "topic" : s));
/** What `/sort` and `/filter` still take for "topic", from before topics. */
const OLD_TOPIC_WORD = "thread";

function sortFor(word: string): Sort | undefined {
  const w = word === OLD_TOPIC_WORD ? "topic" : word;
  const i = SORT_WORDS.indexOf(w);
  return i < 0 ? undefined : SORTS[i];
}

export const commands: Command[] = [
  { name: "help", args: "", description: "Show keys and commands", run: app => { app.screen.helpScroll = 0; } },
  { name: "new", args: "[PRESET] WORDS", description: "Propose a new thread with your words; in a card or a topic, a new topic from it",
    choices: w => w.presets.presets.map(p => ({ label: p.name, description: p.model + " · " + p.effort })),
    run: (app, args, w) => app.proposeThread(args, w) },
  { name: "seen", args: "", description: "Close reports in this view as seen", run: app => app.markSeen() },
  { name: "reopen", args: "", description: "Undo your last close, including a batch", run: app => app.undoClose() },
  groupCommand("merge", "Merge the selected topic into another topic"),
  groupCommand("move", "Move the selected open card to another topic"),
  { name: "filter", args: "[WORKSPACE|TOPIC]", description: "Narrow the queue to a workspace or topic",
    choices: w => [...names(["off", "all"], "Show everything"), ...names(["topic"], "The selected row's topic"), ...(w.filters?.() ?? []).map(t => ({
      label: t.name, description: "workspace" in t.view ? "Workspace " + t.view.workspace : "Topic " + t.view.thread,
    }))],
    run: (app, args, w) => {
      const value = args.trim().toLowerCase();
      if (!value) return app.screen.cycleView(w);
      if (value === "off" || value === "all") {
        app.screen.view = { all: true };
        return;
      }
      if (value === "topic" || value === OLD_TOPIC_WORD) {
        if (!app.screen.narrowToTopic(w)) throw Error("select a card or a topic to narrow the view to it");
        return;
      }
      const hits = w.filters?.().filter(t => t.name.toLowerCase() === value) ?? [];
      if (hits.length !== 1) throw Error(hits.length ? "several filters have that name" : "unknown workspace or topic");
      app.screen.view = hits[0].view;
    } },
  { name: "sort", args: "[KEY]", description: "Change the order of the queue", choices: () => names(SORT_WORDS, "Sort key"),
    run: (app, args) => {
      if (!args.trim()) return app.screen.cycleSort();
      const key = sortFor(args.trim().toLowerCase());
      if (!key) throw Error("sort keys: " + SORT_WORDS.join(", "));
      app.screen.sort = key;
    } },
  { name: "presets", args: "", description: "Edit your thread presets", run: app => app.editPresets() },
  { name: "model", args: "[NAME [EFFORT]]", description: "Show or change your dispatcher model",
    choices: (_, args) => Object.entries(CLAUDE_MODELS).map(([name, id]) =>
      args.toLowerCase().startsWith("cl") ? { label: id, description: name } : { label: name, description: id }),
    run: (app, args) => app.chooseModel(args) },
  { name: "restart", args: "", description: "Reload Whistle and keep your drafts", run: app => app.restart() },
];

/** Consume one separator. Any other spaces, tabs or newlines in the prompt belong to the user. */
export function parseCommand(text: string) {
  if (!text.startsWith("/") || text.startsWith("//")) return null;
  const [, name, separator, args] = /^\/(\S*)(\s?)([\s\S]*)$/.exec(text)!;
  const command = commands.find(c => c.name === name.toLowerCase());
  return { name, command, hasArgs: !!separator, args };
}

/** Whistle's own commands inside a card or an open topic's input. Any other `/word` there is the agent's. */
export const CARD_COMMANDS = ["new", "merge", "move"] as const;

type CardCommand = (typeof CARD_COMMANDS)[number];
/** A local command, an escaped literal, or ordinary words for the recipient. */
export function cardCommand(text: string, allowed: readonly CardCommand[] = CARD_COMMANDS): { name: CardCommand; args: string } | { literal: string } | null {
  const m = /^(\/{1,2})(\S+)(\s?)([\s\S]*)$/.exec(text);
  const name = m && allowed.find(c => c === m[2].toLowerCase());
  if (!m || !name) return null;
  return m[1] === "//" ? { literal: text.slice(1) } : { name, args: m[4] };
}

export interface Completion extends Choice {
  text: string;
  command: Command;
}

export function completions(parsed: NonNullable<ReturnType<typeof parseCommand>>, w: World): Completion[] {
  const { command, hasArgs, args, name } = parsed;
  if (hasArgs) {
    if (!command?.choices) return [];
    return command.choices(w, args).filter(c => c.label.toLowerCase().startsWith(args.toLowerCase())).map(c => ({
      ...c, command, text: "/" + command.name + " " + c.label + (command.name === "new" || command.name === "model" ? " " : ""),
    }));
  }
  return commands.filter(c => c.name.startsWith(name.toLowerCase())).map(command => ({
    command, label: "/" + command.name + (command.args ? " " + command.args : ""), description: command.description,
    text: "/" + command.name + (command.args ? " " : ""),
  }));
}

export function newThreadArgs(args: string, pf: PresetFile) {
  const candidate = args.trimStart();
  const lower = candidate.toLowerCase();
  const match = [...pf.presets].sort((a, b) => b.name.length - a.name.length).find(p =>
    lower.startsWith(p.name.toLowerCase()) && (candidate.length === p.name.length || /\s/.test(candidate[p.name.length])));
  return { preset: match ?? defaultPreset(pf), words: match ? candidate.slice(match.name.length + 1) : args };
}

export const keyHelp = [
  "List",
  "↑ ↓ move · Enter open a card or a topic, toggle a fold, or object to a shipped pick",
  "Type to start a card. On a session's row with no card, or a topic's line no agent is on, typing opens the topic with your words in its input.",
  "Tab go to the thread · Ctrl+P change card priority or pin a thread",
  "Ctrl+F cycle the view · Ctrl+R cycle the sort · PgUp PgDn scroll",
  "Ctrl+G open the first card that waits on you; in a card or a topic, the next one after it (it works everywhere)",
  "A card that comes in while the list sits untouched for a few seconds opens by itself; a key on the list first keeps it in the list",
  "On a topic's line or a session's row: Ctrl+N name the topic · Ctrl+D close it until it has something new",
  "/merge NAME on a topic or session row · /move NAME on a card row · Tab completes the topic name",
  "Esc clear selection · Ctrl+C clear input, then quit",
  "Top input",
  "Enter ask the dispatcher · @title address a topic (↑ ↓ choose, Enter open it with your words in its input)",
  "/ show commands · ↑ ↓ choose · Tab complete · Enter run · Esc hide · // send a literal /",
  "Topic",
  "↑ ↓ choose a line · Enter open a closed card where it sits, or a card that waits",
  "Type to write to its session · Enter send and close · Alt+Enter or Ctrl+S send and ask for a reply",
  "PgUp PgDn scroll, and show a cut last message whole · Tab go to the thread",
  "With the input empty: Ctrl+N name the topic (Enter keeps it, Esc leaves it) · Ctrl+D close it",
  "/merge NAME folds this topic into NAME · Enter previews the counts, Enter again merges · edit or Esc cancels",
  "/new [PRESET] [WORDS] start a new topic from the session's last message (you confirm it on a card of yours)",
  "No agent on it: Enter, Alt+Enter or Ctrl+S propose a new thread on the topic, your words in its brief (you confirm it; no model call)",
  "Esc return to the list, your words kept; the list marks them \"words not sent\"",
  "Card",
  "1–9 pick an option · Enter send and resolve, or mark an empty report seen",
  "Alt+Enter or Ctrl+S send and ask for a reply on the card",
  "/move NAME moves this card immediately and keeps its reply with the session that asked",
  "/new [PRESET] [WORDS] start a new topic from this card (you confirm it on a card of yours; nothing goes to the agent)",
  "Ctrl+T start the new topic an agent's card offers, what you typed going with it (confirmed the same way; /new there takes it too)",
  "Ctrl+O ask the dispatcher about this card, with what you typed (\"start that as a new topic\"); nothing goes to the agent",
  "Other /words go to the agent as typed · //new, //merge and //move send the literal commands",
  "Ctrl+D close a card that can be closed silently · Tab go to the thread",
  "Its thread gone and no agent on its topic: Enter proposes a new thread on the topic with your answer · Ctrl+O there asks the dispatcher",
  "Ctrl+P priority · Ctrl+F view · Ctrl+R sort · PgUp PgDn scroll the card",
  "Esc return to the list with your draft · Ctrl+C clear input, then pick, then quit",
  "Dispatcher card",
  "Type and Enter ask · ↑ ↓ choose proposal · ← → change preset · Enter take proposal",
  "Ctrl+O ask on the escalation model · Esc cancel the call or return to the list",
  "Editing",
  "Ctrl+J new line · ← → move cursor · ↑ ↓ move through wrapped lines",
  "Home / Ctrl+A and End / Ctrl+E move to line ends · Delete erase next character",
  "Ctrl+W erase previous word · Ctrl+U erase to line start · Ctrl+V attach picture",
  "Backspace erase, then remove the newest picture on an empty input, then drop the pick",
];
