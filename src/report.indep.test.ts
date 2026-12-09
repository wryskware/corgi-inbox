// Independent tests of reports: a card an agent files to tell the owner
// something, which asks nothing. Expectations come from the feature's
// requirements, not from the code:
// - `whistle report TEXT|--stdin [--priority low|normal|high] [--picture PATH]…`
//   files one open card, kind `report`, the owner's turn, normal unless given,
//   the whole text kept with its line breaks, the reporter taken from the
//   environment exactly as for `whistle ask`, and prints its id. An empty text,
//   one over 4000 characters, an unknown priority, a question's flags and a
//   picture `ask` would refuse are refused in plain words, filing nothing.
//   `ask --kind report` is refused and points at `whistle report`.
// - `mine`, `show`, `show --json` and `reply` read and answer it as any card.
// - In the tab it is listed under its thread as a report, its row shows the
//   first line, the open card the whole text. With nothing typed Enter closes
//   it, sending nothing; Ctrl+D closes it at once; typed words go to the thread
//   with the card's mark and the report's first line; a digit is text.
// - Once its thread puts choices on it, it waits on an answer like a question.
// - Reports sort after the four question kinds in the kind sort, and with
//   their priority in the priority sort; the dispatcher reads one as a report.
// - A card file from before the feature still loads and is answered as before.
// The command line is driven through `runCardCommand` with a real CardStore in a
// temporary folder (and once as a real child process against the fake corgi);
// the tab through `App` (test/indep_harness.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, MAX_REPLY, type Card } from "./cards";
import type { CorgiRunner, RunResult } from "./corgi";
import { dispatchPrompt } from "./dispatch";
import { buildQueue } from "./queue";
import { Screen } from "./screen";
import type { Sort } from "./order";
import { FAKE_CORGI, cleanup, listJson, tmpDir } from "../test/helpers";
import { agentCard, t7, t8, t9 } from "../test/cards_fixture";
import { ALT_ENTER, ENTER, ESC, PRESETS, cleanAll, harness, ok, until, type Harness } from "../test/indep_harness";

const CTRL_D = "\x04";
const NOW = new Date("2026-12-09T10:00:00Z");

