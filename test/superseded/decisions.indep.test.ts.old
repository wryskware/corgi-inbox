// Independent tests of the reading side of declared decisions (PLAN-decisions.md,
// README "Screen"): the Decisions section driven through the app's own key path
// (raw terminal bytes in, Corgi calls and card files out). Fakes only: a
// recording Corgi whose `message` calls the test releases, a model whose route
// answers the test releases, a real CardStore in a temporary folder, and a sink
// for the screen. The app is never started (no watch, no TTY, no timers but
// its one-shot list refresh). Expectations come from the plan and README.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { App } from "./app";
import type { CorgiRunner, RunResult, WatchSummary } from "./corgi";
import type { ModelRequest } from "./model";
import { CardStore, type Card } from "./cards";
import { cleanup, listJson, tmpDir } from "../test/helpers";

type Pending<T> = { resolve: (v: T) => void; reject: (e: Error) => void };
function deferred<T>() {
  let p!: Pending<T>;
  const promise = new Promise<T>((resolve, reject) => (p = { resolve, reject }));
  return { promise, ...p };
}
/** A macrotask turn: every already-settled promise chain has run. */
const settle = () => new Promise<void>(r => setImmediate(r));

class HeldCorgi implements CorgiRunner {
  calls: { args: string[]; stdin: string | undefined }[] = [];
  held: Pending<RunResult>[] = [];
  constructor(private list: string) {}
  run(args: string[], stdin?: string): Promise<RunResult> {
    this.calls.push({ args: [...args], stdin });
    if (args[0] === "message") {
      const d = deferred<RunResult>();
      this.held.push(d);
      return d.promise;
    }
    if (args[0] === "list") return Promise.resolve({ code: 0, stdout: this.list, stderr: "" });
    return Promise.resolve({ code: 0, stdout: "ok\n", stderr: "" });
  }
  messages() {
    return this.calls.filter(c => c.args[0] === "message");
  }
}

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
const refused = (name: string): RunResult => ({ code: 1, stdout: "", stderr: `corgi: ${name}\n` });
const ENTER = "\r",
  TAB = "\t",
  ESC = "\x1b",
  DOWN = "\x1b[B";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});

const OWN_PANE = 1;
/** Live threads: pane 7 ("clouds", session s-7) and pane 8 ("water", session s-8), both in workspace 1. */
function harness(live: { pane: number; title: string; session: string }[] = [
  { pane: 7, title: "clouds", session: "s-7" },
  { pane: 8, title: "water", session: "s-8" },
]) {
  const state = tmpDir();
  made.push(state);
  const store = new CardStore(state);
  const list = listJson({
    panes: live.map(t => ({ id: t.pane, tab: t.pane, workspace: 1, cwd: "/w", agent: { provider: "claude", session: t.session } })),
    workspaces: [{ id: 1, name: "main", cwd: "/w" }],
    viewers: [{ id: 42, workspace: 1, pane: OWN_PANE, active: 5 }],
  });
  const corgi = new HeldCorgi(list);
  const routeCalls: { req: ModelRequest; answer: Pending<unknown> }[] = [];
  const model = (req: ModelRequest) => {
    const d = deferred<unknown>();
    routeCalls.push({ req, answer: d });
    return d.promise;
  };
  const summaries = { get: () => null, busy: 0, refresh: async () => {} };
  const stdout = { columns: 100, rows: 40, write: () => true, on: () => {} };
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi-never-run",
    model,
    summaries: summaries as any,
    ownPane: OWN_PANE,
    exe: "/opt/whistle",
    outbox: "/nonexistent/outbox",
    cards: store,
    stdin: {} as any,
    stdout: stdout as any,
  });
  const agent = (pane: number, title: string) => ({
    pane,
    headless: null,
    title,
    provider: "claude",
    section: "idle",
    needs_input: false,
    unread: false,
    status: "idle",
    detail: "",
  });
  const summary: WatchSummary = { running: true, workspaces: [{ id: 1, name: "main", agents: live.map(t => agent(t.pane, t.title)) }] };
  app.onWatch(summary);

  /** Waits (bounded) until the app has read Corgi's list, so it knows which threads are live. */
  const listed = async () => {
    const end = Date.now() + 3000;
    while (!corgi.calls.some(c => c.args[0] === "list")) {
      if (Date.now() > end) throw Error("the app never asked for corgi list --json");
      await Bun.sleep(10);
    }
    await settle();
    await settle();
  };
  const shown = (): Card | null => (app.view() as any).decision?.card ?? null;
  const file = (over: Partial<Card> & { question: string }, created: Date = new Date(Date.now() - 60_000)) =>
    store.file(
      {
        created: created.toISOString(),
        from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "clouds" },
        kind: "look",
        options: [
          { label: "A", line: "dark blue, reads as night" },
          { label: "B", line: "violet dusk, matches the logo" },
        ],
        pick: { label: "B", why: "ties the title to the logo" },
        blocks: "",
        pictures: [],
        ships_unless: false,
        ...over,
      },
      created,
    );
  const openFile = (id: string) => join(state, "open", `${id}.json`);
  const resolvedFile = (id: string) => join(state, "resolved", `${id}.json`);
  return { app, corgi, routeCalls, store, state, listed, shown, file, openFile, resolvedFile };
}

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
function expectNoStray(state: string) {
  for (const sub of ["open", "resolved", "withdrawn"])
    for (const n of existsSync(join(state, sub)) ? readdirSync(join(state, sub)) : []) {
      expect(`${sub}/${n}`).toMatch(/^[a-z]+\/[A-Za-z0-9][A-Za-z0-9_-]*\.json$/);
      expect(() => readJson(join(state, sub, n))).not.toThrow();
    }
}
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const Q = "Which sky colour should the title screen use?";

