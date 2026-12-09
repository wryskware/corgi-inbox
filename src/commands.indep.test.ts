// Independent tests of the tab's local `/` commands (README "Commands", docs/reference.md
// "Commands in the tab"). Expectations come from those documents and the brief, not from the code:
// commands run only from the bottom line with no card open; in a card slash text is the answer,
// sent as typed; `//text` asks the dispatcher about `/text`; an unknown command keeps the input,
// shows an error and starts nothing. `/new` matches the longest whole preset name ignoring case,
// keeps the words verbatim, takes its workspace from the filter, then the focused thread, then the
// tab's own pane, and starts nothing before a second Enter. `/seen` closes open reports (no
// choices) in the view and nothing else; `/reopen` undoes the last close only, and leaves a card
// alone that something else closed again since. `/filter` and `/sort` refuse what they cannot
// match. `/model` changes the next dispatcher call only and refuses non-Claude ids. `/presets`
// never overwrites, runs `$VISUAL` before `$EDITOR`, hands the terminal over and reloads; a bad
// file shows its reason. `/restart` restores the terminal, execs the same program and arguments
// and hands the drafts to the next start through a single-use 0600 file.
//
// The tab is the real `App` (test/indep_harness.ts) with a recording Corgi and model; `exec` is
// injected. One test runs the real program in a pseudo-terminal to check a real restart.
// Every environment variable a test sets is put back after it.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { CardStore, type NewCard } from "./cards";
import { BUILTIN, defaultPreset, type PresetFile } from "./presets";
import { CARD, THREAD } from "./screen";
import { cleanAll, DOWN, ENTER, ESC, harness, paste, PRESETS, TAB, until, type Harness, type LiveThread } from "../test/indep_harness";
import { cleanup, FAKE_CORGI, listJson, tmpDir } from "../test/helpers";

const CTRL_D = "\x04",
  CTRL_R = "\x12";
const REPORT = { kind: "report" as const, options: [], pick: null };

