// Independent tests of the send rule (brief, "Router"): nothing is sent
// without the confirming Enter on a shown proposal; the words arrive
// byte for byte; one delivery per confirm; after any failure no key resends
// and the typed text is kept.
//
// The driver below plays the app's part in the plainest way: every "send"
// effect the box emits is delivered at once. So if the box ever asked for a
// second send, the fake Corgi would record a second `message`.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CorgiRunner, RunResult } from "./corgi";
import type { Choice } from "./router";
import { RouterBox, type Effect, type Key } from "./router_box";
import { claudePromptArgs, deliver, startNewThread, type Outcome } from "./send";
import type { Thread } from "./threads";
import { cleanup, fakeCorgi, tmpDir } from "../test/helpers";

function mkThread(pane: number, over: Partial<Thread> = {}): Thread {
  return {
    key: `pane:${pane}`,
    pane,
    headless: null,
    title: `thread ${pane}`,
    provider: "claude",
    section: "idle",
    needsInput: false,
    unread: false,
    status: "idle",
    detail: "",
    workspace: { id: 1, name: "main" },
    session: `s${pane}`,
    transcript: null,
    cwd: "/w",
    dormant: false,
    changedAt: null,
    ...over,
  };
}

/** Records every call; answers from a function of the args. */
class RecordingCorgi implements CorgiRunner {
  calls: { args: string[]; stdin: string | undefined }[] = [];
  constructor(private answer: (args: string[]) => RunResult = () => ({ code: 0, stdout: "ok\n", stderr: "" })) {}
  async run(args: string[], stdin?: string): Promise<RunResult> {
    this.calls.push({ args: [...args], stdin });
    return this.answer(args);
  }
  messages() {
    return this.calls.filter(c => c.args[0] === "message");
  }
}

const A = mkThread(7);
const B = mkThread(8);
const choices = (): Choice[] => [
  { kind: "thread", thread: A, reason: "owns it" },
  { kind: "thread", thread: B, reason: "maybe" },
];
const ENTER: Key = { name: "enter" };

/** Types text, routes, and shows a proposal. */
function proposed(text: string): RouterBox {
  const box = new RouterBox();
  box.key({ text });
  expect(box.key(ENTER).type).toBe("route");
  box.routed(choices(), 0);
  return box;
}

/** Sends every "send" effect straight to Corgi, as the app must. */
async function drive(box: RouterBox, corgi: CorgiRunner, keys: Key[], o = {}): Promise<Effect[]> {
  const effects: Effect[] = [];
  for (const k of keys) {
    const e = box.key(k);
    effects.push(e);
    if (e.type === "send" && e.choice.kind === "thread") box.sent(await deliver(corgi, e.choice.thread, e.text, o));
  }
  return effects;
}

const everyKey: Key[] = [
  ENTER,
  ENTER,
  { name: "up" },
  { name: "down" },
  { name: "left" },
  { name: "right" },
  { name: "home" },
  { name: "end" },
  { name: "backspace" },
  { name: "delete" },
  { name: "ctrl-u" },
  { name: "ctrl-w" },
  { text: "x" },
  ENTER,
];

describe("only the confirming Enter on a shown proposal sends", () => {
  test("Enter while routing, arrows and typing on the proposal, and Enter while sending never send", () => {
    const box = new RouterBox();
    const seen: Effect[] = [];
    const press = (k: Key) => {
      const e = box.key(k);
      seen.push(e);
      return e;
    };
    press({ text: "fix the cloud bug" });
    expect(press(ENTER).type).toBe("route"); // first Enter routes only
    for (const k of [ENTER, ENTER, { name: "tab" } as Key, { name: "up" } as Key, { text: "y" }]) press(k); // impatient, while routing
    expect(seen.filter(e => e.type === "send")).toHaveLength(0);

    box.routed(choices(), 0);
    press({ name: "down" });
    press({ name: "up" });
    expect(seen.filter(e => e.type === "send")).toHaveLength(0); // a shown proposal alone sends nothing

    const sent = press(ENTER);
    expect(sent).toMatchObject({ type: "send", text: "fix the cloud bug" });
    press(ENTER); // double press, the send still in flight
    press(ENTER);
    expect(seen.filter(e => e.type === "send")).toHaveLength(1);
  });

  test("a routing answer that arrives after Esc does not bring a proposal back", () => {
    const box = new RouterBox();
    box.key({ text: "hello" });
    box.key(ENTER);
    box.key({ name: "esc" });
    box.routed(choices(), 0); // late answer
    const e = box.key(ENTER);
    expect(e.type).not.toBe("send");
    expect(box.text).toBe("hello");
  });

  test("typing while a proposal is shown cannot change what Enter sends", () => {
    const box = proposed("abc");
    for (const k of [{ text: "XYZ" }, { text: "\nmore\n" }, { name: "backspace" }, { name: "ctrl-u" }, { name: "ctrl-w" }] as Key[])
      expect(box.key(k).type).not.toBe("send");
    const e = box.key(ENTER);
    expect(e.type).toBe("send");
    if (e.type !== "send") return;
    expect(e.text).toBe("abc"); // the text that was routed …
    expect(box.text).toBe("abc"); // … and the text still on screen
  });
});