const made: string[] = [];
afterEach(() => {
  cleanAll();
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};
/** A small file standing in for a picture an agent saved. */
function picture(name = "frame.png") {
  const p = join(dir(), name);
  writeFileSync(p, "not really a png");
  return p;
}

/** Corgi's list for the command-line tests: pane 7 runs session s-7, pane 8 s-8, in workspace 1. */
const LIST = listJson({
  panes: [7, 8].map(p => ({ id: p, tab: p, workspace: 1, cwd: "/w/main", agent: { provider: "claude", session: `s-${p}`, name: `thread ${p}` } })),
  workspaces: [{ id: 1, name: "main", cwd: "/w/main" }],
});
const listCorgi: CorgiRunner = { run: async (): Promise<RunResult> => ({ code: 0, stdout: LIST, stderr: "" }) };

/** Runs a card command as the agent in `pane` would, with standard input when given. */
async function run(store: CardStore, name: string, argv: string[], o: { pane?: number; stdin?: string; corgi?: CorgiRunner; now?: Date } = {}) {
  let out = "",
    err = "";
  const io: CliIO = {
    env: { CORGI_PANE: String(o.pane ?? 7) },
    cwd: "/w/main",
    corgi: o.corgi ?? listCorgi,
    store,
    out: s => (out += s),
    err: s => (err += s),
    now: () => o.now ?? NOW,
    stdin: o.stdin === undefined ? undefined : async () => o.stdin!,
  };
  const code = await runCardCommand(name, argv, io);
  return { code, out, err };
}
const newStore = () => new CardStore(dir());
const filed = (s: CardStore) => [...s.open(), ...s.resolved()];

const TEXT = "Nightly render finished\n\nAll 40 frames are in.\n  - two flicker near the end";
const FIRST = "Nightly render finished";

// ---- the command line ----

describe("whistle report files a report", () => {
  test("one open card: kind report, the agent's, the owner's turn, normal, the whole text with its line breaks; prints its id", async () => {
    const store = newStore();
    const r = await run(store, "report", [TEXT]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const all = filed(store);
    expect(all).toHaveLength(1);
    const c = all[0];
    expect(r.out.trim()).toBe(c.id);
    expect(store.find(c.id)?.where).toBe("open");
    expect(c.kind).toBe("report");
    expect(c.origin).toBe("agent");
    expect(c.turn).toBe("owner");
    expect(c.priority).toBe("normal");
    expect(c.question).toBe(TEXT);
    expect(c.options).toEqual([]);
    expect(c.pick).toBeNull();
  });

  test("who reports is taken from the environment exactly as for whistle ask", async () => {
    const store = newStore();
    const rep = await run(store, "report", ["done"], { pane: 8 });
    const ask = await run(store, "ask", ["--kind", "direction", "--question", "Which one?", "--option", "A: a", "--option", "B: b", "--pick", "A", "--why", "simpler"], { pane: 8 });
    expect(rep.code).toBe(0);
    expect(ask.code).toBe(0);
    const a = store.get(ask.out.trim())!;
    const r = store.get(rep.out.trim())!;
    expect(a.from?.pane).toBe(8);
    expect(r.from).toEqual(a.from);
  });

  test("--stdin gives the text; low and high are both taken with no other flag; pictures are kept", async () => {
    const store = newStore();
    const pic = picture();
    const hi = await run(store, "report", ["--stdin", "--priority", "high", "--picture", pic], { stdin: "Training run diverged\nat step 900\n" });
    expect(hi.code).toBe(0);
    const h = store.get(hi.out.trim())!;
    expect(h.priority).toBe("high");
    expect(h.pictures).toEqual([pic]);
    // A pipe's final newline may be dropped; the line break inside must stay.
    expect(h.question.replace(/\n$/, "")).toBe("Training run diverged\nat step 900");

    const lo = await run(store, "report", ["Nothing urgent", "--priority", "low"]);
    expect(lo.code).toBe(0);
    expect(store.get(lo.out.trim())!.priority).toBe("low");
  });

  test(`a text of exactly ${MAX_REPLY} characters is taken`, async () => {
    const store = newStore();
    const r = await run(store, "report", ["x".repeat(MAX_REPLY)]);
    expect(r.code).toBe(0);
    expect(store.get(r.out.trim())!.question).toHaveLength(MAX_REPLY);
  });
});

describe("whistle report refuses, in plain words, and files nothing", () => {
  const cases: [string, () => string[], string?][] = [
    ["an empty text", () => [""]],
    ["a text of spaces and line breaks", () => ["  \n  "]],
    ["an empty standard input", () => ["--stdin"], "\n"],
    [`a text over ${MAX_REPLY} characters`, () => ["x".repeat(MAX_REPLY + 1)]],
    ["an unknown priority", () => ["done", "--priority", "urgent"]],
    ["a relative picture path", () => ["done", "--picture", "shots/frame.png"]],
    ["a picture that does not exist", () => ["done", "--picture", "/nonexistent/whistle-test/frame.png"]],
  ];
  test.each(cases)("%s", async (_n, argv, stdin) => {
    const store = newStore();
    const r = await run(store, "report", argv(), stdin === undefined ? {} : { stdin });
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err.trim().length).toBeGreaterThan(0);
    expect(filed(store)).toHaveLength(0);
  });

  test("the picture paths it refuses are those whistle ask refuses", async () => {
    const store = newStore();
    for (const p of ["shots/frame.png", "/nonexistent/whistle-test/frame.png"]) {
      const a = await run(store, "ask", ["--kind", "look", "--question", "Which?", "--option", "A: a", "--option", "B: b", "--pick", "A", "--why", "simpler", "--picture", p]);
      expect(a.code).not.toBe(0);
      expect(a.err).toContain("--picture");
    }
    expect(filed(store)).toHaveLength(0);
  });

  test.each<[string, string[]]>([
    ["--option", ["--option", "A: rerun it"]],
    ["--pick", ["--pick", "A"]],
    ["--why", ["--why", "it is cheaper"]],
    ["--blocks", ["--blocks", "the release"]],
    ["--ships-unless", ["--ships-unless"]],
  ])(
    "a question's flag %s, with a message that sends a question to whistle ask",
    async (_n, flag) => {
      const store = newStore();
      const r = await run(store, "report", ["Build 41 finished", ...flag]);
      expect(r.code).not.toBe(0);
      expect(r.out).toBe("");
      expect(r.err).toContain("whistle ask");
      expect(filed(store)).toHaveLength(0);
    },
  );
});

describe("whistle ask and reports", () => {
  test("ask --kind report is refused, points at whistle report, and files nothing", async () => {
    const store = newStore();
    const r = await run(store, "ask", ["--kind", "report", "--question", "Build 41 finished", "--option", "A: ok", "--option", "B: no", "--pick", "A", "--why", "w"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toContain("whistle report");
    expect(filed(store)).toHaveLength(0);
  });

  test("the four question kinds are still filed", async () => {
    const store = newStore();
    const opts = ["--option", "A: one way", "--option", "B: another", "--pick", "A", "--why", "simpler"];
    for (const kind of ["approval", "chore", "direction", "look"] as const) {
      const r = await run(store, "ask", ["--kind", kind, "--question", `A ${kind} question?`, ...(kind === "chore" ? [] : opts)]);
      expect(r.code).toBe(0);
      expect(store.get(r.out.trim())?.kind).toBe(kind);
    }
    expect(store.open()).toHaveLength(4);
  });
});

describe("reading a report back", () => {
  test("mine lists it with its kind and first line; show gives the whole text; --json its kind; its thread can reply", async () => {
    const store = newStore();
    const id = (await run(store, "report", [TEXT])).out.trim();

    const mine = await run(store, "mine", []);
    expect(mine.code).toBe(0);
    const line = mine.out.split("\n").find(l => l.includes(id));
    expect(line).toBeDefined();
    expect(line).toContain("report");
    expect(line).toContain(FIRST);
    expect(mine.out).not.toContain("two flicker near the end");

    const shown = await run(store, "show", [id]);
    expect(shown.code).toBe(0);
    for (const part of [FIRST, "All 40 frames are in.", "two flicker near the end"]) expect(shown.out).toContain(part);

    const json = JSON.parse((await run(store, "show", [id, "--json"])).out);
    expect(json.card).toMatchObject({ id, kind: "report" });

    const r = await run(store, "reply", [id, "Also the audio track is done."]);
    expect(r.code).toBe(0);
    expect(store.get(id)!.messages.map(m => [m.from, m.text])).toEqual([["agent", "Also the audio track is done."]]);
  });

  test("the real command reads the text from standard input and files the report", async () => {
    const state = dir();
    const fake = dir();
    const plan = join(fake, "plan.json");
    writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: LIST, stderr: "" } }));
    const p = Bun.spawn([resolve(import.meta.dir, "..", "whistle"), "report", "--stdin", "--priority", "high"], {
      cwd: state,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: fake,
        XDG_STATE_HOME: join(fake, "xdg-state"),
        XDG_CONFIG_HOME: join(fake, "xdg-config"),
        WHISTLE_STATE: state,
        WHISTLE_CORGI_BIN: FAKE_CORGI,
        FAKE_CORGI_PLAN: plan,
        FAKE_CORGI_LOG: join(fake, "log.jsonl"),
        CORGI_PANE: "7",
      },
      stdin: new TextEncoder().encode("Deploy failed\nthe migration timed out\n"),
      stdout: "pipe",
      stderr: "pipe",
    });
    const killer = setTimeout(() => p.kill(), 15_000);
    try {
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      const id = stdout.trim();
      expect(readdirSync(join(state, "open"))).toEqual([`${id}.json`]);
      const c = JSON.parse(readFileSync(join(state, "open", `${id}.json`), "utf8")) as Card;
      expect(c).toMatchObject({ kind: "report", priority: "high", turn: "owner" });
      expect(c.question.replace(/\n$/, "")).toBe("Deploy failed\nthe migration timed out");
      expect(c.from?.pane).toBe(7);
    } finally {
      clearTimeout(killer);
    }
  });
});

