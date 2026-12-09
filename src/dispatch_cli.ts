#!/usr/bin/env bun
//! `whistle dispatch` (one dispatcher call, timed; sends nothing) and
//! `whistle presets [--init]`. Also runs directly: `bun src/dispatch_cli.ts dispatch …`.
//! Corgi is only read here: `corgi list --json`, `corgi watch --json`, and
//! `corgi launcher models` for checking the presets.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "./cards";
import { CorgiCli, corgiBin, list, ReadOnlyCorgi, watchOnce, type CorgiRunner, type WatchSummary } from "./corgi";
import { dispatch, MAX_RESOLVED, RESOLVED_DAYS, dispatchPrompt, resolvedAt, toStored, type DispatchContext } from "./dispatch";
import { fakeModel } from "./fake_model";
import { claudeCli, type ModelFn } from "./model";
import { setting, stateDir } from "./paths";
import { describePreset, initPresets, loadPresets, presetsPath, type PresetFile } from "./presets";
import type { Summary } from "./summaries";
import { mergeThreads, summaryKey, type Thread } from "./threads";
import { TopicStore } from "./topics";

type Out = (s: string) => void;

// ---- reading the state folder, either layout, without CardStore ----

function readJsonDir(dir: string): any[] {
  if (!existsSync(dir)) return [];
  const out: any[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), "utf8")));
    } catch {}
  }
  return out;
}

/** Card files from a folder: old items (`answer`, `answered_at`) and new cards (`messages`) alike. */
export function readCards(dir: string): Card[] {
  return readJsonDir(dir).filter(v => v && typeof v.id === "string" && typeof v.question === "string" && typeof v.created === "string");
}

/** The state folder's cards, new folder names first, the old ones (`items/`, `answered/`) as well. */
export function stateCards(state: string, now = Date.now()): { open: Card[]; resolved: Card[] } {
  const byId = (cs: Card[]) => [...new Map(cs.map(c => [c.id, c])).values()];
  const open = byId([...readCards(join(state, "open")), ...readCards(join(state, "items"))]).sort((a, b) => a.created.localeCompare(b.created));
  const since = now - RESOLVED_DAYS * 86_400_000;
  const resolved = byId([...readCards(join(state, "resolved")), ...readCards(join(state, "answered"))])
    .filter(c => {
      const at = Date.parse(resolvedAt(c) ?? c.created);
      return !Number.isFinite(at) || at >= since;
    })
    .sort((a, b) => (resolvedAt(b) ?? b.created).localeCompare(resolvedAt(a) ?? a.created))
    .slice(0, MAX_RESOLVED);
  return { open, resolved };
}

/** Stored summaries by key, from `summaries/` (field `summary`) or the old `cards/` (field `card`). */
export function stateSummaries(state: string): Map<string, Summary> {
  const out = new Map<string, Summary>();
  for (const dir of ["cards", "summaries"])
    for (const v of readJsonDir(join(state, dir))) {
      const s = v?.summary ?? v?.card;
      if (typeof v?.key === "string" && s && typeof s.about === "string") out.set(v.key, s);
    }
  return out;
}

export interface Deps {
  env: Record<string, string | undefined>;
  corgi: CorgiRunner;
  corgiBin: string;
  model: ModelFn;
  state: string;
  out: Out;
  err: Out;
  now?: () => number;
  /** The first `corgi watch --json` summary; `watchOnce(corgiBin)` when not given. */
  watch?: () => Promise<WatchSummary>;
}

export function defaultDeps(env = process.env): Deps {
  const cli = new CorgiCli(corgiBin(env));
  return {
    env,
    corgi: setting("READONLY", "READONLY", env) === "1" ? new ReadOnlyCorgi(cli) : cli,
    corgiBin: corgiBin(env),
    model: setting("MODEL", "MODEL", env) === "fake" ? fakeModel : claudeCli(),
    state: stateDir(env),
    out: s => process.stdout.write(s),
    err: s => process.stderr.write(s),
  };
}

