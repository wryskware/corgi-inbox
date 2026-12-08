// Independent tests of the quiet-thread fold (owner request relayed
// 2026-12-08; README "Needs you" / "Working"): threads that need nothing
// (idle, done, asleep, anything not working or blocked) are folded into one
// count line, so the waiting threads and the working ones are never pushed
// down by them. The fold opens and closes with Enter or a click, and routing
// still sees every thread. Expectations come from that requirement and the
// chosen design, not from the code.
// Fakes only: a recording Corgi, a model stub, a screen rebuilt from what the
// app writes. The app is never started (no watch, no TTY, no timers of its own
// beyond the list refresh it schedules, which each test waits out).
import { describe, expect, test } from "bun:test";
import { App } from "./app";
import type { CorgiRunner, RunResult, WatchSummary } from "./corgi";
import type { ModelRequest } from "./model";
import { listJson } from "../test/helpers";

class RecordingCorgi implements CorgiRunner {
  calls: { args: string[]; stdin?: string }[] = [];
  constructor(public list: string) {}
  async run(args: string[], stdin?: string): Promise<RunResult> {
    this.calls.push({ args: [...args], stdin });
    if (args[0] === "list") return { code: 0, stdout: this.list, stderr: "" };
    return { code: 0, stdout: "ok\n", stderr: "" };
  }
  focuses() {
    return this.calls.filter(c => c.args[0] === "focus").map(c => c.args);
  }
  messages() {
    return this.calls.filter(c => c.args[0] === "message");
  }
}

/** Rebuilds the screen from what the app wrote: `ESC[row;1H` then the row's text. */
class Screen {
  lines: string[] = [];
  write = (s: string) => {
    const parts = s.split(/\x1b\[(\d+);1H/);
    for (let i = 1; i < parts.length; i += 2) this.lines[Number(parts[i]) - 1] = parts[i + 1].replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
    return true;
  };
  text() {
    return this.lines.map(l => l ?? "").join("\n");
  }
  /** The 0-based row holding `s`, or -1. */
  row(s: string) {
    return this.lines.findIndex(l => (l ?? "").includes(s));
  }
  /** The selected list row (drawn with the ▌ marker), or null. */
  selected(): string | null {
    const l = this.lines.find(x => (x ?? "").startsWith(" ▌ "));
    return l ? l.trim() : null;
  }
}

const settle = () => new Promise<void>(r => setImmediate(r));
async function until(what: string, cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
  for (let i = 0; i < 3; i++) await settle();
}

const DOWN = "\x1b[B",
  UP = "\x1b[A",
  ENTER = "\r";
const click = (row0: number) => `\x1b[<0;6;${row0 + 1}M\x1b[<0;6;${row0 + 1}m`;

type Agent = { pane: number; title: string; status?: string; section?: string; needs_input?: boolean; unread?: boolean };
const agent = (a: Agent) => ({
  pane: a.pane,
  headless: null,
  title: a.title,
  provider: "claude",
  section: a.section ?? (a.status === "working" ? "working" : "idle"),
  needs_input: a.needs_input ?? false,
  unread: a.unread ?? false,
  status: a.status ?? "idle",
  detail: "",
});
const summary = (agents: Agent[]): WatchSummary => ({ running: true, workspaces: [{ id: 1, name: "main", agents: agents.map(agent) }] });

const OWN_PANE = 1;
const VIEWER = 42;

/** The mix the requirement is about. Waiting overrides status; asleep overrides working. */
const MIX: Agent[] = [
  { pane: 10, title: "asks-approval", status: "working", section: "needs_input", needs_input: true },
  { pane: 11, title: "ready-idle", status: "idle", section: "ready" },
  { pane: 12, title: "busy-builder", status: "working" },
  { pane: 13, title: "held-up", status: "blocked" },
  { pane: 14, title: "idle-alpha", status: "idle" },
  { pane: 15, title: "done-beta", status: "done" },
  { pane: 16, title: "sleepy-gamma", status: "working" }, // dormant in `corgi list`
  { pane: 17, title: "exited-delta", status: "exited" },
];
const QUIET_TITLES = ["idle-alpha", "done-beta", "sleepy-gamma", "exited-delta"];
const QUIET_PANE: Record<string, number> = { "idle-alpha": 14, "done-beta": 15, "sleepy-gamma": 16, "exited-delta": 17 };

async function harness(agents: Agent[] = MIX, model?: (req: ModelRequest) => Promise<unknown>) {
  const list = listJson({
    panes: agents.map(a => ({
      id: a.pane,
      tab: a.pane,
      workspace: 1,
      cwd: "/w",
      dormant: a.title === "sleepy-gamma",
      agent: { provider: "claude", session: `s-${a.pane}` },
    })),
    workspaces: [{ id: 1, name: "main", cwd: "/w" }],
    viewers: [{ id: VIEWER, workspace: 1, pane: OWN_PANE, active: 5 }],
  });
  const corgi = new RecordingCorgi(list);
  const screen = new Screen();
  const stdout = { columns: 120, rows: 60, write: screen.write, on: () => {} };
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi-never-run",
    model:
      model ??
      (async () => {
        throw Error("no model in this test");
      }),
    cards: { get: () => null, busy: 0, refresh: async () => {} } as any,
    ownPane: OWN_PANE,
    exe: "/opt/corgi-inbox",
    outbox: "/nonexistent/outbox",
    stdin: {} as any,
    stdout: stdout as any,
  });
  app.onWatch(summary(agents));
  // The list (which carries `dormant`) arrives after the app's own short delay.
  await until("the first corgi list", () => corgi.calls.some(c => c.args[0] === "list"));
  return { app, corgi, screen };
}