const saved: [string, string | undefined][] = [];
function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    saved.push([k, process.env[k]]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
const dirs: string[] = [];
function scratch() {
  const d = tmpDir();
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (saved.length) {
    const [k, v] = saved.pop()!;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  while (dirs.length) cleanup(dirs.pop()!);
  cleanAll();
});

/** The tab's own pane (1) is in "second"; thread 7 in "main", thread 8 in "second". */
const THREADS: LiveThread[] = [
  { pane: 7, title: "Lake drawdown", workspace: 1 },
  { pane: 8, title: "Weekly check-in", workspace: 2 },
  { pane: 1, title: "Whistle tab", workspace: 2 },
];

const input = (h: Harness) => h.app.screen.bottom.text;
/** The tab with nothing selected and no card open: keys go to the bottom line. */
async function atBottom(h: Harness) {
  await h.ready();
  await h.keys(ESC);
  h.app.screen.select(null);
  h.app.draw();
}
function nothingStarted(h: Harness) {
  expect(h.corgi.writes()).toHaveLength(0);
  expect(h.modelCalls).toHaveLength(0);
  expect(h.outboxFiles()).toHaveLength(0);
}
/** A dispatcher question from the bottom line; the model call it starts. */
async function ask(h: Harness, words: string) {
  h.app.screen.bottom.clear();
  await h.keys(ESC);
  h.app.screen.select(null);
  const before = h.modelCalls.length;
  await h.keys(words + ENTER);
  await until("a dispatcher call", () => h.modelCalls.length === before + 1);
  return h.modelCalls[before].req;
}

describe("where commands run", () => {
  test("in a card, slash text is the answer: no menu, sent to the thread as typed, never run", async () => {
    const h = harness();
    const report = h.file(7, REPORT);
    await atBottom(h);
    await h.keys("@Weekly" + ENTER); // a card to thread 8
    expect(h.app.screen.openKey).not.toBeNull();
    h.corgi.hold = false;
    await h.keys("/");
    expect(h.sink.text()).not.toContain("[PRESET]"); // the menu row for /new
    await h.keys("seen  now" + ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    const sent = h.corgi.messages()[0];
    expect(sent.args).toContain("8");
    // Messages to a thread carry the card's header; the words inside are exactly as typed.
    expect(sent.stdin).toContain("/seen  now");
    // Had /seen run, the open report would have closed.
    expect(h.where(report.id)).toBe("open");
    expect(h.modelCalls).toHaveLength(0);
  });

  test("on the bottom line, //text asks the dispatcher about the literal /text", async () => {
    const h = harness();
    await atBottom(h);
    await h.keys("//");
    expect(h.sink.text()).not.toContain("[PRESET]");
    await h.keys("compact now" + ENTER);
    await until("a dispatcher call", () => h.modelCalls.length === 1);
    expect(h.store.open().map(c => c.question)).toEqual(["/compact now"]);
    expect(h.modelCalls[0].req.prompt).toContain("/compact now");
    expect(h.modelCalls[0].req.prompt).not.toContain("//compact");
    expect(h.corgi.messages()).toHaveLength(0);
  });

  test("an unknown command keeps the input, shows an error, files no card and starts nothing", async () => {
    const h = harness();
    const r = h.file(7, REPORT);
    await atBottom(h);
    await h.keys("/frobnicate the parser" + ENTER);
    expect(h.sink.text()).toMatch(/unknown/i);
    expect(input(h)).toBe("/frobnicate the parser");
    expect(h.store.open().map(c => c.id)).toEqual([r.id]);
    nothingStarted(h);
  });
});

describe("the command menu", () => {
  test("/ lists commands by prefix; ↓ and Tab complete the highlighted one; Esc hides the menu and keeps the text", async () => {
    const h = harness();
    await atBottom(h);
    await h.keys("/s");
    const shown = h.sink.text();
    expect(shown).toContain("/seen");
    expect(shown).toContain("/sort");
    expect(shown).not.toContain("/reopen");
    expect(shown).not.toContain("/new");
    await h.keys(TAB);
    const first = input(h).trim();
    h.app.screen.bottom.clear();
    await h.keys("/s");
    await h.keys(DOWN);
    await h.keys(TAB);
    const second = input(h).trim();
    expect([first, second].sort()).toEqual(["/seen", "/sort"]);
    h.app.screen.bottom.clear();
    await h.keys("/s");
    await h.keys(ESC);
    expect(h.sink.text()).not.toContain("/sort");
    expect(input(h)).toBe("/s");
  });

  test("Enter on a partial name runs the highlighted command, not just the first match", async () => {
    // "/s" matches /seen and /sort. Whatever their order, Enter and ↓ Enter run different ones.
    const run = async (keys: string) => {
      const h = harness();
      const a = h.file(7, REPORT);
      await atBottom(h);
      const sort = h.app.screen.sort;
      await h.keys("/s");
      await h.keys(keys);
      return { seen: h.where(a.id) === "resolved", sorted: h.app.screen.sort !== sort, h };
    };
    const plain = await run(ENTER);
    const down = await run(DOWN + ENTER);
    expect([plain.seen, plain.sorted]).not.toEqual([down.seen, down.sorted]);
    for (const r of [plain, down]) {
      expect(r.seen !== r.sorted).toBe(true); // exactly one command ran
      expect(input(r.h)).toBe("");
      nothingStarted(r.h);
    }
  });

  test("Tab completes arguments: /new presets, /filter names, /sort keys, /model names", async () => {
    const h = harness();
    await atBottom(h);
    for (const [typed, done] of [
      ["/new gam", "/new Gamma max"],
      ["/filter wee", "/filter Weekly check-in"],
      ["/sort a", "/sort age"],
      ["/model hai", "/model haiku"],
    ]) {
      h.app.screen.bottom.clear();
      await h.keys(typed);
      await h.keys(TAB);
      expect(input(h).trimEnd()).toBe(done);
    }
    nothingStarted(h);
  });
});

describe("/new", () => {
  /** "Beta" comes first, so a first-match search picks it over "Beta high". */
  const NESTED: PresetFile = {
    ...PRESETS,
    presets: [
      { name: "Beta", agent: "claude", model: "model-beta-plain", effort: "low" },
      { name: "Beta high", agent: "claude", model: "model-beta-high", effort: "high" },
      ...PRESETS.presets.filter(p => p.name !== "Beta high"),
    ],
  };

  /** Proposes, checks nothing started, takes the proposal: what was launched, and where. */
  async function proposeAndStart(h: Harness, keys: string) {
    await h.keys(keys + ENTER);
    expect(h.store.open()).toHaveLength(1); // the proposal's card
    nothingStarted(h);
    await h.keys(ENTER);
    await until("the launch", () => h.outboxFiles().length === 1 && h.corgi.writes().length === 1);
    const launch = JSON.parse(readFileSync(h.outboxFiles()[0], "utf8"));
    const tab = h.corgi.writes()[0].args;
    expect(tab.slice(0, 2)).toEqual(["tab", "new"]);
    return { launch, workspace: tab[tab.indexOf("--workspace") + 1], cwd: tab[tab.indexOf("--cwd") + 1] };
  }

  for (const [what, keys, model, prompt] of [
    ["the longest whole preset name wins, ignoring case", "/new bEtA HIGH fix it", "model-beta-high", "fix it"],
    ["a shorter whole name still matches", "/new beta fix it", "model-beta-plain", "fix it"],
    ["a word that only starts like a preset is words, on the default preset", "/new Betaly fix it", "model-alpha", "Betaly fix it"],
    ["no preset: the default, with spaces, newlines and leading dashes kept", "/new " + paste("  -- keep\n  this  "), "model-alpha", "  -- keep\n  this  "],
  ] as const) {
    test(what + "; nothing starts before the second Enter", async () => {
      const h = harness({ threads: THREADS });
      h.app.presets = NESTED;
      await atBottom(h);
      const { launch } = await proposeAndStart(h, keys);
      expect(launch.prompt).toBe(prompt);
      expect(launch.args).toContain(model);
      expect(h.modelCalls).toHaveLength(0);
    });
  }

  test("the workspace is the tab's own pane's when nothing else says", async () => {
    const h = harness({ threads: THREADS });
    await atBottom(h);
    const r = await proposeAndStart(h, "/new tidy the notes");
    expect([r.workspace, r.cwd]).toEqual(["2", "/w/second"]);
  });
  test("the focused thread's workspace comes before the tab's own pane", async () => {
    const h = harness({ threads: THREADS });
    await h.ready();
    h.app.screen.select(THREAD + "pane:7");
    h.app.draw();
    const r = await proposeAndStart(h, "/new tidy the notes");
    expect([r.workspace, r.cwd]).toEqual(["1", "/w/main"]);
  });
  test("the workspace filter comes before the focused thread", async () => {
    const h = harness({ threads: THREADS });
    await h.ready();
    h.app.screen.select(THREAD + "pane:8");
    await h.keys("/filter main" + ENTER);
    const r = await proposeAndStart(h, "/new tidy the notes");
    expect([r.workspace, r.cwd]).toEqual(["1", "/w/main"]);
  });
});

describe("/seen and /reopen", () => {
  test("/seen closes open reports in the view, leaves questions and other threads' cards, sends nothing, says how many", async () => {
    const h = harness();
    const a = h.file(7, REPORT),
      b = h.file(7, REPORT),
      question = h.file(7),
      elsewhere = h.file(8, REPORT);
    await atBottom(h);
    await h.keys("/filter Lake drawdown" + ENTER);
    await h.keys("/seen" + ENTER);
    expect([a, b, question, elsewhere].map(c => h.where(c.id))).toEqual(["resolved", "resolved", "open", "open"]);
    expect(h.sink.text()).toMatch(/\b2 reports?\b/);
    expect(h.corgi.writes()).toHaveLength(0);
    expect(h.modelCalls).toHaveLength(0);
  });

  test("/reopen undoes only the last close: a single Ctrl+D after a /seen batch", async () => {
    const h = harness();
    const a = h.file(7, REPORT),
      b = h.file(8, REPORT),
      gone = h.file(9); // a question from a thread that is gone: /seen leaves it, Ctrl+D closes it
    await atBottom(h);
    await h.keys("/seen" + ENTER);
    expect([a, b, gone].map(c => h.where(c.id))).toEqual(["resolved", "resolved", "open"]);
    h.app.screen.select(CARD + gone.id);
    await h.keys(CTRL_D);
    expect(h.where(gone.id)).toBe("resolved");
    await h.keys(ESC);
    h.app.screen.select(null);
    await h.keys("/reopen" + ENTER);
    expect([a, b, gone].map(c => h.where(c.id))).toEqual(["resolved", "resolved", "open"]);
    expect(h.corgi.writes()).toHaveLength(0);
  });

  test("/reopen brings back the whole /seen batch, except a card closed again by something else since", async () => {
    const h = harness();
    const a = h.file(7, REPORT),
      b = h.file(8, REPORT);
    await atBottom(h);
    await h.keys("/seen" + ENTER);
    // Another tab reopens b and closes it again, a minute later.
    expect(h.store.reopen(b.id).ok).toBe(true);
    expect(h.store.resolve(b.id, new Date(Date.now() + 60_000)).ok).toBe(true);
    const closedAgain = h.store.find(b.id)!.card.resolved_at;
    await h.keys("/reopen" + ENTER);
    expect(h.where(a.id)).toBe("open");
    expect(h.where(b.id)).toBe("resolved");
    expect(h.store.find(b.id)!.card.resolved_at).toBe(closedAgain);
    expect(h.corgi.writes()).toHaveLength(0);
  });

  test("/reopen with nothing to undo leaves a note and changes nothing", async () => {
    const h = harness();
    const a = h.file(7, REPORT);
    await atBottom(h);
    await h.keys("/reopen" + ENTER);
    expect(h.sink.text()).toMatch(/nothing/i);
    expect(h.where(a.id)).toBe("open");
    nothingStarted(h);
  });
});

describe("/filter and /sort", () => {
  test("/filter takes a thread title with spaces or a workspace name; unknown or ambiguous names are errors; off shows all", async () => {
    const h = harness({
      threads: [
        { pane: 7, title: "Lake drawdown", workspace: 1 },
        { pane: 8, title: "Weekly check-in", workspace: 2 },
        { pane: 10, title: "Twin", workspace: 1 },
        { pane: 11, title: "Twin", workspace: 1 },
      ],
    });
    const seven = h.file(7),
      eight = h.file(8);
    await atBottom(h);
    const shows = () => [seven, eight].map(c => h.sink.text().includes(c.question));
    expect(shows()).toEqual([true, true]);
    await h.keys("/filter weekly CHECK-in" + ENTER);
    expect(shows()).toEqual([false, true]);
    const view = h.app.screen.view;
    for (const bad of ["/filter Nope", "/filter Twin"]) {
      h.app.screen.bottom.clear();
      await h.keys(bad + ENTER);
      expect(h.app.screen.view).toEqual(view);
      expect(input(h)).toBe(bad);
    }
    h.app.screen.bottom.clear();
    await h.keys("/filter off" + ENTER);
    expect(shows()).toEqual([true, true]);
    await h.keys("/filter main" + ENTER);
    expect(shows()).toEqual([true, false]);
    await h.keys("/filter all" + ENTER);
    expect(shows()).toEqual([true, true]);
  });

  test("/sort KEY sets the sort, a bad key is an error, and a bare /sort cycles as Ctrl+R does", async () => {
    const h = harness();
    await atBottom(h);
    await h.keys("/sort age" + ENTER);
    expect(h.app.screen.sort).toBe("age");
    await h.keys("/sort sideways" + ENTER);
    expect(h.app.screen.sort).toBe("age");
    expect(input(h)).toBe("/sort sideways");

    const byKey = harness();
    await atBottom(byKey);
    const before = byKey.app.screen.sort;
    await byKey.keys(CTRL_R);
    const bySlash = harness();
    await atBottom(bySlash);
    await bySlash.keys("/sort" + ENTER);
    expect(bySlash.app.screen.sort).not.toBe(before);
    expect(bySlash.app.screen.sort).toBe(byKey.app.screen.sort);
  });
});

describe("/model", () => {
  test("a short name and effort change the next dispatcher call; nothing is written to the presets file", async () => {
    const cfg = scratch();
    const file = join(cfg, "presets.json");
    setEnv({ WHISTLE_PRESETS: file });
    const h = harness();
    await atBottom(h);
    await h.keys("/model opus high" + ENTER);
    expect(h.modelCalls).toHaveLength(0);
    const req = await ask(h, "what is open?");
    expect(req.model).toMatch(/^claude-opus/);
    expect(req.effort).toBe("high");
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(cfg)).toEqual([]);
  });

  test("without an effort the current one is kept", async () => {
    const h = harness();
    await atBottom(h);
    await h.keys("/model haiku" + ENTER);
    const req = await ask(h, "what is open?");
    expect(req.model).toMatch(/^claude-haiku/);
    expect(req.effort).toBe(PRESETS.dispatcher.effort);
  });

  test("non-Claude or unsafe ids are refused and the dispatcher keeps its model", async () => {
    const h = harness();
    await atBottom(h);
    for (const bad of ["/model gpt-6.2-sol", "/model claude-opus;touch x", "/model ../claude-opus", "/model claude-opus-5-5 high extra"]) {
      h.app.screen.bottom.clear();
      await h.keys(bad + ENTER);
      expect(input(h)).toBe(bad);
    }
    const req = await ask(h, "what is open?");
    expect(req.model).toBe(PRESETS.dispatcher.model);
    expect(req.effort).toBe(PRESETS.dispatcher.effort);
  });
});

describe("/presets", () => {
  /** An editor that records its name and what it was given, then writes `next` (if any) over the file. */
  function editor(dir: string, name: string) {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\necho ${name} >> '${dir}/calls'\ncp "$1" '${dir}/given'\n[ -f '${dir}/next' ] && cat '${dir}/next' > "$1"\nexit 0\n`);
    chmodSync(path, 0o755);
    return path;
  }
  const ZETA = { presets: [{ name: "Zeta low", agent: "claude", model: "model-zeta", effort: "low" }], default: "Zeta low" };

  test("with none, it writes the built-in file, runs $VISUAL over $EDITOR with the terminal handed over, then reloads", async () => {
    const d = scratch();
    const file = join(d, "cfg", "presets.json");
    writeFileSync(join(d, "next"), JSON.stringify(ZETA));
    setEnv({ WHISTLE_PRESETS: file, VISUAL: editor(d, "visual"), EDITOR: editor(d, "fallback") });
    const h = harness({ threads: THREADS });
    await atBottom(h);
    const writes: string[] = [];
    const write = h.app.d.stdout.write;
    h.app.d.stdout.write = ((s: string) => (writes.push(s), write(s))) as typeof write;
    await h.keys("/presets" + ENTER);
    expect(readFileSync(join(d, "calls"), "utf8")).toBe("visual\n");
    expect(JSON.parse(readFileSync(join(d, "given"), "utf8"))).toEqual(JSON.parse(JSON.stringify(BUILTIN)));
    const all = writes.join("");
    const left = all.indexOf("\x1b[?1049l");
    expect(left).toBeGreaterThanOrEqual(0);
    expect(all.indexOf("\x1b[?1049h", left)).toBeGreaterThan(left);
    // The reloaded list is the one /new uses.
    await h.keys("/new zeta ship it" + ENTER);
    await h.keys(ENTER);
    await until("the launch", () => h.outboxFiles().length === 1);
    expect(JSON.parse(readFileSync(h.outboxFiles()[0], "utf8")).args).toContain("model-zeta");
  });

  test("an existing file is never overwritten; a bad edit shows the reason and a working list stays in use", async () => {
    const d = scratch();
    const file = join(d, "presets.json");
    const mine = JSON.stringify({ presets: [{ name: "Kappa low", agent: "claude", model: "model-kappa", effort: "low" }] }, null, 1) + "\n";
    writeFileSync(file, mine);
    writeFileSync(join(d, "next"), '{"presets": []}');
    setEnv({ WHISTLE_PRESETS: file, VISUAL: undefined, EDITOR: editor(d, "fallback") });
    const h = harness({ threads: THREADS, columns: 160 });
    await atBottom(h);
    await h.keys("/presets" + ENTER);
    expect(readFileSync(join(d, "calls"), "utf8")).toBe("fallback\n");
    expect(readFileSync(join(d, "given"), "utf8")).toBe(mine);
    expect(h.sink.text()).toContain("non-empty"); // the validator's reason: "presets must be a non-empty list"
    await h.keys(ESC);
    h.app.screen.select(null);
    await h.keys("/new keep going" + ENTER);
    await h.keys(ENTER);
    await until("the launch", () => h.outboxFiles().length === 1);
    const model = JSON.parse(readFileSync(h.outboxFiles()[0], "utf8")).args.find((a: string) => a.startsWith("model-") || a.startsWith("claude-"));
    expect([defaultPreset(BUILTIN).model, "model-alpha"]).toContain(model);
  });

  test("with no editor set, the file is created and its path shown", async () => {
    const d = scratch();
    const file = join(d, "presets.json");
    setEnv({ WHISTLE_PRESETS: file, VISUAL: undefined, EDITOR: undefined });
    const h = harness({ columns: 300 });
    await atBottom(h);
    await h.keys("/presets" + ENTER);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(JSON.stringify(BUILTIN)));
    expect(h.sink.text()).toContain(file);
  });
});

describe("/restart", () => {
  /** Lets the harness's app run `start()`: a stdin to listen on and a `corgi watch` that just ends. */
  function startable(h: Harness) {
    h.app.d.stdin = { on() {}, off() {}, isTTY: false } as any;
    (h.app.d as any).corgiBin = "/bin/true";
  }
  const restartFiles = (state: string) => readdirSync(state).filter(f => f.startsWith("restart-"));

  test("restores the terminal, execs the same program and arguments, and the next start restores the drafts once", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    h.app.screen.openCard(c.id);
    h.app.draw();
    await h.keys("half an answer");
    await h.keys(ESC);
    h.app.screen.select(null);
    h.app.screen.bottomPictures = ["/pictures/attached.png"];
    const writes: string[] = [];
    const write = h.app.d.stdout.write;
    h.app.d.stdout.write = ((s: string) => (writes.push(s), write(s))) as typeof write;
    const execs: { path: string; argv: string[]; env: NodeJS.ProcessEnv; files: string[]; modes: number[]; terminal: string }[] = [];
    h.app.d.exec = (path, argv, env) => {
      const files = restartFiles(h.state);
      execs.push({ path, argv, env: { ...env }, files, modes: files.map(f => statSync(join(h.state, f)).mode & 0o777), terminal: writes.join("") });
    };
    await h.keys("/restart" + ENTER);
    expect(execs).toHaveLength(1);
    const x = execs[0];
    expect(x.path).toBe(process.execPath);
    expect(x.argv).toEqual([process.argv[0], ...process.execArgv, ...process.argv.slice(1)]);
    expect(x.terminal.lastIndexOf("\x1b[?1049l")).toBeGreaterThan(x.terminal.lastIndexOf("\x1b[?1049h"));
    // The environment is passed on, with one variable added: the token naming the private file.
    expect(x.env.WHISTLE_STATE).toBe(process.env.WHISTLE_STATE);
    const added = Object.keys(x.env).filter(k => x.env[k] !== process.env[k]);
    expect(added).toHaveLength(1);
    const token = x.env[added[0]]!;
    expect(x.files).toEqual([`restart-${token}.json`]);
    expect(x.modes).toEqual([0o600]);

    // The next start, on the same state folder with the token.
    const next = harness({ state: h.state });
    startable(next);
    setEnv({ [added[0]]: token });
    next.app.start();
    try {
      await next.ready();
      expect(next.app.screen.bottomPictures).toEqual(["/pictures/attached.png"]);
      expect(restartFiles(h.state)).toEqual([]);
      next.app.screen.openCard(c.id);
      next.app.draw();
      expect(next.sink.text()).toContain("half an answer");
    } finally {
      (next.app as any).stop();
    }

    // The same token again names a file that is gone: nothing restored, no crash.
    setEnv({ [added[0]]: token });
    const stale = harness({ state: h.state });
    startable(stale);
    stale.app.start();
    try {
      await stale.ready();
      expect(stale.app.screen.bottomPictures).toEqual([]);
      stale.app.screen.openCard(c.id);
      stale.app.draw();
      expect(stale.sink.text()).not.toContain("half an answer");
    } finally {
      (stale.app as any).stop();
    }
  });

  test("a token that is not one of Whistle's restores nothing, even with a drafts file under that name", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    h.app.screen.openCard(c.id);
    h.app.draw();
    await h.keys("half an answer");
    await h.keys(ESC);
    h.app.screen.select(null);
    let env: NodeJS.ProcessEnv = {};
    let drafts = "";
    h.app.d.exec = (_p, _a, e) => {
      env = { ...e };
      drafts = readFileSync(join(h.state, restartFiles(h.state)[0]), "utf8");
    };
    await h.keys("/restart" + ENTER);
    const name = Object.keys(env).find(k => env[k] !== process.env[k])!;
    // Not a token Whistle makes; a well-formed drafts file waits under its name.
    const foreign = "../not-a-token";
    mkdirSync(join(h.state, "restart-.."), { recursive: true });
    writeFileSync(join(h.state, "restart-..", "not-a-token.json"), drafts);
    writeFileSync(join(h.state, "not-a-token.json"), drafts);
    setEnv({ [name]: foreign });
    const next = harness({ state: h.state });
    startable(next);
    next.app.start();
    try {
      await next.ready();
      next.app.screen.openCard(c.id);
      next.app.draw();
      expect(next.sink.text()).not.toContain("half an answer");
    } finally {
      (next.app as any).stop();
    }
  });

  test("when exec fails, the drafts file is removed and the tab keeps working", async () => {
    const h = harness();
    const c = h.file(7);
    startable(h);
    h.app.start();
    try {
      await h.ready();
      h.app.screen.openCard(c.id);
      h.app.draw();
      await h.keys("half an answer");
      await h.keys(ESC);
      h.app.screen.select(null);
      h.app.d.exec = () => {
        throw Error("exec is not allowed here");
      };
      await h.keys("/restart" + ENTER);
      expect(restartFiles(h.state)).toEqual([]);
      expect(h.sink.text()).toMatch(/restart/i);
      h.app.screen.bottom.clear();
      await h.keys("/sort age" + ENTER);
      expect(h.app.screen.sort).toBe("age");
    } finally {
      (h.app as any).stop();
    }
  });
});

/** Pids of this user's processes whose environment mentions `text`. */
function processesWith(text: string): number[] {
  const pids: number[] = [];
  for (const p of readdirSync("/proc").filter(f => /^\d+$/.test(f))) {
    try {
      if (readFileSync(`/proc/${p}/environ`, "utf8").includes(text)) pids.push(Number(p));
    } catch {}
  }
  return pids;
}

describe("/restart in a real terminal", () => {
  test("the program really replaces itself and the card draft comes back", () => {
    const root = scratch();
    const state = join(root, "state");
    for (const sub of ["home", "xs", "xc"]) mkdirSync(join(root, sub));
    const ws = { id: 1, name: "main", cwd: join(root, "main") };
    mkdirSync(ws.cwd);
    new CardStore(state).file({
      created: new Date(Date.now() - 60_000).toISOString(),
      from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: ws.name }, cwd: ws.cwd, title: "Lake drawdown" },
      kind: "direction",
      question: "Which reed colour for the drained bed?",
      options: [{ label: "A", line: "ochre" }, { label: "B", line: "grey-green" }],
      pick: { label: "A", why: "reads as dry" },
      blocks: "",
      pictures: [],
      ships_unless: false,
    } as NewCard);
    const agent = { pane: 7, headless: null, title: "Lake drawdown", provider: "claude", section: "idle", needs_input: false, unread: false, status: "idle", detail: "" };
    const plan = {
      watch: { code: 0, stdout: JSON.stringify({ running: true, workspaces: [{ id: 1, name: ws.name, agents: [agent] }] }) + "\n", hold_ms: 20_000 },
      list: { code: 0, stdout: listJson({ panes: [{ id: 7, tab: 7, workspace: 1, cwd: ws.cwd, agent: { provider: "claude", session: "s-7" } }], workspaces: [ws] }) },
    };
    writeFileSync(join(root, "plan.json"), JSON.stringify(plan));
    const out = join(root, "out");
    // After the restart: down to the thread's header, down again to the card's own row, Enter opens the card.
    // (Enter on the header opens the topic since the topic view; the card's row is the direct way to its draft.)
    const r = Bun.spawnSync(
      ["python3", resolve(import.meta.dir, "..", "test", "pty_drive.py"), out,
        "until:view: everything", "until:picks", "keys:keep these words", "keys:\\x1b", "keys:/restart\\r",
        "enters:2", "until:view: everything", "keys:\\x1b[B", "keys:\\x1b[B", "keys:\\r", "until:> keep these words", "shot:after", "keys:\\x1b"],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: join(root, "home"),
          XDG_STATE_HOME: join(root, "xs"),
          XDG_CONFIG_HOME: join(root, "xc"),
          WHISTLE_STATE: state,
          WHISTLE_CORGI_BIN: FAKE_CORGI,
          WHISTLE_MODEL: "fake",
          WHISTLE_PRESETS: join(root, "none.json"),
          FAKE_CORGI_PLAN: join(root, "plan.json"),
          FAKE_CORGI_LOG: join(root, "corgi.log"),
          CORGI_PANE: "1",
          PTY_UNTIL_S: "10",
        },
        timeout: 60_000,
        stderr: "pipe",
      },
    );
    const why = () => r.stderr.toString() + (existsSync(join(out, "timeout.txt")) ? readFileSync(join(out, "timeout.txt"), "utf8") : "");
    expect(r.exitCode, why()).toBe(0);
    expect(readFileSync(join(out, "after.txt"), "utf8")).toContain("> keep these words");
    const raw = readFileSync(join(out, "raw.log"), "utf8");
    // Entered, left before the exec, entered again by the new process.
    expect([...raw.matchAll(/\x1b\[\?1049([hl])/g)].map(m => m[1]).slice(0, 3)).toEqual(["h", "l", "h"]);
    expect(readdirSync(state).filter(f => f.startsWith("restart-"))).toEqual([]);
    // Nothing was sent to the thread on the way.
    const log = existsSync(join(root, "corgi.log")) ? readFileSync(join(root, "corgi.log"), "utf8") : "";
    expect(log).not.toContain('"message"');
    // No process of this run is left behind.
    expect(processesWith(root)).toEqual([]);
  }, 70_000);
});
