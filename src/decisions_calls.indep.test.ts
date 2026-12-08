// Independent tests of three owner decisions (PLAN-decisions.md, "For Wrysk to
// decide", 2026-12-08, and README): --ships-unless only on a look; a shipped
// item with no objection leaves the list after 3 days, closed as "no
// objection" without a message; a click on a picture path opens it in Corgi's
// image view in the viewer showing this tab. Expectations come from those
// decisions, not from the code. Fakes only: a recording Corgi, a real
// ItemStore in a temporary folder, the CLI against test/fake-corgi.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { App } from "./app";
import type { CorgiRunner, RunResult, WatchSummary } from "./corgi";
import { ItemStore, type Item } from "./items";
import { FAKE_CORGI, cleanup, listJson, tmpDir } from "../test/helpers";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};
const names = (d: string) => (existsSync(d) ? readdirSync(d) : []);
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const DAY = 86_400_000;

// ---------------------------------------------------------------- 1. the CLI

const EXE = resolve(import.meta.dir, "..", "corgi-inbox");
const LIST = listJson({
  panes: [{ id: 7, tab: 7, workspace: 1, cwd: "/w", agent: { provider: "claude", session: "s-7", name: "t" } }],
  workspaces: [{ id: 1, name: "main", cwd: "/w" }],
});

async function cli(args: string[], state: string) {
  const fake = dir();
  const plan = join(fake, "plan.json");
  writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: LIST, stderr: "" } }));
  const env: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: fake,
    CORGI_INBOX_STATE: state,
    CORGI_INBOX_BIN: FAKE_CORGI,
    FAKE_CORGI_PLAN: plan,
    FAKE_CORGI_LOG: join(fake, "log.jsonl"),
    CORGI_PANE: "7",
  };
  const p = Bun.spawn([EXE, ...args], { cwd: state, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const killer = setTimeout(() => p.kill(), 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(killer);
  }
}

const BODY = [
  "--question",
  "Should the save menu move to the pause screen?",
  "--option",
  "A: keep it on the title screen",
  "--option",
  "B: move it to pause",
  "--pick",
  "B",
  "--why",
  "players asked for it",
];

describe("--ships-unless is only for a look call", () => {
  test("a direction with --ships-unless is refused: non-zero exit, no id, nothing under items/", async () => {
    const state = dir();
    const r = await cli(["ask", "--kind", "direction", ...BODY, "--ships-unless"], state);
    expect(r.code).not.toBe(0);
    expect(r.stdout.trim()).toBe("");
    expect(names(join(state, "items"))).toEqual([]);
  });

  test("the same direction without --ships-unless is filed (the refusal is the flag, not the fields)", async () => {
    const state = dir();
    const r = await cli(["ask", "--kind", "direction", ...BODY], state);
    expect(r.code).toBe(0);
    const id = r.stdout.trim();
    expect(names(join(state, "items"))).toEqual([`${id}.json`]);
    expect(readJson(join(state, "items", `${id}.json`)).ships_unless).toBe(false);
  });

  test("a look with a pick and --ships-unless is still accepted, filed as ships-unless", async () => {
    const state = dir();
    const r = await cli(["ask", "--kind", "look", ...BODY, "--ships-unless"], state);
    expect(r.code).toBe(0);
    const id = r.stdout.trim();
    expect(names(join(state, "items"))).toEqual([`${id}.json`]);
    expect(readJson(join(state, "items", `${id}.json`)).ships_unless).toBe(true);
  });
});

// ---------------------------------------------- the App harness (2 and 3)

class RecordingCorgi implements CorgiRunner {
  calls: string[][] = [];
  constructor(public list: string) {}
  async run(args: string[]): Promise<RunResult> {
    this.calls.push([...args]);
    if (args[0] === "list") return { code: 0, stdout: this.list, stderr: "" };
    return { code: 0, stdout: "ok\n", stderr: "" };
  }
  not(...cmds: string[]) {
    return this.calls.filter(a => !cmds.includes(a[0]));
  }
}

/** Rebuilds the screen from what the app wrote: `ESC[row;1H` then the row's text. */
class Screen {
  lines: string[] = [];
  write = (s: string) => {
    const parts = s.split(/\x1b\[(\d+);1H/);
    for (let i = 1; i < parts.length; i += 2) {
      const text = parts[i + 1].replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      this.lines[Number(parts[i]) - 1] = text;
    }
    return true;
  };
  text() {
    return this.lines.map(l => l ?? "").join("\n");
  }
}

const settle = () => new Promise<void>(r => setImmediate(r));
async function until(what: string, cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
  await settle();
}

const OWN_PANE = 1;
const ASKER = { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "clouds" };

function harness(viewers: unknown[], columns = 100) {
  const state = dir();
  const store = new ItemStore(state);
  const list = listJson({
    panes: [{ id: 7, tab: 7, workspace: 1, cwd: "/w", agent: { provider: "claude", session: "s-7" } }],
    workspaces: [{ id: 1, name: "main", cwd: "/w" }],
    viewers,
  });
  const corgi = new RecordingCorgi(list);
  const screen = new Screen();
  const stdout = { columns, rows: 60, write: screen.write, on: () => {} };
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi-never-run",
    model: async () => {
      throw Error("no model in these tests");
    },
    cards: { get: () => null, busy: 0, refresh: async () => {} } as any,
    ownPane: OWN_PANE,
    exe: "/opt/corgi-inbox",
    outbox: "/nonexistent/outbox",
    items: store,
    stdin: {} as any,
    stdout: stdout as any,
  });
  const summary: WatchSummary = {
    running: true,
    workspaces: [
      {
        id: 1,
        name: "main",
        agents: [{ pane: 7, headless: null, title: "clouds", provider: "claude", section: "idle", needs_input: false, unread: false, status: "idle", detail: "" }],
      },
    ],
  };
  app.onWatch(summary);
  const item = (over: Partial<Item> & { question: string }, created: Date): Item =>
    store.file(
      {
        created: created.toISOString(),
        from: ASKER,
        kind: "look",
        options: [
          { label: "A", line: "dark blue" },
          { label: "B", line: "violet dusk" },
        ],
        pick: { label: "B", why: "matches the logo" },
        blocks: "",
        pictures: [],
        ships_unless: false,
        ...over,
      },
      created,
    );
  return { app, corgi, store, state, screen, item };
}