// ---- the tab ----

/** Files a report from pane 7 into the tab's store through the command, as the thread would. */
async function report(h: Harness, argv: string[] = [TEXT]) {
  const r = await run(h.store, "report", argv, { corgi: h.corgi, now: new Date() });
  expect(r.code).toBe(0);
  return h.store.get(r.out.trim())!;
}
async function openIt(h: Harness, id: string) {
  if (h.openId() !== id) {
    h.app.screen.openCard(id);
    h.app.draw();
  }
  expect(h.openId()).toBe(id);
}
const firstLine = (s: string | undefined) => (s ?? "").split("\n")[0];

describe("a report in the tab", () => {
  test("it is listed under its thread as a report, counted as open; the row shows its first line, the open card all of it", async () => {
    const h = harness({ columns: 200 });
    const q = h.file(7, { question: "Which bridge colour suits the dusk?" });
    const c = await report(h);
    await h.ready();
    expect(h.app.view().counts.open).toBe(2);
    expect(h.sink.text()).toContain("2 open");

    if (h.openId()) await h.keys(ESC);
    expect(h.openId()).toBeNull();
    const row = h.sink.row(FIRST);
    expect(row).toBeGreaterThanOrEqual(0);
    expect(h.sink.lines[row]).toMatch(/\breport\b/);
    expect(h.sink.text()).not.toContain("All 40 frames are in.");
    const group = h.sink.row("Lake drawdown");
    expect(group).toBeGreaterThanOrEqual(0);
    expect(group).toBeLessThan(row);
    expect(h.sink.row(q.question)).toBeGreaterThan(group);

    await openIt(h, c.id);
    const shown = h.sink.text();
    for (const part of [FIRST, "All 40 frames are in.", "two flicker near the end"]) expect(shown).toContain(part);
  });

  test("Enter with nothing typed closes it: nothing is sent, it is no longer open, it is kept among the resolved", async () => {
    const h = harness();
    const c = await report(h);
    await h.ready();
    await openIt(h, c.id);
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(0);
    expect(h.store.open().map(x => x.id)).not.toContain(c.id);
    expect(h.store.resolved().map(x => x.id)).toContain(c.id);
    expect(h.openId()).not.toBe(c.id);
  });

  test("Ctrl+D closes it at once, open or selected in the list, sending nothing", async () => {
    const h = harness();
    const a = await report(h, ["First report"]);
    const b = await report(h, ["Second report"]);
    await h.ready();
    await openIt(h, a.id);
    await h.keys(CTRL_D);
    expect(h.store.resolved().map(x => x.id)).toContain(a.id);
    expect(h.store.open().map(x => x.id)).not.toContain(a.id);

    if (h.openId()) await h.keys(ESC);
    h.app.screen.select(`card:${b.id}`);
    h.app.draw();
    expect(h.app.view().selected).toBe(`card:${b.id}`);
    await h.keys(CTRL_D);
    expect(h.store.resolved().map(x => x.id)).toContain(b.id);
    expect(h.store.open()).toHaveLength(0);
    expect(h.corgi.messages()).toHaveLength(0);
  });

  test("typed words and Enter go to the thread with the card's mark, the report's first line and the words, and resolve it", async () => {
    const h = harness();
    const c = await report(h);
    await h.ready();
    await openIt(h, c.id);
    await h.keys("thanks, rerender the last two");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    const head = firstLine(m.stdin);
    expect(head).toContain(`[whistle card ${c.id}]`);
    expect(head).toContain(FIRST);
    expect(head).toContain("thanks, rerender the last two");
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await until("the report to resolve", () => h.where(c.id) === "resolved");
    expect(h.store.find(c.id)!.card.messages.filter(x => x.from === "owner").map(x => x.text)).toEqual(["thanks, rerender the last two"]);
  });

  test("Alt+Enter sends the words, asks for a reply on the card, and keeps the card open", async () => {
    const h = harness();
    const c = await report(h);
    await h.ready();
    await openIt(h, c.id);
    await h.keys("which two?");
    await h.keys(ALT_ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0].stdin ?? "";
    expect(firstLine(m)).toContain(`[whistle card ${c.id}]`);
    expect(m).toContain("which two?");
    expect(m).toContain(`whistle reply ${c.id}`);
    expect(m).not.toMatch(/no reply needed/i);
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await until("the words to reach the thread", () => h.store.find(c.id)!.card.messages.some(x => x.from === "owner" && x.reached === true));
    expect(h.where(c.id)).toBe("open");
  });

  test("a digit typed on a report is text, not a pick", async () => {
    const h = harness();
    const c = await report(h);
    await h.ready();
    await openIt(h, c.id);
    await h.keys("2");
    expect(h.corgi.messages()).toHaveLength(0);
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await until("the report to resolve", () => h.where(c.id) === "resolved");
    expect(h.store.find(c.id)!.card.messages.filter(x => x.from === "owner").map(x => x.text)).toEqual(["2"]);
  });

  test("a picture filed with a report is shown on the card as a question's is", async () => {
    const h = harness({ columns: 320 });
    const pic = picture("progress.png");
    const q = h.file(7, { question: "Which frame is sharper?", pictures: [pic] });
    const c = await report(h, ["Halfway through the renders", "--picture", pic]);
    await h.ready();
    const pictureRow = async (id: string) => {
      await openIt(h, id);
      h.app.draw();
      const r = h.sink.row(pic);
      expect(r).toBeGreaterThanOrEqual(0);
      return h.sink.lines[r].replace(/\s+/g, " ").trim();
    };
    const onQuestion = await pictureRow(q.id);
    await h.keys(ESC);
    const onReport = await pictureRow(c.id);
    expect(onReport).toBe(onQuestion);
  });
});