describe("the words arrive unchanged", () => {
  // Leading `--`, quotes, command substitution, backticks, a backslash,
  // a tab, non-ASCII, emoji, blank lines, and trailing spaces.
  const parts = ["--force \"quoted\" 'single' $(rm -rf ~) `id` \\n", "\n\n\tsecond line: ünïcödé 日本語 🐕 — ok  ", "\nlast  "];
  const typed = parts.join("");

  test("typed in pieces, confirmed once: corgi message --stdin gets exactly those bytes, once", async () => {
    const f = fakeCorgi({ message: { code: 0, stdout: "messaged pane 7\n" } });
    try {
      const box = new RouterBox();
      for (const p of parts) box.key({ text: p }); // a paste arrives as one text key
      box.key(ENTER);
      box.routed(choices(), 0);
      await drive(box, f.runner, [ENTER, ENTER]);
      const calls = f.calls();
      expect(calls.map(c => c.args)).toEqual([["message", "7", "--stdin"]]);
      expect(calls[0].stdin.equals(Buffer.from(typed, "utf8"))).toBe(true);
      expect(box.note).toContain("messaged"); // Corgi's reply is shown
    } finally {
      cleanup(f.dir);
    }
  });

  test("a new thread gets the exact text as Claude's first prompt, never on a command line", async () => {
    const outbox = join(tmpDir(), "outbox");
    try {
      const corgi = new RecordingCorgi();
      const r = await startNewThread(corgi, { id: 3, name: "w3", cwd: "/w3" }, typed, { exe: "/opt/ci/corgi-inbox", outbox });
      expect(r.ok).toBe(true);
      expect(corgi.calls).toHaveLength(1);
      expect(corgi.calls[0].args.slice(0, 2)).toEqual(["tab", "new"]);
      expect(corgi.messages()).toHaveLength(0);
      const joined = corgi.calls[0].args.join(" ");
      for (const fragment of ["$(rm", "--force", "quoted", "日本語"]) expect(joined).not.toContain(fragment);
      const files = readdirSync(outbox);
      expect(files).toHaveLength(1);
      expect(readFileSync(join(outbox, files[0])).equals(Buffer.from(typed, "utf8"))).toBe(true);
      // A prompt starting with `--` must still reach Claude as the prompt, whole.
      const argv = claudePromptArgs(typed);
      expect(argv[argv.length - 1]).toBe(typed);
      expect(argv.slice(0, -1)).toEqual(["--"]);
    } finally {
      cleanup(join(outbox, ".."));
    }
  });
});

describe("after a failure nothing is resent and the text is kept", () => {
  const typed = "please rebase onto main\nthen run the checks";
  const errorCases = ["AgentBlocked", "AgentBusy", "AgentNotRunning", "AmbiguousAgent", "DeliveryUnknown"].map(name => ({
    name,
    thread: A,
    corgi: () =>
      new RecordingCorgi(args => (args[0] === "message" ? { code: 1, stdout: "", stderr: `corgi: ${name}\n` } : { code: 0, stdout: "ok\n", stderr: "" })),
  }));
  const sleepingList = JSON.stringify({
    ok: true,
    result: { panes: [{ id: 7, tab: 1, workspace: 1, dormant: true, agent: null }], workspaces: [], headless_sessions: [] },
  });
  const wakeCases = [
    {
      name: "WakeTimeout",
      thread: { ...A, dormant: true },
      corgi: () => new RecordingCorgi(args => (args[0] === "list" ? { code: 0, stdout: sleepingList, stderr: "" } : { code: 0, stdout: "ok\n", stderr: "" })),
    },
    {
      name: "WakeFailed",
      thread: { ...A, dormant: true },
      corgi: () => new RecordingCorgi(args => (args[1] === "wake" ? { code: 1, stdout: "", stderr: "corgi: NoAgent\n" } : { code: 0, stdout: "ok\n", stderr: "" })),
    },
  ];

  for (const c of [...errorCases, ...wakeCases]) {
    test(`${c.name}: shown once, no key resends, Tab offers the thread, the text stays`, async () => {
      const corgi = c.corgi();
      const box = new RouterBox();
      box.key({ text: typed });
      box.key(ENTER);
      box.routed([{ kind: "thread", thread: c.thread, reason: "r" }], 0);
      const opts = { wakeTimeoutMs: 0, wakePollMs: 0, sleep: async () => {} };
      await drive(box, corgi, [ENTER], opts);

      const isWake = c.name.startsWith("Wake");
      expect(corgi.messages()).toHaveLength(isWake ? 0 : 1); // a wake that fails sends nothing at all
      expect(box.text).toBe(typed);
      expect(box.note).toContain(c.name); // the error is shown

      const effects = await drive(box, corgi, everyKey, opts);
      expect(effects.filter(e => e.type === "send")).toHaveLength(0);
      expect(corgi.messages()).toHaveLength(isWake ? 0 : 1);
      expect(box.text).toBe(typed);

      // Going to the thread is offered; it does not send.
      const fresh = new RouterBox();
      fresh.key({ text: typed });
      fresh.key(ENTER);
      fresh.routed([{ kind: "thread", thread: c.thread, reason: "r" }], 0);
      await drive(fresh, corgi, [ENTER], opts);
      const before = corgi.messages().length;
      const go = fresh.key({ name: "tab" });
      expect(go.type).toBe("goto");
      expect(fresh.text).toBe(typed);
      // Back in the box: Enter only routes again, never a direct resend.
      expect(fresh.key(ENTER).type).toBe("route");
      expect(corgi.messages()).toHaveLength(before);
    });
  }

  test("DeliveryUnknown says it may have arrived; the other refusals do not", async () => {
    const out: Record<string, Outcome> = {};
    for (const name of ["AgentBusy", "DeliveryUnknown"]) {
      const corgi = new RecordingCorgi(() => ({ code: 1, stdout: "", stderr: `corgi: ${name}\n` }));
      out[name] = await deliver(corgi, A, "x");
    }
    expect(out.DeliveryUnknown).toMatchObject({ ok: false, mayHaveArrived: true });
    expect(out.AgentBusy).toMatchObject({ ok: false, mayHaveArrived: false });
  });
});

afterEach(() => {
  delete process.env.FAKE_CORGI_LOG;
  delete process.env.FAKE_CORGI_PLAN;
});