describe("the order of the Decisions section", () => {
  // superseded: "Rank of a card: priority (high, normal, low), then kind (approval, chore, direction, look, none), then the oldest `created`, then id." (no "blocking first")
  test.skip("approval and chore, then direction, then look; blocking first, then oldest; ships-unless never; Tab puts the shown one to the back", async () => {
    const h = harness();
    // Filed in a scrambled order, so file order cannot pass for the rule.
    const l3 = h.file({ kind: "look", question: "L3 look, no blocks, 3 h" }, ago(180));
    const d1 = h.file({ kind: "direction", question: "D1 direction, newest of all" }, ago(5));
    const l2 = h.file({ kind: "look", question: "L2 look, blocks, 1 h", blocks: "title render" }, ago(60));
    const s1 = h.file({ kind: "look", question: "S1 shipped, oldest, blocks", blocks: "x", ships_unless: true }, ago(600));
    const c1 = h.file({ kind: "chore", question: "C1 chore, no blocks, 2 h", options: [], pick: null }, ago(120));
    const l1 = h.file({ kind: "look", question: "L1 look, no blocks, 5 h" }, ago(300));
    const a2 = h.file({ kind: "approval", question: "A2 approval, blocks, 10 min", blocks: "release" }, ago(10));
    const l4 = h.file({ kind: "look", question: "L4 look, blocks, 4 h", blocks: "sky" }, ago(240));
    h.app.loadCards();

    const expected = [a2, c1, d1, l4, l2, l1, l3].map(i => i.question);
    const seen: string[] = [];
    for (let i = 0; i < expected.length; i++) {
      seen.push(h.shown()?.question ?? "(none)");
      h.app.onInput(TAB);
    }
    expect(seen).toEqual(expected);
    expect(seen).not.toContain(s1.question);
    // Every card went to the back once: the first comes round again, nothing was dropped.
    expect(h.shown()?.question).toBe(a2.question);
    expect(h.corgi.messages()).toHaveLength(0);
  });
});