/** Live threads (read from Corgi), stored summaries, cards and presets. */
export async function loadContext(d: Deps, presets?: PresetFile): Promise<DispatchContext> {
  const snapshot = await list(d.corgi);
  const threads: Thread[] = mergeThreads(await (d.watch ? d.watch() : watchOnce(d.corgiBin)), snapshot);
  const stored = stateSummaries(d.state);
  const summaries = new Map(threads.map(t => [t.key, (summaryKey(t) && stored.get(summaryKey(t)!)) || null]));
  const { open, resolved } = stateCards(d.state, d.now?.() ?? Date.now());
  // The topic files, read as the tab reads them (no lock, nothing written); each topic's lead is worked out from the cards.
  const topics = new TopicStore(d.state).all();
  return { threads, summaries, workspaces: snapshot.workspaces, presets: presets ?? loadPresets(presetsPath(d.env)).presets, open, resolved,
    topics, sessionSummary: k => stored.get(k) ?? null };
}

/** One card by id from the state folder, open or resolved, either layout; null when there is none. */
export function stateCard(state: string, id: string): Card | null {
  for (const dir of ["open", "items", "resolved", "answered"]) {
    const found = readCards(join(state, dir)).find(c => c.id === id);
    if (found) return found;
  }
  return null;
}

const dispatchUsage = `usage: whistle dispatch [--card ID] [--about ID] [--model M --effort E] [--prompt] TEXT|--stdin
  one dispatcher call, timed; prints the reply as JSON and sends nothing.
  --about ID asks about an agent's card, as Ctrl+O in that card does (a card of yours made that way names it itself).
  --prompt prints the prompt and the folders it may read instead, with no model call.`;

