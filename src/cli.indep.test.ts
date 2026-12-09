// Independent tests of the card commands as an agent runs them (docs/design/PLAN-redesign.md,
// "# Build contract" → "The command line" and "What changes a card"):
// `whistle ask --priority`, `reply`, `show`, `mine`, `withdraw`, each a real
// child process against the fake `corgi` and a temporary state folder, judged
// by exit code, output and the card files. The owner's side is played through
// the store, as the tab would. Expectations come from the contract, not the code.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FAKE_CORGI, cleanup, listJson, tmpDir } from "../test/helpers";
import { CardStore, type Card } from "./cards";

const EXE = resolve(import.meta.dir, "..", "whistle");
const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

/** Corgi's list: pane 7 runs s-7 and pane 8 runs s-8, both in workspace 1 "main". */
const LIST = listJson({
  panes: [7, 8].map(p => ({ id: p, tab: p, workspace: 1, cwd: "/w", agent: { provider: "claude", session: `s-${p}`, name: `thread ${p}` } })),
  workspaces: [{ id: 1, name: "main", cwd: "/w" }],
});

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `./whistle ARGS` with only the environment the test sets. */
async function cli(args: string[], o: { state: string; pane: number; cwd?: string; stdin?: string }): Promise<Run> {
  const fake = dir();
  const plan = join(fake, "plan.json");
  writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: LIST, stderr: "" } }));
  const env: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: fake,
    XDG_STATE_HOME: join(fake, "xdg-state"),
    XDG_CONFIG_HOME: join(fake, "xdg-config"),
    WHISTLE_STATE: o.state,
    WHISTLE_CORGI_BIN: FAKE_CORGI,
    FAKE_CORGI_PLAN: plan,
    FAKE_CORGI_LOG: join(fake, "log.jsonl"),
    CORGI_PANE: String(o.pane),
  };
  const p = Bun.spawn([EXE, ...args], {
    cwd: o.cwd ?? o.state,
    env,
    stdin: o.stdin === undefined ? "ignore" : new TextEncoder().encode(o.stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const killer = setTimeout(() => p.kill(), 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(killer);
  }
}

const names = (d: string) => (existsSync(d) ? readdirSync(d).sort() : []);
const allFiles = (state: string) => ["open", "resolved", "withdrawn"].flatMap(f => names(join(state, f)).map(n => `${f}/${n}`));
const snapshot = (state: string) => Object.fromEntries(allFiles(state).map(f => [f, readFileSync(join(state, f), "utf8")]));
const cardFile = (state: string, id: string): Card => {
  const f = allFiles(state).find(n => n.endsWith(`/${id}.json`));
  if (!f) throw new Error(`no file for ${id}: ${allFiles(state).join(", ")}`);
  return JSON.parse(readFileSync(join(state, f), "utf8"));
};
/** The object with this id anywhere inside a parsed JSON value. */
function findId(v: unknown, id: string): Record<string, unknown> | null {
  if (Array.isArray(v)) {
    for (const x of v) {
      const f = findId(x, id);
      if (f) return f;
    }
  } else if (v && typeof v === "object") {
    if ((v as { id?: unknown }).id === id) return v as Record<string, unknown>;
    for (const x of Object.values(v)) {
      const f = findId(x, id);
      if (f) return f;
    }
  }
  return null;
}

const CHORE = (q: string) => ["ask", "--kind", "chore", "--question", q];
async function ask(state: string, args: string[], pane = 7): Promise<string> {
  const r = await cli(args, { state, pane });
  expect(r.code).toBe(0);
  return r.stdout.trim();
}

describe("ask --priority", () => {
  test("normal by default; low taken; high with --blocks taken; the tag is the agent's", async () => {
    const state = dir();
    const def = await ask(state, CHORE("Log in to the store page."));
    const low = await ask(state, [...CHORE("Rename the build folder?"), "--priority", "low"]);
    const high = await ask(state, [...CHORE("Unlock the asset bake."), "--priority", "high", "--blocks", "the asset bake"]);
    expect(cardFile(state, def)).toMatchObject({ priority: "normal", priority_by: "agent" });
    expect(cardFile(state, low)).toMatchObject({ priority: "low", priority_by: "agent" });
    expect(cardFile(state, high)).toMatchObject({ priority: "high", priority_by: "agent", blocks: "the asset bake" });
  });

  test("an approval is high with no --priority and no --blocks", async () => {
    const state = dir();
    const id = await ask(state, ["ask", "--kind", "approval", "--question", "Delete the old saves?", "--option", "A: delete", "--option", "B: keep", "--pick", "A", "--why", "unused"]);
    expect(cardFile(state, id).priority).toBe("high");
  });

  for (const [what, extra] of [
    ["--priority high without --blocks", ["--priority", "high"]],
    ["an unknown priority", ["--priority", "urgent", "--blocks", "x"]],
  ] as const)
    test(`refuses ${what}: non-zero exit, a reason on stderr, nothing written`, async () => {
      const state = dir();
      const r = await cli([...CHORE("Unlock the asset bake."), ...extra], { state, pane: 7 });
      expect(r.code).not.toBe(0);
      expect(r.stdout.trim()).toBe("");
      expect(r.stderr.trim()).not.toBe("");
      expect(allFiles(state)).toEqual([]);
    });
});

describe("reply", () => {
  test("the asking thread's reply goes on the card word for word; it prints the id, and the owner is to move", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor so the bake can lock its files."));
    new CardStore(state).say(id, "Which editor, the level one?", { wantsReply: true, reached: true }, new Date());
    expect(cardFile(state, id).turn).toBe("agent");

    const text = 'Yes, the level editor.\nIt holds "maps/*.lvl" open -- $HOME stays as typed.';
    const r = await cli(["reply", id, text], { state, pane: 7 });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(id);
    const c = cardFile(state, id);
    expect(allFiles(state)).toEqual([`open/${id}.json`]);
    expect(c.turn).toBe("owner");
    expect(c.messages.map(m => [m.from, m.text])).toEqual([
      ["owner", "Which editor, the level one?"],
      ["agent", text],
    ]);
  });

  test("--stdin takes the text from standard input, line breaks kept", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor."));
    const r = await cli(["reply", id, "--stdin"], { state, pane: 7, stdin: "line one\n\nline three" });
    expect(r.code).toBe(0);
    expect(cardFile(state, id).messages.at(-1)!.text.trimEnd()).toBe("line one\n\nline three");
  });

  test("a reply to a resolved card opens that same card again with its history; no new card", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor."));
    new CardStore(state).say(id, "done, closed it", { resolve: true, reached: true }, new Date());
    expect(allFiles(state)).toEqual([`resolved/${id}.json`]);

    const r = await cli(["reply", id, "It opened again by itself; can you close it once more?"], { state, pane: 7 });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(id);
    expect(allFiles(state)).toEqual([`open/${id}.json`]);
    const c = cardFile(state, id);
    expect(c.messages.map(m => m.from)).toEqual(["owner", "agent"]);
    expect(c.reopened_at).toHaveLength(1);
    expect(c.turn).toBe("owner");
  });

  test("the same thread replying from another folder is still the card's thread", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor."));
    const elsewhere = dir();
    const r = await cli(["reply", id, "from a subfolder"], { state, pane: 7, cwd: elsewhere });
    expect(r.code).toBe(0);
    expect(cardFile(state, id).messages.at(-1)!.text).toBe("from a subfolder");
  });

  async function refused(state: string, id: string, pane: number) {
    const before = snapshot(state);
    const r = await cli(["reply", id, "trying anyway"], { state, pane });
    expect(r.code).not.toBe(0);
    expect(r.stderr.trim()).not.toBe(""); // it says what to do instead
    expect(snapshot(state)).toEqual(before);
  }

  test("refused from a thread that is not the card's", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor."), 7);
    await refused(state, id, 8);
  });

  test("refused on a withdrawn card, even from its own thread", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor."), 7);
    expect((await cli(["withdraw", id], { state, pane: 7 })).code).toBe(0);
    expect(allFiles(state)).toEqual([`withdrawn/${id}.json`]);
    await refused(state, id, 7);
  });

  test("refused on a card that is with the dispatcher", async () => {
    const state = dir();
    const store = new CardStore(state);
    store.ensure();
    const c = store.file({
      created: new Date().toISOString(),
      origin: "owner",
      party: "dispatcher",
      turn: "dispatcher",
      from: null,
      kind: null,
      question: "where does saving go?",
      options: [],
      pick: null,
      blocks: "",
      pictures: [],
      ships_unless: false,
    });
    await refused(state, c.id, 7);
  });

  test("refused on an id no card has", async () => {
    const state = dir();
    await ask(state, CHORE("Close the editor."), 7);
    await refused(state, "20261208-zzzzz", 7);
  });
});