describe("a report its thread puts choices on", () => {
  test("waits on an answer like a question: Ctrl+D refuses, Enter on an empty input keeps it, a digit picks", async () => {
    const h = harness();
    const c = await report(h);
    const r = await run(h.store, "reply", [c.id, "Which take should I keep?", "--option", "A: the first take", "--option", "B: the second take", "--pick", "B", "--why", "less flicker"], {
      corgi: h.corgi,
      now: new Date(),
    });
    expect(r.code).toBe(0);
    await h.ready();
    await openIt(h, c.id);

    await h.keys(CTRL_D);
    expect(h.where(c.id)).toBe("open");
    await h.keys(ENTER);
    expect(h.where(c.id)).toBe("open");
    expect(h.openId()).toBe(c.id);
    expect(h.corgi.messages()).toHaveLength(0);

    await h.keys("1");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const head = firstLine(h.corgi.messages()[0].stdin);
    expect(head).toContain(`[whistle card ${c.id}]`);
    expect(head).toMatch(/\bA\b/);
    expect(head).not.toMatch(/\bB\b/);
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await until("the card to resolve", () => h.where(c.id) === "resolved");
  });
});

// ---- order and the dispatcher ----

function order(cards: Card[], sort: Sort): string[] {
  const s = new Screen();
  const q = buildQueue({ cards, threads: [t7, t8, t9], known: true, since: new Map(), summary: () => null, view: s.view, sort, kept: s.keptTopics(), open: s.folds });
  return q.entries.flatMap(e => (e.t === "card" ? [e.card.id] : []));
}
const rep = (over: Partial<Card> = {}) => agentCard(t7, { kind: "report", question: "Build 41 finished", options: [], pick: null, ...over });