// ------------------------------------- 2. shipped items leave after 3 days

describe("a ships-unless item with no objection leaves after 3 days", () => {
  test("expireShipped closes only the old shipped one: answered/, no objection, reached false, closed today", () => {
    const state = dir();
    const store = new ItemStore(state);
    const now = new Date();
    now.setHours(12, 0, 0, 0); // local noon: "today" is unambiguous
    const at = (ms: number) => new Date(now.getTime() - ms);
    const base = (q: string, created: Date, over: Partial<Item> = {}) =>
      store.file(
        {
          created: created.toISOString(),
          from: ASKER,
          kind: "look",
          question: q,
          options: [
            { label: "A", line: "a" },
            { label: "B", line: "b" },
          ],
          pick: { label: "B", why: "w" },
          blocks: "",
          pictures: [],
          ships_unless: true,
          ...over,
        },
        created,
      );
    const old = base("Shipped 3 days and a minute ago?", at(3 * DAY + 60_000));
    const young = base("Shipped 2 days 23 hours ago?", at(3 * DAY - 3_600_000));
    const objected = base("Objected to, filed 5 days ago?", at(5 * DAY), { ships_unless: false, objected_at: at(4 * DAY).toISOString() });
    const normal = base("A plain look, 5 days old?", at(5 * DAY), { ships_unless: false });

    const gone = store.expireShipped(now.getTime());
    expect(gone.map(i => i.id)).toEqual([old.id]);

    expect(existsSync(join(state, "items", `${old.id}.json`))).toBe(false);
    const done = readJson(join(state, "answered", `${old.id}.json`));
    expect(done.answer).toMatch(/no objection/i);
    expect(done.reached).toBe(false);
    expect(Date.parse(done.answered_at)).toBe(now.getTime());
    expect(done.question).toBe(old.question);

    for (const stays of [young, objected, normal]) {
      expect(existsSync(join(state, "items", `${stays.id}.json`))).toBe(true);
      expect(existsSync(join(state, "answered", `${stays.id}.json`))).toBe(false);
    }
    // Closed today, though filed three days ago; nothing else closed today.
    expect(store.count(now.getTime()).closed).toBe(1);
  });

  test("the tab applies it when it loads items: the old one leaves the list with no message; a young one stays", async () => {
    const h = harness([{ id: 42, workspace: 1, pane: OWN_PANE, active: 5 }]);
    // Written whole as items/<id>.json, created 4 days ago.
    const old: Item = {
      id: "shipped-four-days",
      created: new Date(Date.now() - 4 * DAY).toISOString(),
      from: ASKER,
      kind: "look",
      question: "Old shipped: grass tint on level two?",
      options: [
        { label: "A", line: "green" },
        { label: "B", line: "olive" },
      ],
      pick: { label: "B", why: "w" },
      blocks: "",
      pictures: [],
      ships_unless: true,
    };
    mkdirSync(join(h.state, "items"), { recursive: true });
    writeFileSync(join(h.state, "items", `${old.id}.json`), JSON.stringify(old));
    const young = h.item({ question: "Young shipped: button corner radius?", ships_unless: true }, new Date(Date.now() - DAY));

    h.app.loadItems();
    await until("corgi list", () => h.corgi.calls.some(a => a[0] === "list"));
    h.app.draw();

    const done = readJson(join(h.state, "answered", `${old.id}.json`));
    expect(done.answer).toMatch(/no objection/i);
    expect(done.reached).toBe(false);
    expect(existsSync(join(h.state, "items", `${old.id}.json`))).toBe(false);
    expect(existsSync(join(h.state, "items", `${young.id}.json`))).toBe(true);
    // Off the shipped list on screen; the young one is still listed.
    expect(h.screen.text()).not.toContain("grass tint");
    expect(h.screen.text()).toContain("button corner radius");
    // Nothing sent to any thread, nothing else asked of Corgi.
    expect(h.corgi.not("list")).toEqual([]);
  });

  test("an item the owner objected to (through the tab) is no longer ships-unless and never leaves this way", async () => {
    const h = harness([{ id: 42, workspace: 1, pane: OWN_PANE, active: 5 }]);
    const it = h.item({ question: "Shipped 2 days ago: menu font?", ships_unless: true }, new Date(Date.now() - 2 * DAY));
    h.app.loadItems();
    await until("corgi list", () => h.corgi.calls.some(a => a[0] === "list"));
    h.app.onInput("\x1b[B"); // select the shipped row
    h.app.onInput("\r"); // object
    await settle();
    expect(readJson(join(h.state, "items", `${it.id}.json`)).ships_unless).toBe(false);

    // Five days after it was filed, with no answer written yet.
    expect(h.store.expireShipped(Date.now() + 3 * DAY)).toEqual([]);
    expect(existsSync(join(h.state, "items", `${it.id}.json`))).toBe(true);
    expect(existsSync(join(h.state, "answered", `${it.id}.json`))).toBe(false);
    expect(h.corgi.calls.filter(a => a[0] === "message")).toEqual([]);
  });
});

