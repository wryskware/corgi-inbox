// Mechanism tests for reports: a card that tells the owner something and asks nothing.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CorgiRunner, RunResult } from "./corgi";
import { cleanup, listJson, thread, tmpDir } from "../test/helpers";
import { agentCard, t7, t8, t9 } from "../test/cards_fixture";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, awaitsAnswer, cardMessage, closable, headline, normalize, seenCloses, threadFor, type Card } from "./cards";
import { dispatchPrompt } from "./dispatch";
import { groups } from "./order";
import { BUILTIN } from "./presets";
import { buildQueue } from "./queue";
import { Screen, type Effect, type World } from "./screen";
import type { Key } from "./tui/input";
import type { Thread } from "./threads";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});

const LIST = listJson({
  panes: [7].map(p => ({ id: p, tab: p, workspace: 1, cwd: "/w", agent: { provider: "claude", session: `s-${p}`, name: `thread ${p}` } })),
  workspaces: [{ id: 1, name: "main", cwd: "/w" }],
});
const corgi: CorgiRunner = { run: async (): Promise<RunResult> => ({ code: 0, stdout: LIST, stderr: "" }) };

function setup() {
  const d = tmpDir();
  made.push(d);
  const store = new CardStore(d);
  const run = async (cmd: string, argv: string[], stdin?: string) => {
    let out = "",
      err = "";
    const io: CliIO = { env: { CORGI_PANE: "7" }, cwd: "/w", corgi, store, out: s => (out += s), err: s => (err += s), stdin: stdin === undefined ? undefined : async () => stdin };
    const code = await runCardCommand(cmd, argv, io);
    return { code, out, err };
  };
  return { d, store, run };
}

const report = (over: Partial<Card> = {}) =>
  agentCard(t7, { kind: "report", question: "Build 41 finished\n\nAll green; renders attached.", options: [], pick: null, ...over });

