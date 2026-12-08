// Independent tests of the writing side of declared decisions (PLAN-decisions.md,
// README "Decisions: what agents ask you"): `corgi-inbox ask | withdraw | mine`
// run as a real subprocess against a fake `corgi`, judged by what it prints and
// the JSON files it leaves; and the daily count, through the store with
// controlled times. Expectations come from the plan and README, not the code.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FAKE_CORGI, cleanup, listJson, tmpDir } from "../test/helpers";
import { ItemStore, type Item } from "./items";

const EXE = resolve(import.meta.dir, "..", "corgi-inbox");
const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

/** `corgi list --json` as the fake answers it: pane `pane` runs `session` in workspace 1 "main". */
function listFor(panes: { pane: number; session: string; provider?: string; workspace?: number }[]) {
  return listJson({
    panes: panes.map(p => ({
      id: p.pane,
      tab: p.pane,
      workspace: p.workspace ?? 1,
      cwd: "/w",
      agent: { provider: p.provider ?? "claude", session: p.session, name: `thread ${p.pane}` },
    })),
    workspaces: [
      { id: 1, name: "main", cwd: "/w" },
      { id: 2, name: "other", cwd: "/o" },
    ],
  });
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `./corgi-inbox ARGS` with a clean environment: only what the test sets. */
async function cli(args: string[], o: { state: string; cwd: string; pane?: number; list: string }): Promise<Run> {
  const fake = dir();
  const plan = join(fake, "plan.json");
  writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: o.list, stderr: "" } }));
  const env: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: fake,
    CORGI_INBOX_STATE: o.state,
    CORGI_INBOX_BIN: FAKE_CORGI,
    FAKE_CORGI_PLAN: plan,
    FAKE_CORGI_LOG: join(fake, "log.jsonl"),
  };
  if (o.pane !== undefined) env.CORGI_PANE = String(o.pane);
  const p = Bun.spawn([EXE, ...args], { cwd: o.cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const killer = setTimeout(() => p.kill(), 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(killer);
  }
}

const names = (d: string) => (existsSync(d) ? readdirSync(d) : []);
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

/** Every file in the three item folders is a finished `<id>.json`: no temp or claim names left. */
function expectNoStray(state: string) {
  for (const sub of ["items", "answered", "withdrawn"])
    for (const n of names(join(state, sub))) {
      expect(`${sub}/${n}`).toMatch(/^[a-z]+\/[A-Za-z0-9][A-Za-z0-9_-]*\.json$/);
      expect(() => readJson(join(state, sub, n))).not.toThrow();
    }
}

const LOOK = [
  "ask",
  "--kind",
  "look",
  "--question",
  "Which sky colour should the title screen use?",
  "--option",
  "A: dark blue, reads as night",
  "--option",
  "B: violet dusk, matches the logo",
  "--pick",
  "B",
  "--why",
  "ties the title to the logo",
];

describe("corgi-inbox ask", () => {
  test("prints only the id and writes one complete item, who asked taken from the environment", async () => {
    const state = dir(),
      work = dir();
    const pic = join(work, "sky.png");
    writeFileSync(pic, "png");
    const before = Date.now();
    const r = await cli([...LOOK, "--blocks", "title render", "--picture", pic], {
      state,
      cwd: work,
      pane: 7,
      list: listFor([{ pane: 7, session: "s-7" }]),
    });
    const after = Date.now();
    expect(r.code).toBe(0);
    // Only the id: one line, one token.
    const id = r.stdout.trim();
    expect(r.stdout.split("\n").filter(Boolean)).toHaveLength(1);
    expect(id).toMatch(/^\S+$/);

    expect(names(join(state, "items"))).toEqual([`${id}.json`]);
    const it = readJson(join(state, "items", `${id}.json`));
    expect(it.id).toBe(id);
    expect(it.kind).toBe("look");
    expect(it.question).toBe("Which sky colour should the title screen use?");
    expect(it.options.map((o: any) => o.label)).toEqual(["A", "B"]);
    expect(it.options[1].line).toContain("violet dusk");
    expect(it.pick.label).toBe("B");
    expect(it.pick.why).toBe("ties the title to the logo");
    expect(it.blocks).toBe("title render");
    expect(it.pictures).toEqual([pic]);
    expect(it.ships_unless).toBe(false);
    const created = Date.parse(it.created);
    expect(created).toBeGreaterThanOrEqual(before - 1000);
    expect(created).toBeLessThanOrEqual(after + 1000);
    // Who asked: pane from CORGI_PANE; provider, session and workspace from Corgi's list; the working folder.
    expect(it.from.pane).toBe(7);
    expect(it.from.provider).toBe("claude");
    expect(it.from.session).toBe("s-7");
    expect(it.from.workspace).toEqual({ id: 1, name: "main" });
    expect(realpathSync(it.from.cwd)).toBe(realpathSync(work));
    expect(it.answer).toBeUndefined();
    expectNoStray(state);
  });

  test("a chore needs no options or pick (the refusals below are not blanket)", async () => {
    const state = dir();
    const chore = ["ask", "--kind", "chore", "--question", "Please log in to the store page."];
    const env = { state, cwd: state, pane: 7, list: listFor([{ pane: 7, session: "s-7" }]) };
    const ok = await cli(chore, env);
    expect(ok.code).toBe(0);
    expect(names(join(state, "items"))).toEqual([`${ok.stdout.trim()}.json`]);
  });

  const refusals: [string, string[]][] = [
    ["no --question", LOOK.filter((_, i) => i !== 3 && i !== 4)],
    ["an empty question", LOOK.map((a, i) => (i === 4 ? "" : a))],
    ["--ships-unless on an approval", ["ask", "--kind", "approval", ...LOOK.slice(3), "--ships-unless"]],
    ["--ships-unless on a chore", ["ask", "--kind", "chore", "--question", "Close the editor.", "--ships-unless"]],
    ["an unknown kind", ["ask", "--kind", "taste", ...LOOK.slice(3)]],
    ["a look with no options", ["ask", "--kind", "look", "--question", "Which sky?", "--pick", "B", "--why", "w"]],
    ["a pick that is not an option's label", [...LOOK.slice(0, 9), "--pick", "C", "--why", "w"]],
    [
      "ten options",
      ["ask", "--kind", "look", "--question", "Which?", ...Array.from({ length: 10 }, (_, i) => ["--option", `O${i}: line ${i}`]).flat(), "--pick", "O0", "--why", "w"],
    ],
    ["a relative picture path", [...LOOK, "--picture", "sky.png"]],
    ["an absolute picture that does not exist", [...LOOK, "--picture", "/nonexistent/corgi-inbox-test/sky.png"]],
  ];
  for (const [what, args] of refusals)
    test(`refuses ${what}: non-zero exit, no id printed, nothing written`, async () => {
      const state = dir();
      writeFileSync(join(state, "sky.png"), "png"); // so the relative path would resolve from cwd
      const r = await cli(args, { state, cwd: state, pane: 7, list: listFor([{ pane: 7, session: "s-7" }]) });
      expect(r.code).not.toBe(0);
      expect(r.stdout.trim()).toBe("");
      expect(names(join(state, "items"))).toEqual([]);
      expectNoStray(state);
    });
});

describe("corgi-inbox withdraw and mine", () => {
  test("withdraw moves the item out of the open set and mine no longer lists it", async () => {
    const state = dir();
    const env = { state, cwd: state, pane: 7, list: listFor([{ pane: 7, session: "s-7" }]) };
    const id = (await cli(LOOK, env)).stdout.trim();
    const keep = (await cli([...LOOK.slice(0, 4), "A second question?", ...LOOK.slice(5)], env)).stdout.trim();
    expect((await cli(["mine", "--json"], env)).stdout).toContain(id);

    const w = await cli(["withdraw", id], env);
    expect(w.code).toBe(0);
    expect(existsSync(join(state, "items", `${id}.json`))).toBe(false);
    const gone = readJson(join(state, "withdrawn", `${id}.json`));
    expect(gone.id).toBe(id);
    expect(Number.isFinite(Date.parse(gone.withdrawn_at))).toBe(true);
    expect(existsSync(join(state, "answered", `${id}.json`))).toBe(false);

    const mine = await cli(["mine", "--json"], env);
    expect(mine.code).toBe(0);
    expect(mine.stdout).not.toContain(id);
    expect(mine.stdout).toContain(keep);
    expectNoStray(state);
  });

  test("mine lists only the caller's open items: another pane, or a new session in the same pane, does not see them", async () => {
    const state = dir();
    const both = listFor([
      { pane: 7, session: "s-7" },
      { pane: 8, session: "s-8" },
    ]);
    const seven = (await cli(LOOK, { state, cwd: state, pane: 7, list: both })).stdout.trim();
    const eight = (await cli([...LOOK.slice(0, 4), "Pane eight asks?", ...LOOK.slice(5)], { state, cwd: state, pane: 8, list: both })).stdout.trim();
    expect(seven).not.toBe("");
    expect(eight).not.toBe("");

    const m7 = await cli(["mine", "--json"], { state, cwd: state, pane: 7, list: both });
    expect(m7.code).toBe(0);
    expect(m7.stdout).toContain(seven);
    expect(m7.stdout).not.toContain(eight);

    const m8 = await cli(["mine", "--json"], { state, cwd: state, pane: 8, list: both });
    expect(m8.stdout).toContain(eight);
    expect(m8.stdout).not.toContain(seven);

    // Pane 7 now runs a different conversation: the old thread's items are not this one's.
    const fresh = await cli(["mine", "--json"], {
      state,
      cwd: state,
      pane: 7,
      list: listFor([
        { pane: 7, session: "s-new" },
        { pane: 8, session: "s-8" },
      ]),
    });
    expect(fresh.code).toBe(0);
    expect(fresh.stdout).not.toContain(seven);
  });
});

// ---- the daily count, with controlled times ----

const local = (dayOffset: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d;
};

function item(created: Date, over: Partial<Item> = {}): Omit<Item, "id"> {
  return {
    created: created.toISOString(),
    from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "t" },
    kind: "look",
    question: `Question filed ${created.toISOString()}?`,
    options: [
      { label: "A", line: "a" },
      { label: "B", line: "b" },
    ],
    pick: { label: "A", why: "w" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    ...over,
  };
}

describe("the daily count", () => {
  test("filed today, closed today (answered or withdrawn), open without ships-unless, and the oldest open one", () => {
    const state = dir();
    const store = new ItemStore(state);
    const now = local(0, 12); // today, noon local time
    const sent = { answer: "x", reached: true, sent_to: "main · t (pane:7)" };

    const a = store.file(item(local(-1, 23)), local(-1, 23)); // open, filed yesterday: the oldest waiting
    store.file(item(local(0, 0, 30)), local(0, 0, 30)); // open, filed today
    store.file(item(local(-1, 20), { ships_unless: true }), local(-1, 20)); // shipped: not open, not the oldest
    const d = store.file(item(local(-1, 10)), local(-1, 10));
    expect(store.answer(d.id, sent, local(0, 10)).ok).toBe(true); // closed today, filed yesterday
    const e = store.file(item(local(0, 1)), local(0, 1));
    expect(store.withdraw(e.id, local(0, 11)).ok).toBe(true); // filed and withdrawn today
    const f = store.file(item(local(-2, 9)), local(-2, 9));
    expect(store.answer(f.id, sent, local(-1, 15)).ok).toBe(true); // closed yesterday: not counted
    const g = store.file(item(local(0, 2)), local(0, 2));
    expect(store.answer(g.id, sent, local(0, 3)).ok).toBe(true); // filed and answered today

    const c = store.count(now.getTime());
    expect(c.filed).toBe(3); // 00:30, e, g
    expect(c.closed).toBe(3); // d, e, g
    expect(c.open).toBe(2); // a and the 00:30 one; the shipped one waits on nobody
    expect(c.oldest).toBe(Date.parse(a.created));
    expectNoStray(state);
  });
});