/** Feeds keys and lets any Corgi call they start finish. */
async function keys(app: App, s: string) {
  app.onInput(s);
  for (let i = 0; i < 3; i++) await settle();
}

const FOLD = "idle or asleep";

describe("quiet threads fold into one line", () => {
  test("a mix lands in place: waiting under NEEDS YOU, working and blocked under WORKING, the rest only as a count", async () => {
    const { screen } = await harness();
    const at = (s: string) => screen.row(s);
    const needs = at("NEEDS YOU"),
      working = at("WORKING"),
      fold = at(FOLD);
    expect(needs).toBeGreaterThanOrEqual(0);
    // Waiting wins over status: a working thread at a prompt, and an idle ready one, both wait.
    for (const t of ["asks-approval", "ready-idle"]) {
      expect(at(t)).toBeGreaterThan(needs);
      expect(at(t)).toBeLessThan(working);
    }
    // Active threads are listed under WORKING, above the fold line.
    for (const t of ["busy-builder", "held-up"]) {
      expect(at(t)).toBeGreaterThan(working);
      expect(at(t)).toBeLessThan(fold);
    }
    // Idle, done, asleep (even if Corgi still says working) and exited: not listed.
    for (const t of QUIET_TITLES) expect(screen.text()).not.toContain(t);
    // One fold line, closed, counting exactly the quiet threads.
    expect(screen.lines.filter(l => (l ?? "").includes(FOLD))).toHaveLength(1);
    expect(screen.lines[fold]).toContain(`▸ ${QUIET_TITLES.length} ${FOLD}`);
    expect(screen.lines[fold]).toContain("lists");
  });

  test("with the fold closed, ↓ and ↑ walk the listed rows and the fold line, never a quiet thread", async () => {
    const { app, corgi, screen } = await harness();
    const seen: (string | null)[] = [];
    for (let i = 0; i < 8; i++) {
      await keys(app, DOWN);
      seen.push(screen.selected());
    }
    for (let i = 0; i < 8; i++) {
      await keys(app, UP);
      seen.push(screen.selected());
    }
    for (const s of seen) for (const q of QUIET_TITLES) expect(s ?? "").not.toContain(q);
    // The bottom of the walk is the fold line itself.
    expect(seen[7]).toContain(FOLD);
    // Every listed thread and the fold line were reachable.
    for (const t of ["asks-approval", "ready-idle", "busy-builder", "held-up", FOLD]) expect(seen.some(s => s?.includes(t))).toBe(true);
    expect(corgi.focuses()).toEqual([]);
  });

  test("Enter on the fold line lists the quiet threads under it; Enter on one focuses its pane; Enter on the fold again hides them", async () => {
    const { app, corgi, screen } = await harness();
    for (let i = 0; i < 5; i++) await keys(app, DOWN); // 2 waiting + 2 working, then the fold
    expect(screen.selected()).toContain(FOLD);

    await keys(app, ENTER);
    expect(corgi.focuses()).toEqual([]); // the fold line is not a thread
    const fold = screen.row(FOLD);
    expect(screen.lines[fold]).toContain(`▾ ${QUIET_TITLES.length} ${FOLD}`);
    expect(screen.lines[fold]).toContain("hides");
    for (const t of QUIET_TITLES) expect(screen.row(t)).toBeGreaterThan(fold);

    // The quiet threads are now selectable; walk to the last one and go to it.
    for (let i = 0; i < 4; i++) await keys(app, DOWN);
    expect(screen.selected()).toContain("exited-delta");
    await keys(app, ENTER);
    await until("the focus call", () => corgi.focuses().length > 0);
    expect(corgi.focuses()).toEqual([["focus", String(QUIET_PANE["exited-delta"]), "--viewer", String(VIEWER)]]);

    // Back up to the fold line and close it.
    for (let i = 0; i < 4; i++) await keys(app, UP);
    expect(screen.selected()).toContain(FOLD);
    await keys(app, ENTER);
    expect(screen.lines[screen.row(FOLD)]).toContain(`▸ ${QUIET_TITLES.length} ${FOLD}`);
    for (const t of QUIET_TITLES) expect(screen.text()).not.toContain(t);
    expect(corgi.focuses()).toHaveLength(1);
  });

  test("a click on the fold line opens it, a click on a quiet thread focuses it, a click on the fold closes it", async () => {
    const { app, corgi, screen } = await harness();
    await keys(app, click(screen.row(FOLD)));
    expect(corgi.focuses()).toEqual([]);
    expect(screen.lines[screen.row(FOLD)]).toContain("▾");
    for (const t of QUIET_TITLES) expect(screen.row(t)).toBeGreaterThan(screen.row(FOLD));

    await keys(app, click(screen.row("sleepy-gamma")));
    await until("the focus call", () => corgi.focuses().length > 0);
    expect(corgi.focuses()).toEqual([["focus", String(QUIET_PANE["sleepy-gamma"]), "--viewer", String(VIEWER)]]);

    await keys(app, click(screen.row(FOLD)));
    expect(screen.lines[screen.row(FOLD)]).toContain("▸");
    for (const t of QUIET_TITLES) expect(screen.text()).not.toContain(t);
    expect(corgi.focuses()).toHaveLength(1);
  });

  test("closing the fold with a quiet thread selected leaves no quiet thread selected: Enter then focuses nothing", async () => {
    const { app, corgi, screen } = await harness();
    await keys(app, click(screen.row(FOLD))); // open
    for (let i = 0; i < 6; i++) await keys(app, DOWN);
    // Wherever the walk started, it ends inside the open fold.
    expect(QUIET_TITLES.some(q => screen.selected()?.includes(q))).toBe(true);

    await keys(app, click(screen.row(FOLD))); // close
    for (const q of QUIET_TITLES) expect(screen.selected() ?? "").not.toContain(q);
    await keys(app, ENTER);
    await settle();
    expect(corgi.focuses()).toEqual([]);
  });

  test("a selected working thread that goes idle is folded away with its selection: Enter focuses nothing", async () => {
    const { app, corgi, screen } = await harness();
    for (let i = 0; i < 3; i++) await keys(app, DOWN);
    expect(screen.selected()).toContain("busy-builder");

    const idled = MIX.map(a => (a.title === "busy-builder" ? { ...a, status: "idle", section: "idle" } : a));
    app.onWatch(summary(idled));
    await settle();
    expect(screen.text()).not.toContain("busy-builder");
    expect(screen.lines[screen.row(FOLD)]).toContain(`▸ ${QUIET_TITLES.length + 1} ${FOLD}`);
    expect(screen.selected()).toBeNull();

    await keys(app, ENTER);
    await settle();
    expect(corgi.focuses()).toEqual([]);
  });

  test("an idle thread that starts working leaves the fold and is listed under WORKING; the count drops by one", async () => {
    const { app, screen } = await harness();
    const woke = MIX.map(a => (a.title === "idle-alpha" ? { ...a, status: "working", section: "working" } : a));
    app.onWatch(summary(woke));
    await settle();
    expect(screen.row("idle-alpha")).toBeGreaterThan(screen.row("WORKING"));
    expect(screen.row("idle-alpha")).toBeLessThan(screen.row(FOLD));
    expect(screen.lines[screen.row(FOLD)]).toContain(`▸ ${QUIET_TITLES.length - 1} ${FOLD}`);
  });

  test("no fold line when every thread that does not wait is working or blocked", async () => {
    const agents: Agent[] = [
      { pane: 10, title: "asks-approval", status: "idle", section: "needs_input", needs_input: true },
      { pane: 12, title: "busy-builder", status: "working" },
      { pane: 13, title: "held-up", status: "blocked" },
    ];
    const { app, screen } = await harness(agents);
    expect(screen.text()).not.toContain(FOLD);
    for (const t of ["busy-builder", "held-up"]) expect(screen.row(t)).toBeGreaterThan(screen.row("WORKING"));
    // ↓ stops on the last working thread: there is no hidden row below it.
    for (let i = 0; i < 5; i++) await keys(app, DOWN);
    expect(screen.selected()).toContain("held-up");
  });

  test("routing still offers a folded thread, and a message can be sent to it", async () => {
    const prompts: string[] = [];
    const model = async (req: ModelRequest) => {
      prompts.push(req.prompt);
      const line = req.prompt.split("\n").find(l => /^T\d+: /.test(l) && l.includes('"idle-alpha"'));
      const id = line ? line.slice(0, line.indexOf(":")) : "T999";
      return { ranked: [{ id, reason: "owns it" }], new_thread: { fits_better: false, workspace_id: 1, reason: "" } };
    };
    const { app, corgi, screen } = await harness(MIX, model);
    await keys(app, "about the alpha thing" + ENTER);
    await until("the routing proposal", () => prompts.length > 0 && screen.text().includes("Send to:"));
    // Every quiet thread was given to the router, though none is listed.
    for (const t of QUIET_TITLES) expect(prompts[0]).toContain(JSON.stringify(t));
    await keys(app, ENTER);
    await until("the message", () => corgi.messages().length > 0);
    expect(corgi.messages()[0].args).toEqual(["message", String(QUIET_PANE["idle-alpha"]), "--stdin"]);
    expect(corgi.messages()[0].stdin).toBe("about the alpha thing");
  });
});