describe("whistle report", () => {
  test("files a report: the whole text kept as the question, kind report, normal by default, the owner's turn", async () => {
    const { store, run } = setup();
    const r = await run("report", ["Build 41 finished\nAll green."]);
    expect(r.code).toBe(0);
    const c = store.get(r.out.trim())!;
    expect(c).toMatchObject({ kind: "report", question: "Build 41 finished\nAll green.", priority: "normal", turn: "owner", options: [], pick: null, blocks: "" });
    expect(c.from?.pane).toBe(7);
  });

  test("the text comes on standard input; high needs no --blocks; pictures must exist", async () => {
    const { d, store, run } = setup();
    const pic = join(d, "shot.png");
    writeFileSync(pic, "x");
    const r = await run("report", ["--stdin", "--priority", "high", "--picture", pic], "Training run diverged at step 900\n");
    expect(r.code).toBe(0);
    expect(store.get(r.out.trim())).toMatchObject({ priority: "high", pictures: [pic], question: "Training run diverged at step 900" });
    expect((await run("report", ["x", "--picture", join(d, "nope.png")])).code).toBe(2);
    expect((await run("report", ["x", "--priority", "urgent"])).code).toBe(2);
  });

  test("an empty or over-long report is refused, and nothing is filed", async () => {
    const { store, run } = setup();
    expect((await run("report", ["   "])).err).toContain("empty");
    expect((await run("report", ["x".repeat(4001)])).err).toContain("over 4000");
    expect(store.open()).toHaveLength(0);
  });

  test("a question's flags are refused in plain words, and ask --kind report points at whistle report", async () => {
    const { store, run } = setup();
    for (const flags of [["--option", "A: a"], ["--pick", "A"], ["--why", "w"], ["--blocks", "b"], ["--ships-unless"]]) {
      const r = await run("report", ["done", ...flags]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("a report carries no");
      expect(r.err).toContain("whistle ask");
    }
    const a = await run("ask", ["--kind", "report", "--question", "done?"]);
    expect(a.code).toBe(2);
    expect(a.err).toContain("whistle report");
    expect(store.open()).toHaveLength(0);
  });

  test("--help explains it; show and mine read it as a report", async () => {
    const { run } = setup();
    const help = await run("report", ["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("whistle report");
    const id = (await run("report", ["Build 41 finished\nAll green."])).out.trim();
    const shown = (await run("show", [id])).out;
    expect(shown).toContain("normal · report");
    expect(shown).toContain("report: Build 41 finished\n  All green.");
    const mine = (await run("mine", [])).out;
    expect(mine).toContain("report");
    expect(mine).toContain("Build 41 finished");
    expect(mine).not.toContain("All green.");
    // A reply works on it as on any card.
    expect((await run("reply", [id, "and the docs too"])).out).toBe(`${id} turn: owner\n`);
  });
});

describe("the rules", () => {
  test("a report awaits no answer until its thread puts choices on it, and again not once one reached it", () => {
    const r = report();
    expect(awaitsAnswer(r)).toBe(false);
    expect(closable(r, true)).toBe(true);
    expect(seenCloses(r)).toBe(true);
    const asked = report({ messages: [{ at: "2026-12-08T10:00:00Z", from: "agent", text: "which?", options: [{ label: "A", line: "a" }], pick: { label: "A", why: "w" } }] });
    expect(awaitsAnswer(asked)).toBe(true);
    expect(closable(asked, true)).toBe(false);
    expect(seenCloses(asked)).toBe(false);
    const answered = report({ messages: [...asked.messages, { at: "2026-12-08T10:01:00Z", from: "owner", text: "A", reached: true }] });
    expect(awaitsAnswer(answered)).toBe(false);
  });

  test("the headline is a report's first line; a question is its own", () => {
    expect(headline(report({ question: "\n  Done.  \nmore" }))).toBe("Done.");
    expect(headline(agentCard(t7, { question: "Which?\nsky" }))).toBe("Which?\nsky");
  });

  test("the first message on a report names it by its first line", () => {
    const m = cardMessage(report({ id: "r1" }), "thanks", { wantsReply: false });
    expect(m.split("\n")[0]).toBe('[whistle card r1] On your report "Build 41 finished": thanks');
  });

  test("a stored report loads; the kind sort puts reports after the questions, before the owner's cards", () => {
    expect(normalize({ ...report(), id: "x" })?.kind).toBe("report");
    const r = report();
    const look = agentCard(t7, { kind: "look" });
    const own = agentCard(t7, { kind: null });
    expect(groups([own, r, look], "kind")[0].cards.map(c => c.id)).toEqual([look.id, r.id, own.id]);
  });

  test("the dispatcher reads it as a report, not a question", () => {
    const r = report();
    const ctx = {
      threads: [thread({ key: "pane:7", pane: 7, session: t7.session, title: "Lake" })],
      summaries: new Map(),
      workspaces: [],
      presets: BUILTIN,
      open: [r],
      resolved: [],
    };
    const listed = dispatchPrompt(null, "ok", ctx).prompt;
    expect(listed).toContain('"report":"Build 41 finished All green; renders attached."');
    expect(listed).not.toContain('"question":"Build 41');
    expect(listed).not.toContain('"answer"');
    expect(dispatchPrompt(r, "ok", ctx).prompt).toContain("kind: report");
  });
});

function world(cards: Card[], threads: Thread[] = [t7, t8, t9], s: Screen): World {
  return {
    queue: buildQueue({
      cards,
      threads,
      known: true,
      since: new Map(),
      summary: () => null,
      view: s.view,
      sort: s.sort,
      kept: s.keptTopics(),
      open: s.folds,
    }),
    card: id => cards.find(c => c.id === id) ?? null,
    threadOf: c => threadFor(c, threads),
    known: true,
    threads,
    looking: () => false,
    presets: BUILTIN,
  };
}
const press = (s: Screen, w: World, ...keys: (Key | string)[]): Effect[] => keys.flatMap(k => s.key(typeof k === "string" ? { text: k } : k, w));
const K = (name: any): Key => ({ name });

describe("in the tab", () => {
  test("Enter on an empty input closes a report, sending nothing; Alt+Enter does not", () => {
    const r = report();
    const s = new Screen();
    s.openCard(r.id);
    expect(press(s, world([r], undefined, s), K("alt-enter"))).toEqual([]);
    expect(press(s, world([r], undefined, s), K("enter"))).toEqual([{ type: "close", id: r.id }]);
  });

  test("a digit is typed, and words go to the thread as on any card", () => {
    const r = report();
    const s = new Screen();
    s.openCard(r.id);
    const fx = press(s, world([r], undefined, s), "2", " ", "ok", K("enter"));
    expect(fx).toEqual([{ type: "send", id: r.id, words: "2 ok", wantsReply: false, resolve: true }]);
  });

  test("a report its thread put choices on is a question again: Enter on an empty input sends nothing", () => {
    const r = report({ messages: [{ at: "2026-12-08T10:00:00Z", from: "agent", text: "which?", options: [{ label: "A", line: "a" }], pick: { label: "A", why: "w" } }] });
    const s = new Screen();
    s.openCard(r.id);
    expect(press(s, world([r], undefined, s), K("enter"))).toEqual([]);
  });
});
