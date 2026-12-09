// Independent tests of the list around the cards (docs/design/PLAN-redesign.md, the
// screen's mock-up: "Shipped without you, working, and idle or asleep are
// three folds on one line"; build contract "The screen": "Shipped without you
// keeps today's rules (3 days, object with a key)"), driven through `App` with
// raw terminal bytes. The old tab's rules again: shipped cards leave after 3
// days, an objected card never expires, objecting makes it a normal card and
// sends nothing; a click on a picture's path opens it in the viewer showing
// this tab and sends nothing; quiet threads fold into one line, arrows never
// land on a folded thread, Enter or a click toggles the fold.
// Fakes only (test/indep_harness.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FOLD_QUIET, FOLD_SHIPPED } from "./queue";
import { DOWN, ENTER, UP, click, cleanAll, harness, settle, until, type Harness } from "../test/indep_harness";

afterEach(cleanAll);
const DAY = 86_400_000;

/** Walks the selection with ↓ (bounded) until `key` is selected; every key seen on the way is recorded. */
async function walkTo(h: Harness, key: string, seen: (string | null)[] = []) {
  for (let i = 0; i < 20 && h.app.view().selected !== key; i++) {
    await h.keys(DOWN);
    seen.push(h.app.view().selected);
  }
  expect(h.app.view().selected).toBe(key);
}

describe("shipped without you", () => {
  test("loading the cards closes a shipped card older than 3 days with no message; a younger one stays", async () => {
    const h = harness();
    const old = h.file(7, { kind: "look", ships_unless: true, question: "Grass tint on level two?", created: new Date(Date.now() - 3 * DAY - 60_000).toISOString() });
    const young = h.file(7, { kind: "look", ships_unless: true, question: "Button corner radius?", created: new Date(Date.now() - 3 * DAY + 3_600_000).toISOString() });
    await h.ready();
    expect(h.where(old.id)).toBe("resolved");
    expect(h.where(young.id)).toBe("open");
    expect(h.corgi.writes()).toEqual([]);
    // A shipped card takes no turn: it is not opened at start.
    expect(h.openId()).toBeNull();
  });

  test("objecting with a key makes the card a normal one, sends nothing, and it never expires", async () => {
    const h = harness();
    const it = h.file(7, { kind: "look", ships_unless: true, question: "Menu font?", created: new Date(Date.now() - 2 * DAY).toISOString() });
    await h.ready();
    await walkTo(h, FOLD_SHIPPED);
    await h.keys(ENTER); // open the fold
    const row = h.app.view().entries.find(e => e.t === "shipped" && e.card.id === it.id);
    expect(row).toBeTruthy();
    await walkTo(h, (row as { key: string }).key);
    await h.keys(ENTER); // object
    await settle(6);
    const now = h.store.get(it.id)!;
    expect(now.ships_unless).toBe(false);
    expect(now.objected_at).toBeTruthy();
    expect(h.corgi.writes()).toEqual([]);
    expect(h.store.expireShipped(Date.now() + 5 * DAY)).toEqual([]);
    expect(h.where(it.id)).toBe("open");
  });
});

/** Rows (0-based) on which `path` is drawn, wrapped: the first holds its start, the rest continue it. */
function rowsOf(lines: string[], path: string): { row: number; x: number }[] {
  const head = path.slice(0, 16);
  for (let start = 0; start < lines.length; start++) {
    const at = (lines[start] ?? "").indexOf(head);
    if (at < 0) continue;
    let seen = lines[start].slice(at).replace(/[│\s]+$/, "");
    const out = [{ row: start, x: at }];
    for (let r = start + 1; r < lines.length && seen.length < path.length; r++) {
      const raw = (lines[r] ?? "").replace(/[│\s]+$/, "");
      const piece = raw.replace(/^[│\s]+/, "");
      if (!piece || !path.startsWith(seen + piece)) break;
      seen += piece;
      out.push({ row: r, x: raw.length - piece.length });
    }
    if (seen === path) return out;
  }
  return [];
}

