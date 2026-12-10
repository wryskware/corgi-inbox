// The independent test pass's harness for the tab (SCREEN): the real `App` fed
// raw terminal bytes, with a recording Corgi whose `message` calls the test may
// hold and release, a model function the test answers by hand, a real CardStore
// in a temporary folder, and a sink that rebuilds the screen from what the app
// writes (`ESC[row;1H` then the row). No real Corgi, no real model, no TTY;
// the app is never started. Not a test file itself.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { App } from "../src/app";
import { CardStore, type Asker, type Card, type NewCard } from "../src/cards";
import type { CorgiRunner, RunResult, WatchSummary } from "../src/corgi";
import type { ModelRequest } from "../src/model";
import type { PresetFile } from "../src/presets";
import { cleanup, listJson, tmpDir } from "./helpers";

type Pending<T> = { resolve: (v: T) => void; reject: (e: Error) => void };
export function deferred<T>() {
  let p!: Pending<T>;
  const promise = new Promise<T>((resolve, reject) => (p = { resolve, reject }));
  return { promise, ...p };
}

/** Several macrotask turns: every already-settled promise chain has run. */
export async function settle(n = 4) {
  for (let i = 0; i < n; i++) await new Promise<void>(r => setImmediate(r));
}

/** Waits, bounded, for a condition the app reaches on its own (a file write, a Corgi call). */
export async function until(what: string, cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
  await settle();
}

export const ENTER = "\r",
  ALT_ENTER = "\x1b\r",
  CTRL_S = "\x13",
  CTRL_J = "\n",
  ESC = "\x1b",
  TAB = "\t",
  UP = "\x1b[A",
  DOWN = "\x1b[B",
  LEFT = "\x1b[D",
  RIGHT = "\x1b[C",
  BACKSPACE = "\x7f";
export const paste = (s: string) => `\x1b[200~${s}\x1b[201~`;
export const click = (x1: number, y1: number) => `\x1b[<0;${x1};${y1}M\x1b[<0;${x1};${y1}m`;
export const ok = (stdout = "messaged\n"): RunResult => ({ code: 0, stdout, stderr: "" });
export const refused = (name: string): RunResult => ({ code: 1, stdout: "", stderr: `corgi: ${name}\n` });

/** Records every call. `message` calls wait for the test while `hold` is set; others answer from `answer`. */
export class HeldCorgi implements CorgiRunner {
  calls: { args: string[]; stdin: string | undefined }[] = [];
  held: Pending<RunResult>[] = [];
  hold = true;
  answer: (args: string[]) => RunResult = () => ok("ok\n");
  constructor(public list: string) {}
  run(args: string[], stdin?: string): Promise<RunResult> {
    this.calls.push({ args: [...args], stdin });
    if (args[0] === "list") return Promise.resolve(ok(this.list));
    if (args[0] === "message" && this.hold) {
      const d = deferred<RunResult>();
      this.held.push(d);
      return d.promise;
    }
    return Promise.resolve(this.answer(args));
  }
  messages() {
    return this.calls.filter(c => c.args[0] === "message");
  }
  writes() {
    return this.calls.filter(c => c.args[0] !== "list");
  }
}