describe("order", () => {
  test("the kind sort puts a report after the four question kinds, even a high and older one", () => {
    const r = rep({ priority: "high" }); // created first: the oldest
    const look = agentCard(t7, { kind: "look" });
    const direction = agentCard(t8, { kind: "direction" });
    const chore = agentCard(t9, { kind: "chore", options: [], pick: null });
    const approval = agentCard(t7, { kind: "approval" });
    const got = order([r, look, direction, chore, approval], "kind");
    expect(got).toEqual([approval.id, chore.id, direction.id, look.id, r.id]);
  });

  test("the priority sort ranks a high report with the high cards, above normal ones, and a low one below them", () => {
    const normalApproval = agentCard(t7, { kind: "approval", priority: "normal" });
    const normalLook = agentCard(t8, { kind: "look" });
    const highLook = agentCard(t9, { kind: "look", priority: "high", blocks: "the release" });
    const lowReport = rep({ priority: "low" });
    const highReport = rep({ priority: "high" }); // the youngest
    const got = order([normalApproval, normalLook, highLook, lowReport, highReport], "priority");
    const at = (c: Card) => got.indexOf(c.id);
    expect(got).toHaveLength(5);
    for (const normal of [normalApproval, normalLook]) {
      expect(at(highReport)).toBeLessThan(at(normal));
      expect(at(highLook)).toBeLessThan(at(normal));
      expect(at(lowReport)).toBeGreaterThan(at(normal));
    }
  });
});