describe("show and mine", () => {
  test("show prints one card, open or resolved, with its messages", async () => {
    const state = dir();
    const id = await ask(state, CHORE("Close the editor."));
    await cli(["reply", id, "an agent line"], { state, pane: 7 });
    new CardStore(state).say(id, "an owner line", { resolve: true }, new Date());

    const j = await cli(["show", id, "--json"], { state, pane: 7 });
    expect(j.code).toBe(0);
    const shown = findId(JSON.parse(j.stdout), id) as unknown as Card;
    expect(shown).not.toBeNull();
    expect(shown.messages.map(m => m.text)).toEqual(["an agent line", "an owner line"]);

    const plain = await cli(["show", id], { state, pane: 7 });
    expect(plain.code).toBe(0);
    for (const s of ["Close the editor.", "an agent line", "an owner line"]) expect(plain.stdout).toContain(s);
  });

  test("mine lists this thread's open cards and whose turn each is; not resolved ones, not another thread's", async () => {
    const state = dir();
    const waiting = await ask(state, CHORE("Close the editor."));
    const owed = await ask(state, CHORE("Unplug the tablet."));
    const done = await ask(state, CHORE("Log in to the store."));
    const theirs = await ask(state, CHORE("Pane eight asks."), 8);
    const store = new CardStore(state);
    store.say(owed, "which tablet?", { wantsReply: true }, new Date()); // the agent's turn
    store.say(done, "logged in", { resolve: true }, new Date());

    const r = await cli(["mine", "--json"], { state, pane: 7 });
    expect(r.code).toBe(0);
    const v = JSON.parse(r.stdout);
    expect(findId(v, waiting)?.turn).toBe("owner");
    expect(findId(v, owed)?.turn).toBe("agent");
    expect(findId(v, done)).toBeNull();
    expect(findId(v, theirs)).toBeNull();
  });
});