/** Rebuilds the screen from the app's writes. */
export class Sink {
  lines: string[] = [];
  write = (s: string) => {
    const parts = s.split(/\x1b\[(\d+);1H/);
    for (let i = 1; i < parts.length; i += 2) this.lines[Number(parts[i]) - 1] = parts[i + 1].replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
    return true;
  };
  text() {
    return this.lines.map(l => l ?? "").join("\n");
  }
  row(s: string) {
    return this.lines.findIndex(l => (l ?? "").includes(s));
  }
}

export interface LiveThread {
  pane: number;
  title: string;
  session?: string;
  workspace?: number;
  status?: string;
  section?: string;
  needs_input?: boolean;
  dormant?: boolean;
}

export const WORKSPACES = [
  { id: 1, name: "main", cwd: "/w/main" },
  { id: 2, name: "second", cwd: "/w/second" },
];

/** Presets with plain made-up ids, so no test pins the built-in list. */
export const PRESETS: PresetFile = {
  presets: [
    { name: "Alpha low", agent: "claude", model: "model-alpha", effort: "low" },
    { name: "Beta high", agent: "claude", model: "model-beta", effort: "high" },
    { name: "Gamma max", agent: "claude", model: "model-gamma", effort: "max" },
  ],
  default: "Alpha low",
  dispatcher: { model: "model-dispatch", effort: "medium" },
  escalate: { model: "model-escalate", effort: "medium" },
};

export type ModelCall = { req: ModelRequest; resolve: (v: unknown) => void; reject: (e: Error) => void };

export interface Options {
  threads?: LiveThread[];
  columns?: number;
  rows?: number;
  /** Reuse a state folder (a restart). */
  state?: string;
  /** The App's Ctrl+V clipboard reader; none when not given. */
  clipboard?: (state: string) => { pictures: string[] } | { error: string };
  /** The App's clock; the real one when not given. */
  now?: () => number;
  /** The App's copier for a mouse selection; none when not given. */
  copy?: (text: string) => void;
  /** Give the App the state folder as `AppDeps.state` (pins are kept there); without it pins last for the run only. */
  withState?: boolean;
  /** How long the list sits untouched before a new card opens by itself, in milliseconds. Off when not given: a
   * test of anything else must not have a card open under it. */
  popIdleMs?: number | null;
}

export const DEFAULT_THREADS: LiveThread[] = [
  { pane: 7, title: "Lake drawdown" },
  { pane: 8, title: "Weekly check-in" },
];

const made: string[] = [];
export function cleanAll() {
  while (made.length) cleanup(made.pop()!);
}

export function harness(o: Options = {}) {
  const threads = o.threads ?? DEFAULT_THREADS;
  const state = o.state ?? tmpDir();
  if (!o.state) made.push(state);
  const store = new CardStore(state);
  const wsOf = (t: LiveThread) => WORKSPACES.find(w => w.id === (t.workspace ?? 1))!;
  const list = listJson({
    panes: threads.map(t => ({
      id: t.pane,
      tab: t.pane,
      workspace: wsOf(t).id,
      cwd: wsOf(t).cwd,
      dormant: t.dormant ?? false,
      agent: { provider: "claude", session: t.session ?? `s-${t.pane}` },
    })),
    workspaces: WORKSPACES,
    viewers: [{ id: 42, workspace: 1, pane: 1, active: 5 }],
  });
  const corgi = new HeldCorgi(list);
  const modelCalls: ModelCall[] = [];
  const model = (req: ModelRequest) => {
    const d = deferred<unknown>();
    modelCalls.push({ req, resolve: d.resolve, reject: d.reject });
    return d.promise;
  };
  const sink = new Sink();
  const columns = o.columns ?? 100;
  const rows = o.rows ?? 50;
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi-never-run",
    model,
    summaries: { get: () => null, busy: 0, refresh: async () => {} } as any,
    ownPane: 1,
    exe: "/opt/whistle",
    outbox: join(state, "outbox"),
    stdin: {} as any,
    stdout: { columns, rows, write: sink.write, on: () => {} } as any,
    cards: store,
    presets: PRESETS,
    ...(o.clipboard ? { clipboard: o.clipboard } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.copy ? { copy: o.copy } : {}),
    ...(o.withState ? { state } : {}),
    popIdleMs: o.popIdleMs ?? null,
  });
  const watch = (ts: LiveThread[] = threads): WatchSummary => {
    const byWs = new Map<number, LiveThread[]>();
    for (const t of ts) byWs.set(wsOf(t).id, [...(byWs.get(wsOf(t).id) ?? []), t]);
    return {
      running: true,
      workspaces: [...byWs].map(([id, list]) => ({
        id,
        name: WORKSPACES.find(w => w.id === id)!.name,
        agents: list.map(t => ({
          pane: t.pane,
          headless: null,
          title: t.title,
          provider: "claude",
          section: t.section ?? (t.status === "working" ? "working" : "idle"),
          needs_input: t.needs_input ?? false,
          unread: false,
          status: t.status ?? "idle",
          detail: "",
        })),
      })),
    };
  };
  const asker = (pane: number): Asker => {
    const t = threads.find(x => x.pane === pane);
    const ws = t ? wsOf(t) : WORKSPACES[0];
    return { pane, headless: null, provider: "claude", session: t?.session ?? `s-${pane}`, workspace: { id: ws.id, name: ws.name }, cwd: ws.cwd, title: t?.title ?? `pane ${pane}` };
  };
  let n = 0;
  /** Files an agent's card from `pane`, each one a second younger than the last unless `created` is given. */
  const file = (pane: number, over: Partial<NewCard> = {}): Card => {
    n++;
    return store.file({
      created: new Date(Date.now() - 3_600_000 + n * 1000).toISOString(),
      from: asker(pane),
      kind: "direction",
      question: `Question ${n} from pane ${pane}?`,
      options: [
        { label: "A", line: "the first way" },
        { label: "B", line: "the second way" },
      ],
      pick: { label: "B", why: "it is simpler" },
      blocks: "",
      pictures: [],
      ships_unless: false,
      ...over,
    } as NewCard);
  };
  const ready = async () => {
    app.loadCards();
    app.onWatch(watch());
    await (app as any).refreshList();
    await settle();
    app.draw();
  };
  /** Feeds bytes and lets what they start settle, then draws. */
  const keys = async (s: string, n = 4) => {
    app.onInput(s);
    await settle(n);
    app.draw();
  };
  const openId = () => app.view().open?.card?.id ?? null;
  const where = (id: string) => store.find(id)?.where ?? null;
  const readJson = (sub: string, id: string) => JSON.parse(readFileSync(join(state, sub, `${id}.json`), "utf8"));
  const outboxFiles = () => (existsSync(join(state, "outbox")) ? readdirSync(join(state, "outbox")).map(f => join(state, "outbox", f)) : []);
  return { app, corgi, store, state, sink, modelCalls, watch, asker, file, ready, keys, openId, where, readJson, outboxFiles, columns, rows };
}
export type Harness = ReturnType<typeof harness>;

/** The prompt's id (T1, C2, W1, F1, P3) on the line that holds `needle`. */
export function idFor(prompt: string, letter: string, needle: string): string {
  const line = prompt.split("\n").find(l => new RegExp(`^${letter}\\d+: `).test(l) && l.includes(needle));
  if (!line) throw Error(`no ${letter} line holds ${JSON.stringify(needle)} in the dispatcher's prompt`);
  return line.slice(0, line.indexOf(":"));
}

export function proposal(p: Partial<{ kind: string; target: string; workspace: string; folder: string; preset: string; text: string; reason: string }>) {
  return { kind: "forward", target: "", workspace: "", folder: "", preset: "", text: "", reason: "it fits", ...p };
}

/** Words a screen or a message to a thread must not use for the person. */
export const PERSON_WORDS = /\b(owner|he|she|him|her|his|hers)\b/i;