export async function runDispatchCommand(args: string[], d: Deps = defaultDeps()): Promise<number> {
  let cardId: string | null = null,
    aboutId: string | null = null,
    model: string | undefined,
    effort: string | undefined,
    showPrompt = false,
    fromStdin = false;
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--card") cardId = args[++i] ?? null;
    else if (a === "--about") aboutId = args[++i] ?? null;
    else if (a === "--model") model = args[++i];
    else if (a === "--effort") effort = args[++i];
    else if (a === "--prompt") showPrompt = true;
    else if (a === "--stdin") fromStdin = true;
    else if (a === "-h" || a === "--help") {
      d.out(dispatchUsage + "\n");
      return 0;
    } else if (a === "--") {
      words.push(...args.slice(i + 1));
      break;
    } else if (a.startsWith("--")) {
      d.err(`unknown option ${a}\n${dispatchUsage}\n`);
      return 2;
    } else words.push(a);
  }
  const text = fromStdin ? await Bun.stdin.text() : words.join(" ");
  if (!text.trim()) {
    d.err(`no message\n${dispatchUsage}\n`);
    return 2;
  }
  const loaded = loadPresets(presetsPath(d.env));
  if (loaded.error) d.err(`presets: ${loaded.file}: ${loaded.error}; using the built-in list\n`);
  let ctx: DispatchContext;
  try {
    ctx = await loadContext(d, loaded.presets);
  } catch (e) {
    d.err(`cannot read Corgi: ${(e as Error).message}\n`);
    return 1;
  }
  let card: Card | null = null;
  if (cardId) {
    card = [...ctx.open, ...ctx.resolved].find(c => c.id === cardId) ?? null;
    if (!card) {
      d.err(`no open or recent resolved card ${cardId} in ${d.state}\n`);
      return 1;
    }
  }
  // The agent's card the words are about: named with --about, else by the card of yours they continue (Ctrl+O made it).
  aboutId ??= card?.about ?? null;
  let about: Card | null = null;
  if (aboutId) {
    about = [...ctx.open, ...ctx.resolved].find(c => c.id === aboutId) ?? stateCard(d.state, aboutId);
    if (!about) {
      d.err(`no card ${aboutId} in ${d.state}\n`);
      return 1;
    }
  }
  if (showPrompt) {
    const b = dispatchPrompt(card, text, ctx, Date.now(), [], about);
    d.out(JSON.stringify({ chars: b.prompt.length, dirs: b.dirs, prompt: b.prompt }, null, 1) + "\n");
    return 0;
  }
  // The call runs in its own session (setsid), out of reach of the terminal's
  // Ctrl+C: pass the signal on so it is killed with this command.
  const ac = new AbortController();
  const stop = () => ac.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const r = await dispatch(d.model, card, text, ctx, { model, effort, signal: ac.signal, about });
    d.out(JSON.stringify(replyJson(r), null, 1) + "\n");
    return 0;
  } catch (e) {
    d.err(`dispatch failed: ${(e as Error).message}\n`);
    return 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export function replyJson(r: Awaited<ReturnType<typeof dispatch>>) {
  return {
    ms: r.ms,
    model: r.model,
    effort: r.effort,
    turns: r.meta?.turns ?? null,
    cost_usd: r.meta?.costUsd ?? null,
    say: r.say,
    proposals: r.proposals.map(toStored),
  };
}

/** Each preset's model and effort against `corgi launcher models AGENT --json`. A read. */
async function checkPresets(corgi: CorgiRunner, pf: PresetFile): Promise<string[]> {
  const notes: string[] = [];
  const known = new Map<string, { id: string; efforts?: string[] }[] | null>();
  for (const agent of new Set(pf.presets.map(p => p.agent))) {
    const r = await corgi.run(["launcher", "models", agent, "--json"]);
    try {
      known.set(agent, r.code === 0 ? JSON.parse(r.stdout).models : null);
    } catch {
      known.set(agent, null);
    }
  }
  for (const p of pf.presets) {
    const models = known.get(p.agent);
    if (!models) {
      notes.push(`${p.name}: not checked (corgi launcher models ${p.agent} gave nothing)`);
      continue;
    }
    const m = models.find(x => x.id === p.model);
    if (!m) notes.push(`${p.name}: Corgi does not list the model ${p.model} for ${p.agent}`);
    else if (m.efforts && !m.efforts.includes(p.effort)) notes.push(`${p.name}: ${p.model} has no effort ${p.effort} (has ${m.efforts.join(", ")})`);
  }
  return notes;
}

export async function runPresetsCommand(args: string[], d: Deps = defaultDeps()): Promise<number> {
  const file = presetsPath(d.env);
  if (args[0] === "--init") {
    const r = initPresets(file);
    if (!r.ok) {
      d.err(r.why + "\n");
      return 1;
    }
    d.out(`wrote the built-in presets to ${file}\n`);
    return 0;
  }
  if (args.length) {
    d.err("usage: whistle presets [--init]\n");
    return 2;
  }
  const l = loadPresets(file);
  const pf = l.presets;
  d.out(`file: ${file} (${l.source === "file" ? "in use" : existsSync(file) ? "not used" : "none; the built-in list is in use"})\n`);
  if (l.error) d.out(`the file was not used: ${l.error}\n`);
  for (const p of pf.presets) d.out(`${p.name === pf.default ? "*" : " "} ${describePreset(p)}\n`);
  d.out(`dispatcher: ${pf.dispatcher.model}, effort ${pf.dispatcher.effort}\n`);
  d.out(`escalate:   ${pf.escalate.model}, effort ${pf.escalate.effort}\n`);
  // Listing models only reads Corgi, so it may bypass read-only mode.
  for (const n of await checkPresets(new CorgiCli(d.corgiBin), pf)) d.out(`warning: ${n}\n`);
  return 0;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const run = cmd === "dispatch" ? runDispatchCommand : cmd === "presets" ? runPresetsCommand : null;
  if (!run) {
    process.stderr.write("usage: bun src/dispatch_cli.ts dispatch …|presets [--init]\n");
    process.exit(2);
  }
  run(rest).then(
    code => process.exit(code),
    e => {
      process.stderr.write(`whistle: ${(e as Error).message}\n`);
      process.exit(1);
    },
  );
}