describe("a click on a picture's path", () => {
  test("the whole path shows wrapped at 60 columns, and a click on any of its rows opens that picture in the viewer showing this tab; nothing is sent", async () => {
    const h = harness({ columns: 60 });
    h.corgi.hold = false;
    const dir = join(h.state, "pictures", "title-screen-sky-variants-for-the-december-build", "violet-dusk-round-two");
    mkdirSync(dir, { recursive: true });
    const p1 = join(dir, "sky-option-a-dark-blue-night.png"),
      p2 = join(dir, "sky-option-b-violet-dusk-logo.png");
    for (const p of [p1, p2]) writeFileSync(p, "png");
    expect(p2.length).toBeGreaterThan(60);
    const c = h.file(7, { kind: "look", question: "Which sky colour for the title screen?", pictures: [p1, p2] });
    await h.ready();
    expect(h.openId()).toBe(c.id);
    const r1 = rowsOf(h.sink.lines, p1),
      r2 = rowsOf(h.sink.lines, p2);
    expect(r1.length).toBeGreaterThan(1);
    expect(r2.length).toBeGreaterThan(1);

    const opened = () => h.corgi.calls.filter(x => x.args[0] === "action").map(x => x.args);
    let n = 0;
    for (const [path, rows] of [
      [p2, r2],
      [p1, r1],
    ] as const)
      for (const { row, x } of rows) {
        await h.keys(click(x + 2, row + 1));
        n++;
        await until(`open-image #${n}`, () => opened().length >= n);
        expect(opened()[n - 1]).toEqual(["action", "open-image", path, "--viewer", "42"]);
      }
    expect(opened()).toHaveLength(n);
    expect(h.corgi.messages()).toEqual([]);
    expect(h.openId()).toBe(c.id); // the card stays open
  });
});

describe("quiet threads fold into one line", () => {
  const threads = [
    { pane: 11, title: "asks-approval", section: "needs_input", needs_input: true },
    { pane: 14, title: "idle-alpha" },
    { pane: 15, title: "done-beta", status: "done" },
    { pane: 16, title: "sleepy-gamma", status: "working", dormant: true },
  ];
  const QUIET = ["idle-alpha", "done-beta", "sleepy-gamma"];
  const QUIET_KEYS = ["thread:pane:14", "thread:pane:15", "thread:pane:16"];

  test("closed, the quiet threads are only a count, and ↓ ↑ never land on one", async () => {
    const h = harness({ threads });
    await h.ready();
    for (const t of QUIET) expect(h.sink.text()).not.toContain(t);
    const line = h.sink.lines[h.sink.row("idle or asleep")];
    expect(line).toContain(`${QUIET.length} idle or asleep`);
    const seen: (string | null)[] = [];
    for (let i = 0; i < 8; i++) {
      await h.keys(DOWN);
      seen.push(h.app.view().selected);
    }
    for (let i = 0; i < 8; i++) {
      await h.keys(UP);
      seen.push(h.app.view().selected);
    }
    for (const k of QUIET_KEYS) expect(seen).not.toContain(k);
    expect(seen).toContain(FOLD_QUIET);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("Enter on the fold lists them, ↓ then reaches them, Enter on the fold hides them again", async () => {
    const h = harness({ threads });
    await h.ready();
    await walkTo(h, FOLD_QUIET);
    await h.keys(ENTER);
    for (const t of QUIET) expect(h.sink.text()).toContain(t);
    expect(h.corgi.writes()).toEqual([]); // the fold is not a thread
    const seen: (string | null)[] = [];
    for (let i = 0; i < 6; i++) {
      await h.keys(DOWN);
      seen.push(h.app.view().selected);
    }
    expect(QUIET_KEYS.some(k => seen.includes(k))).toBe(true);
    await walkUp(h, FOLD_QUIET);
    await h.keys(ENTER);
    for (const t of QUIET) expect(h.sink.text()).not.toContain(t);
  });

  test("a click on the fold's words opens it and a second click closes it", async () => {
    const h = harness({ threads });
    await h.ready();
    const at = () => {
      const row = h.sink.row("idle or asleep");
      return { row, x: h.sink.lines[row].indexOf("idle or asleep") };
    };
    let p = at();
    await h.keys(click(p.x + 2, p.row + 1));
    for (const t of QUIET) expect(h.sink.text()).toContain(t);
    p = at();
    // Another cell of the words: two quick clicks on one cell are a double click, which selects a word.
    await h.keys(click(p.x + 3, p.row + 1));
    for (const t of QUIET) expect(h.sink.text()).not.toContain(t);
    expect(h.corgi.writes()).toEqual([]);
  });
});

async function walkUp(h: Harness, key: string) {
  for (let i = 0; i < 20 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}