describe("the dispatcher", () => {
  test("an open report is described to it as a report, a question as not one", () => {
    const r = rep({ question: "Nightly render finished\nAll 40 frames are in." });
    const q = agentCard(t8, { question: "Keep the old bridge or build a new one?" });
    const prompt = dispatchPrompt(null, "anything new?", { threads: [t7, t8], summaries: new Map(), workspaces: [], presets: PRESETS, open: [r, q], resolved: [] }, NOW.getTime()).prompt;
    const lineOf = (needle: string) => {
      const l = prompt.split("\n").find(x => /^C\d+: /.test(x) && x.includes(needle));
      expect(l).toBeDefined();
      return l!;
    };
    expect(lineOf("Nightly render finished")).toMatch(/report/i);
    expect(lineOf("Keep the old bridge")).not.toMatch(/report/i);
  });
});

// ---- older cards ----

describe("a card file written before reports", () => {
  test("a question with options still loads; Enter on nothing keeps it; a digit and Enter answer it as before", async () => {
    const h = harness();
    const id = "k7old2q9";
    const old = {
      id,
      created: new Date(Date.now() - 600_000).toISOString(),
      origin: "agent",
      party: "thread",
      from: h.asker(7),
      kind: "direction",
      priority: "normal",
      priority_by: "agent",
      question: "Keep the old bridge or build a new one?",
      options: [
        { label: "A", line: "keep it" },
        { label: "B", line: "build a new one" },
      ],
      pick: { label: "B", why: "cheaper over ten years" },
      blocks: "",
      pictures: [],
      ships_unless: false,
      messages: [],
      turn: "owner",
    };
    mkdirSync(join(h.state, "open"), { recursive: true });
    writeFileSync(join(h.state, "open", `${id}.json`), JSON.stringify(old, null, 2));
    await h.ready();
    await openIt(h, id);

    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(0);
    expect(h.where(id)).toBe("open");

    await h.keys("2");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const head = firstLine(h.corgi.messages()[0].stdin);
    expect([`B`, `B: build a new one`].map(a => `[whistle card ${id}] Answer to your question "${old.question}": ${a}`)).toContain(head);
    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await until("the card to resolve", () => h.where(id) === "resolved");
  });
});
