// Independent tests of the send rule through the app's own key path
// (raw terminal bytes in, Corgi calls out), for the timing an impatient
// person produces: Enter pressed in bursts, a routing answer that arrives
// after Esc and a fresh Enter, keys pressed after a refused send.
// Fakes only: a recording Corgi, a model whose answers the test releases,
// and a sink for the screen. The app is never started (no watch, no TTY).
import { describe, expect, test } from "bun:test";
import { App } from "./app";
import type { CorgiRunner, RunResult, WatchSummary } from "./corgi";
import type { ModelRequest } from "./model";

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
  /** `message` calls wait for the test; everything else answers at once. */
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

const OWN_PANE = 1;
const listJson = JSON.stringify({
  ok: true,
  result: { panes: [], workspaces: [], headless_sessions: [] },
  viewers: [{ id: 42, workspace: 1, pane: OWN_PANE, active: 5 }],
});

function harness() {
  const corgi = new HeldCorgi(listJson);
  const routeCalls: { req: ModelRequest; answer: Pending<unknown> }[] = [];
  const model = (req: ModelRequest) => {
    const d = deferred<unknown>();
    routeCalls.push({ req, answer: d });
    return d.promise;
  };
  const summaries = { get: () => null, busy: 0, refresh: async () => {} };
  const stdout = { columns: 100, rows: 30, write: () => true, on: () => {} };
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi-never-run",
    model,
    summaries: summaries as any,
    ownPane: OWN_PANE,
    exe: "/opt/whistle",
    outbox: "/nonexistent/outbox",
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
  const summary: WatchSummary = {
    running: true,
    workspaces: [{ id: 1, name: "main", agents: [agent(7, "clouds"), agent(8, "water")] }],
  };
  app.onWatch(summary);
  return { app, corgi, routeCalls };
}

/** The route answer naming thread T<n> (order as given to the model) as best. */
const pick = (n: number) => ({ ranked: [{ id: `T${n}`, reason: "owns it" }], new_thread: { fits_better: false, workspace_id: 1, reason: "" } });
const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
const refused = (name: string): RunResult => ({ code: 1, stdout: "", stderr: `corgi: ${name}\n` });

describe("the app's key path", () => {
  test("Enter in a burst on the proposal, and while the send runs, delivers once", async () => {
    const { app, corgi, routeCalls } = harness();
    app.onInput("ship it\r\r\r"); // Enter three times before routing answers
    await settle();
    expect(routeCalls).toHaveLength(1);
    expect(corgi.messages()).toHaveLength(0);

    routeCalls[0].answer.resolve(pick(1));
    await settle();
    expect(corgi.messages()).toHaveLength(0); // a proposal alone sends nothing

    app.onInput("\r\r\r"); // confirm, then twice more while it sends
    await settle();
    expect(corgi.messages()).toHaveLength(1);
    corgi.held[0].resolve(ok("messaged pane 7\n"));
    await settle();
    app.onInput("\r");
    await settle();
    expect(corgi.messages()).toHaveLength(1);
    expect(corgi.messages()[0].stdin).toBe("ship it");
  });

  test("a routing answer that arrives after Esc and a fresh Enter is not the proposal", async () => {
    const { app, corgi, routeCalls } = harness();
    const order = () => routeCalls[0].req.prompt; // which thread is T1 / T2
    app.onInput("about the clouds\r");
    await settle();
    app.onInput("\x1b"); // Esc: cancel
    app.onInput(" and water\r"); // edit, route again
    await settle();
    expect(routeCalls).toHaveLength(2);

    const t1IsClouds = order().indexOf('"clouds"') < order().indexOf('"water"');
    const clouds = t1IsClouds ? 1 : 2,
      water = t1IsClouds ? 2 : 1;
    routeCalls[0].answer.resolve(pick(clouds)); // stale: answers the cancelled text
    await settle();
    app.onInput("\r"); // must not send on the stale proposal
    await settle();
    expect(corgi.messages()).toHaveLength(0);

    routeCalls[1].answer.resolve(pick(water));
    await settle();
    app.onInput("\r");
    await settle();
    expect(corgi.messages()).toHaveLength(1);
    expect(corgi.messages()[0].args).toEqual(["message", "8", "--stdin"]);
    expect(corgi.messages()[0].stdin).toBe("about the clouds and water");
  });

  test("after a refused send no key resends; Tab goes to the thread; the text is kept", async () => {
    const { app, corgi, routeCalls } = harness();
    app.onInput("\x1b[200~line one\nline two\x1b[201~\r"); // a pasted two-line message, then Enter
    await settle();
    routeCalls[0].answer.resolve(pick(1));
    await settle();
    app.onInput("\r");
    await settle();
    corgi.held[0].resolve(refused("AgentBusy"));
    await settle();

    app.onInput("\r\r\x1b[A\x1b[Bx\x7f\r\x03\r"); // Enter, arrows, typing, backspace, Ctrl-C, Enter
    await settle();
    expect(corgi.messages()).toHaveLength(1);
    expect(app.box.text).toBe("line one\nline two");

    // Tab from a refused send offers the thread: a focus, never a message.
    const again = harness();
    again.app.onInput("hi\r");
    await settle();
    again.routeCalls[0].answer.resolve(pick(1));
    await settle();
    again.app.onInput("\r");
    await settle();
    again.corgi.held[0].resolve(refused("DeliveryUnknown"));
    await settle();
    again.app.onInput("\t");
    await settle();
    expect(again.corgi.messages()).toHaveLength(1);
    expect(again.corgi.calls.some(c => c.args[0] === "focus")).toBe(true);
    expect(again.app.box.text).toBe("hi");
  });
});