// ------------------------------------- 3. a click on a picture opens it

const click = (x: number, y: number) => `\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`;

/** Rows (0-based) on which `path` is drawn, wrapped: the first holds its start, the rest continue it. */
function rowsOf(screen: Screen, path: string): number[] {
  const lines = screen.lines.map(l => l ?? "");
  const head = path.slice(0, 20);
  for (let start = 0; start < lines.length; start++) {
    const at = lines[start].indexOf(head);
    if (at < 0) continue;
    let seen = lines[start].slice(at).trimEnd();
    const rows = [start];
    for (let r = start + 1; r < lines.length && seen.length < path.length; r++) {
      const piece = lines[r].trim();
      if (!piece || !path.startsWith(seen + piece)) break;
      seen += piece;
      rows.push(r);
    }
    if (seen === path) return rows;
  }
  return [];
}

function longPicture(state: string, name: string) {
  const d = join(state, "pictures", "title-screen-sky-variants-for-the-december-build", "violet-dusk-candidates-round-two");
  mkdirSync(d, { recursive: true });
  const p = join(d, name);
  writeFileSync(p, "png");
  return p;
}

describe("a click on a picture path opens it in Corgi's image view", () => {
  test("the whole path is shown wrapped, and a click on any of its lines opens that picture in our viewer, sending no message", async () => {
    // Viewer 43 is more recently active but shows another pane: not ours.
    const h = harness(
      [
        { id: 43, workspace: 1, pane: 7, active: 99 },
        { id: 42, workspace: 1, pane: OWN_PANE, active: 5 },
      ],
      60,
    );
    const p1 = longPicture(h.state, "sky-option-a-dark-blue-night.png");
    const p2 = longPicture(h.state, "sky-option-b-violet-dusk-logo.png");
    expect(p2.length).toBeGreaterThan(60); // must wrap at 60 columns
    h.item({ question: "Which sky colour should the title screen use?", pictures: [p1, p2] }, new Date(Date.now() - 60_000));
    h.app.loadItems();
    await until("corgi list", () => h.corgi.calls.some(a => a[0] === "list"));
    h.app.draw();

    const r1 = rowsOf(h.screen, p1),
      r2 = rowsOf(h.screen, p2);
    expect(r1.length).toBeGreaterThan(1); // whole, across more than one line
    expect(r2.length).toBeGreaterThan(1);

    const opened = () => h.corgi.calls.filter(a => a[0] === "action");
    let n = 0;
    for (const [path, rows] of [
      [p2, r2],
      [p1, r1],
    ] as const)
      for (const row of rows) {
        h.app.onInput(click(5, row + 1));
        n++;
        await until(`open-image #${n}`, () => opened().length >= n);
        expect(opened()[n - 1]).toEqual(["action", "open-image", path, "--viewer", "42"]);
        h.app.draw();
      }
    await settle();
    expect(opened()).toHaveLength(n); // one open per click
    expect(h.corgi.calls.filter(a => a[0] === "message")).toEqual([]);
  });

  test("with no viewer showing this tab, a click runs nothing and the status says why", async () => {
    const h = harness([{ id: 43, workspace: 1, pane: 7, active: 99 }], 60);
    const p = longPicture(h.state, "sky-option-b-violet-dusk-logo.png");
    h.item({ question: "Which sky colour should the title screen use?", pictures: [p] }, new Date(Date.now() - 60_000));
    h.app.loadItems();
    await until("corgi list", () => h.corgi.calls.some(a => a[0] === "list"));
    h.app.draw();
    const rows = rowsOf(h.screen, p);
    expect(rows.length).toBeGreaterThan(0);

    expect(h.app.view().status).not.toMatch(/viewer/i);
    h.app.onInput(click(5, rows[0] + 1));
    await until(`a status naming the viewer problem (status: ${JSON.stringify(h.app.view().status)})`, () => /viewer/i.test(h.app.view().status));
    await settle();
    expect(h.corgi.not("list")).toEqual([]);
  });
});