describe("answering through the app's key path", () => {
  // superseded: "What a thread receives": every message carries the `[whistle card ID]` label line and the reply line
  test.skip("a digit then Enter, pressed in bursts, sends the picked option once to the asking pane", async () => {
    const h = harness();
    const it = h.file({ question: Q });
    h.app.loadCards();
    await h.listed();

    h.app.onInput("2" + ENTER + ENTER + ENTER);
    await settle();
    h.app.onInput(ENTER + ENTER); // still sending
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    // The README gives the frame; the picked option may be sent as its label or as "label: line".
    expect(["B", "B: violet dusk, matches the logo"].map(a => `Answer to your question "${Q}": ${a}`)).toContain(m.stdin!);

    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await settle();
    h.app.onInput(ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    expect(existsSync(h.openFile(it.id))).toBe(false);
  });

  // superseded: "What a thread receives": every message carries the `[whistle card ID]` label line and the reply line
  test.skip("a typed answer goes word for word; success moves the card to resolved/ with answer, answered_at and reached", async () => {
    const h = harness();
    const it = h.file({ question: Q });
    h.app.loadCards();
    await h.listed();

    const before = Date.now();
    h.app.onInput("keep the dark blue, but warmer");
    await settle();
    expect(h.corgi.messages()).toHaveLength(0); // typing alone sends nothing
    h.app.onInput(ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toBe(`Answer to your question "${Q}": keep the dark blue, but warmer`);
    expect(existsSync(h.openFile(it.id))).toBe(true); // not closed before the send succeeds

    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await settle();
    await settle();
    expect(existsSync(h.openFile(it.id))).toBe(false);
    const done = readJson(h.resolvedFile(it.id));
    expect(done.answer).toBe("keep the dark blue, but warmer");
    expect(done.reached).toBe(true);
    const at = Date.parse(done.answered_at);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 1000);
    expect(done.question).toBe(Q);
    expectNoStray(h.state);
  });

  test("nothing is sent without Enter, and Enter on an empty answer sends nothing", async () => {
    const h = harness();
    const it = h.file({ question: Q });
    h.app.loadCards();
    await h.listed();

    h.app.onInput(ENTER + ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(0);
    h.app.onInput("2");
    h.app.onInput(" and a note");
    await settle();
    expect(h.corgi.messages()).toHaveLength(0);
    expect(existsSync(h.openFile(it.id))).toBe(true);
  });

  // superseded: "What a thread receives": every message carries the `[whistle card ID]` label line and the reply line
  test.skip("a refused send keeps the answer and the card; Enter right after does not resend; Esc then Enter sends it again", async () => {
    const h = harness();
    const it = h.file({ question: Q });
    h.app.loadCards();
    await h.listed();

    h.app.onInput("make it violet" + ENTER);
    await settle();
    h.corgi.held[0].resolve(refused("AgentBusy"));
    await settle();
    await settle();
    expect(existsSync(h.openFile(it.id))).toBe(true);
    expect(existsSync(h.resolvedFile(it.id))).toBe(false);

    h.app.onInput(ENTER + ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);

    h.app.onInput(ESC);
    h.app.onInput(ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(2);
    expect(h.corgi.messages()[1].stdin).toBe(`Answer to your question "${Q}": make it violet`);
    h.corgi.held[1].resolve(ok("messaged pane 7\n"));
    await settle();
    await settle();
    expect(readJson(h.resolvedFile(it.id)).answer).toBe("make it violet");
    expectNoStray(h.state);
  });

  // superseded: "What a thread receives": every message carries the `[whistle card ID]` label line and the reply line
  test.skip("a card filed while another is shown and part-answered does not take its keys or its Enter", async () => {
    const h = harness();
    const look = h.file({ question: Q }, ago(30));
    h.app.loadCards();
    await h.listed();
    expect(h.shown()?.id).toBe(look.id);

    h.app.onInput("half an ");
    const approval = h.file(
      {
        kind: "approval",
        question: "May I delete the old save files?",
        blocks: "release",
        from: { pane: 8, headless: null, provider: "claude", session: "s-8", workspace: { id: 1, name: "main" }, cwd: "/w", title: "water" },
      },
      ago(60),
    );
    h.app.loadCards();
    h.app.onInput("answer" + ENTER);
    await settle();

    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toBe(`Answer to your question "${Q}": half an answer`);
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await settle();
    await settle();
    expect(existsSync(h.resolvedFile(look.id))).toBe(true);
    expect(existsSync(h.openFile(approval.id))).toBe(true);
    expect(h.shown()?.id).toBe(approval.id); // its turn comes after
  });
});

describe("a thread that is gone", () => {
  test("the answer is not messaged to the old pane; it goes through the router box, and the card closes only when that send succeeds", async () => {
    const h = harness([{ pane: 7, title: "clouds", session: "s-7" }]);
    const it = h.file({
      question: Q,
      from: { pane: 9, headless: null, provider: "claude", session: "s-9", workspace: { id: 1, name: "main" }, cwd: "/w", title: "closed one" },
    });
    h.app.loadCards();
    await h.listed();

    h.app.onInput("violet" + ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(0);
    expect(h.app.box.text).toContain("violet");
    expect(h.routeCalls).toHaveLength(1); // the router box proposes threads
    expect(existsSync(h.openFile(it.id))).toBe(true);

    h.routeCalls[0].answer.resolve({ ranked: [{ id: "T1", reason: "owns it" }], new_thread: { fits_better: false, workspace_id: 1, reason: "" } });
    await settle();
    expect(h.corgi.messages()).toHaveLength(0); // a proposal alone sends nothing
    h.app.onInput(ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toContain("violet");
    expect(existsSync(h.openFile(it.id))).toBe(true); // not before the send succeeds

    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await settle();
    await settle();
    expect(existsSync(h.openFile(it.id))).toBe(false);
    const done = readJson(h.resolvedFile(it.id));
    expect(done.reached).toBe(true);
    expect(done.answer).toContain("violet");
    expectNoStray(h.state);
  });

  test("a refused router send leaves the card open", async () => {
    const h = harness([{ pane: 7, title: "clouds", session: "s-7" }]);
    const it = h.file({
      question: Q,
      from: { pane: 9, headless: null, provider: "claude", session: "s-9", workspace: { id: 1, name: "main" }, cwd: "/w", title: "closed one" },
    });
    h.app.loadCards();
    await h.listed();
    h.app.onInput("violet" + ENTER);
    await settle();
    h.routeCalls[0].answer.resolve({ ranked: [{ id: "T1", reason: "owns it" }], new_thread: { fits_better: false, workspace_id: 1, reason: "" } });
    await settle();
    h.app.onInput(ENTER);
    await settle();
    h.corgi.held[0].resolve(refused("AgentBusy"));
    await settle();
    await settle();
    expect(existsSync(h.openFile(it.id))).toBe(true);
    expect(existsSync(h.resolvedFile(it.id))).toBe(false);
  });

  test("the pane lives on but runs another conversation: the old card is not messaged into it", async () => {
    const h = harness([{ pane: 7, title: "clouds", session: "s-7" }]);
    h.file({
      question: Q,
      from: { pane: 7, headless: null, provider: "claude", session: "s-old", workspace: { id: 1, name: "main" }, cwd: "/w", title: "earlier" },
    });
    h.app.loadCards();
    await h.listed();
    h.app.onInput("violet" + ENTER + ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(0);
  });
});

describe("the ships-unless digest", () => {
  // superseded: "What a thread receives": every message carries the `[whistle card ID]` label line and the reply line
  test.skip("objecting turns the card into a normal one and sends nothing; the answer then goes as an objection", async () => {
    const h = harness();
    const it = h.file({ question: Q, ships_unless: true });
    h.app.loadCards();
    await h.listed();
    expect(h.shown()).toBeNull(); // it takes no turn

    h.app.onInput(DOWN); // from the router focus: select its row
    h.app.onInput(ENTER); // object
    await settle();
    expect(h.corgi.messages()).toHaveLength(0);
    expect(readJson(h.openFile(it.id)).ships_unless).toBe(false);
    expect(h.shown()?.id).toBe(it.id);
    expectNoStray(h.state);

    h.app.onInput("keep it night blue" + ENTER);
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toBe(`Objection to what you shipped for "${Q}" (you went ahead with B): keep it night blue`);
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await settle();
    await settle();
    expect(readJson(h.resolvedFile(it.id)).answer).toBe("keep it night blue");
    expectNoStray(h.state);
  });
});
