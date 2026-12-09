// Independent tests of naming and closing a topic (TOPIC-CLOSE), from docs/design/PLAN-topics.md
// ("Naming and closing") and docs/reference.md ("Topics", "Screen", "Keys"), not from the code:
// - Ctrl+N and Ctrl+D from every place they apply: a topic's header, a waiting session's line, a
//   "you sent" line, a pinned row, a row of the working and idle folds, and inside the open topic;
// - the title input: what it holds, Enter, Esc, an empty title, and no other key reaching anything;
// - a title you typed is yours: it outlasts the session's own title and a restart; one file only;
// - what a close takes off the list and what it leaves (open cards, counts, other topics);
// - when a close is refused, and that a card's own Ctrl+D still closes the card;
// - nothing sent, no card touched, no topic file removed;
// - coming back by itself (a filing, your words, a session coming to wait) and what does not
//   bring it back (going on waiting, another topic, a restart alone); /reopen, and Ctrl+D on a
//   topic closed already;
// - a held lock or an unwritable folder; untrusted and wide text; what did not change.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi, a real CardStore
// and real topic files in temporary folders, a fixed clock. Topic files are read as plain JSON here.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { BACKSPACE, cleanAll, click, DOWN, ENTER, ESC, harness, ok, paste, settle, TAB, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import { runCardCommand, type CliIO } from "./ask";
import type { Card } from "./cards";
import { TopicStore } from "./topics";

afterEach(cleanAll);

const CTRL_N = "\x0e",
  CTRL_D = "\x04",
  CTRL_P = "\x10",
  CTRL_S = "\x13";
// A fixed clock near the real one (the card store and the topic lock keep the real time).
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const REPORT = { kind: "report", options: [], pick: null } as const;

interface TopicJson {
  id: string;
  title: string;
  title_by: string;
  closed_at?: string;
  reopened_at?: string[];
  sessions: { pane: number | null }[];
}

// ---- reading the state folder ----

const topicsDir = (h: Harness) => join(h.state, "topics");
/** The topic files' names (`ID.json`), sorted. */
const topicFiles = (h: Harness) => (existsSync(topicsDir(h)) ? readdirSync(topicsDir(h)).filter(f => f.endsWith(".json")).sort() : []);
const readTopic = (h: Harness, name: string) => JSON.parse(readFileSync(join(topicsDir(h), name), "utf8")) as TopicJson;
/** The topics that hold a session of `pane`. */
const topicsOf = (h: Harness, pane: number) => topicFiles(h).map(f => readTopic(h, f)).filter(t => t.sessions.some(s => s.pane === pane));
const topicBytes = (h: Harness, id: string) => readFileSync(join(topicsDir(h), id + ".json"), "utf8");

/** Every file of the state folder outside `topics/`, by path, with its bytes: the cards and the rest. */
function outsideTopics(h: Harness): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (p === topicsDir(h)) continue;
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(h.state, p)] = readFileSync(p, "latin1");
    }
  };
  walk(h.state);
  return out;
}

/** The topic files: every one named before is still there, and each is whole JSON for its own id. */
function topicsWhole(h: Harness, before: string[]) {
  const now = topicFiles(h);
  for (const f of before) expect([f, now.includes(f)]).toEqual([f, true]);
  for (const f of now) {
    const t = JSON.parse(readFileSync(join(topicsDir(h), f), "utf8"));
    expect(t.id + ".json").toBe(f);
  }
}

// ---- reading the screen ----

/** The list's rows: between the rule under the header line and the next rule. */
function listRows(h: Harness): string[] {
  const rules = h.sink.lines.flatMap((l, i) => ((l ?? "").startsWith("────") ? [i] : []));
  return h.sink.lines.slice(rules[0] + 1, rules[1]).map(l => l ?? "");
}
const listText = (h: Harness) => listRows(h).join("\n");
/** "N open" in the top line. */
const openCount = (h: Harness) => Number(/(\d+) open/.exec(h.sink.lines[0] ?? "")?.[1]);
/** A fold's count as drawn; a fold that is not drawn counts 0. */
const foldCount = (h: Harness, label: "working" | "idle or asleep") => Number(new RegExp(`[▸▾] (\\d+) ${label}`).exec(h.sink.text())?.[1] ?? 0);
const foldOpen = (h: Harness, label: string) => new RegExp(`▾ \\d+ ${label}`).test(h.sink.text());
/** Lines on screen now that were not on it in `before` and match `re`: what the tab just said. */
const gained = (h: Harness, before: string, re: RegExp) => {
  const old = new Set(before.split("\n"));
  return h.sink.lines.filter(l => !old.has(l ?? "") && re.test(l ?? ""));
};
const tooWide = (h: Harness, columns: number) => h.sink.lines.filter(l => Bun.stringWidth(l ?? "") > columns);

// ---- moving ----

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 40 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 40 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}
const entryAt = (h: Harness, key: string) => h.app.view().entries.find(e => "key" in e && e.key === key) as { t: string } | undefined;

async function setFold(h: Harness, key: "fold:working" | "fold:quiet", open: boolean) {
  const label = key === "fold:working" ? "working" : "idle or asleep";
  if (foldOpen(h, label) === open) return;
  await walkTo(h, key);
  await h.keys(ENTER);
  expect(foldOpen(h, label)).toBe(open);
}

/** The header line above a card: one ↑ from the card. `kinds` are the rows it may be (a "you sent" line
 * stands for its session, and its header is then no stop of its own). */
async function headerOf(h: Harness, card: Card, kinds = ["group"]): Promise<string> {
  await walkTo(h, `card:${card.id}`);
  await h.keys(UP);
  const key = h.app.view().selected!;
  expect(key).not.toBe(`card:${card.id}`);
  expect(kinds).toContain(entryAt(h, key)?.t ?? "no row");
  return key;
}

async function command(h: Harness, words: string) {
  if (h.app.view().open) await h.keys(ESC);
  await h.keys(ESC); // no row selected: typing goes to the bottom line
  await h.keys(words + ENTER);
}

// ---- the places Ctrl+N and Ctrl+D apply ----

type Place = "header" | "waiting" | "sent" | "pinned" | "working" | "idle" | "inside";
const PLACES: Place[] = ["header", "waiting", "sent", "pinned", "working", "idle", "inside"];
const TITLE = "Lake drawdown";

/**
 * Pane 7 ("Lake drawdown", no topic file) shown in one place; around it, sessions of other topics:
 * 8 working, 9 idle, 10 waiting with no card, 11 with an open question.
 */
async function setup(place: Place, o: { columns?: number; rows?: number } = {}) {
  const target: LiveThread = {
    pane: 7,
    title: TITLE,
    ...(place === "working" ? { status: "working" } : place === "waiting" || place === "inside" ? { section: "ready" } : {}),
  };
  const threads: LiveThread[] = [
    target,
    { pane: 8, title: "Weekly check-in", status: "working" },
    { pane: 9, title: "Survey worker" },
    { pane: 10, title: "Hill path", section: "ready" },
    { pane: 11, title: "River gauge" },
  ];
  const h = harness({ now: () => T0, threads, ...o });
  h.corgi.hold = false;
  h.file(11, { question: "Other open?" });
  const report = place === "header" ? h.file(7, { ...REPORT, question: "Gauge readings are in." } as any) : null;
  const asked = place === "sent" ? h.file(7, { question: "Which gauge?" }) : null;
  await h.ready();
  if (h.app.view().open) await h.keys(ESC);
  if (asked) {
    await walkTo(h, `card:${asked.id}`);
    await h.keys(ENTER);
    expect(h.openId()).toBe(asked.id);
    await h.keys("north" + ENTER);
    await until("the answer resolved", () => h.where(asked.id) === "resolved");
    if (h.app.view().open) await h.keys(ESC);
    expect(listText(h)).toContain("you sent");
  }
  return { h, report };
}

/** Selects pane 7's row in `place`, or opens its topic for "inside". */
async function go(h: Harness, place: Place) {
  const key = "thread:pane:7";
  if (place === "working") await setFold(h, "fold:working", true);
  if (place === "idle" || place === "pinned") await setFold(h, "fold:quiet", true);
  if (place === "pinned") {
    await walkTo(h, key);
    await h.keys(CTRL_P);
    await setFold(h, "fold:quiet", false);
  }
  await walkTo(h, key);
  const kind = { header: "group", waiting: "lastmsg", sent: "sent", pinned: "pinned", working: "other", idle: "other", inside: "lastmsg" }[place];
  expect(entryAt(h, key)?.t).toBe(kind);
  if (place === "inside") {
    await h.keys(ENTER);
    expect(h.app.view().open?.topic?.lead?.pane).toBe(7);
  }
}

describe("Ctrl+N names the topic", () => {
  for (const place of PLACES) {
    test(`from ${place === "inside" ? "inside the open topic" : `the ${place} row`}: the input holds the title, Enter keeps what you typed, as yours, in one new file, and nothing is sent or filed`, async () => {
      const { h } = await setup(place);
      const files = topicFiles(h);
      expect(topicsOf(h, 7)).toEqual([]);
      const cards = outsideTopics(h);
      const sent = h.corgi.messages().length;
      await go(h, place);
      await h.keys(CTRL_N);
      await h.keys(" works");
      await h.keys(ENTER);

      const mine = topicsOf(h, 7);
      expect(mine).toHaveLength(1);
      expect(mine[0].title).toBe("Lake drawdown works");
      expect(mine[0].title_by).toBe("owner");
      expect(topicFiles(h)).toEqual([...files, mine[0].id + ".json"].sort());
      expect(h.sink.text()).toContain("Lake drawdown works");
      expect(h.corgi.messages()).toHaveLength(sent);
      expect(outsideTopics(h)).toEqual(cards);
      topicsWhole(h, files);
    });
  }

  test("while the title is typed no other key acts: nothing is sent, focused, closed, pinned or opened, the selection stays, and the letters go to the title", async () => {
    const { h } = await setup("waiting");
    const card11 = h.store.open().find(c => c.question === "Other open?")!;
    const cards = outsideTopics(h);
    await go(h, "waiting");
    const selected = h.app.view().selected;
    await h.keys(CTRL_N);
    const y = h.sink.row("Other open?");
    expect(y).toBeGreaterThan(0);
    for (const k of [DOWN, UP, TAB, CTRL_D, CTRL_P, CTRL_S, click(10, y + 1), "1", "/reopen"]) await h.keys(k);
    expect(h.app.view().selected).toBe(selected);
    expect(h.app.view().open).toBeNull();
    expect(h.app.screen.bottom.text).toBe("");
    expect(h.app.view().entries.some(e => e.t === "pinned")).toBe(false);
    await h.keys(ENTER);
    // What was typed went to the title, and only there.
    expect(topicsOf(h, 7).map(t => [t.title, t.closed_at])).toEqual([["Lake drawdown1/reopen", undefined]]);
    expect(h.corgi.writes()).toEqual([]);
    expect(outsideTopics(h)).toEqual(cards);
    expect(h.where(card11.id)).toBe("open");

    // Inside the open topic: the letters go to the title, not to the topic's input.
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(h.app.view().open?.topic).toBeTruthy();
    await h.keys(CTRL_N);
    await h.keys("abc");
    await h.keys(DOWN + TAB + CTRL_D + CTRL_S);
    await h.keys(ESC);
    expect(h.app.view().open?.ui.editor.text ?? "").toBe("");
    expect(topicsOf(h, 7).map(t => [t.title, t.closed_at])).toEqual([["Lake drawdown1/reopen", undefined]]);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("Esc leaves the title as it was and an empty title keeps the old one: a topic file stays byte for byte, and a session with none gets none", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE }, { pane: 10, title: "Hill path", section: "ready" }];
    const h = harness({ now: () => T0, threads });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), TITLE, new Date(T0 - 3_600_000));
    const report = h.file(7, { ...REPORT, question: "Gauge readings are in.", topic: topic.id } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    const before = topicBytes(h, topic.id);
    const header = await headerOf(h, report);
    await h.keys(CTRL_N);
    await h.keys("zzz");
    await h.keys(ESC);
    expect(topicBytes(h, topic.id)).toBe(before);
    await walkTo(h, header);
    await h.keys(CTRL_N);
    await h.keys(BACKSPACE.repeat(TITLE.length + 3));
    await h.keys(ENTER);
    expect(topicBytes(h, topic.id)).toBe(before);
    expect(listText(h)).toContain(TITLE);

    await walkTo(h, "thread:pane:10");
    await h.keys(CTRL_N);
    await h.keys("zzz");
    await h.keys(ESC);
    expect(topicsOf(h, 10)).toEqual([]);
    expect(listText(h)).toContain("Hill path");
    expect(listText(h)).not.toContain("zzz");
    expect(topicFiles(h)).toEqual([topic.id + ".json"]);
  });

  test("before naming the header follows the session's own title; a typed title stays through the session's next title, in the list and the topic, and after a restart, with no second file", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE }];
    const h = harness({ now: () => T0, threads });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), TITLE, new Date(T0 - 3_600_000));
    const report = h.file(7, { ...REPORT, question: "Gauge readings are in.", topic: topic.id } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    h.app.onWatch(h.watch([{ pane: 7, title: "Lake level plan" }]));
    h.app.loadCards();
    await h.keys("");
    expect(listText(h)).toContain("Lake level plan");

    await headerOf(h, report);
    await h.keys(CTRL_N);
    await h.keys(BACKSPACE.repeat(40) + "Reservoir works");
    await h.keys(ENTER);
    expect(topicFiles(h)).toEqual([topic.id + ".json"]);
    expect(readTopic(h, topic.id + ".json")).toMatchObject({ title: "Reservoir works", title_by: "owner" });

    h.app.onWatch(h.watch([{ pane: 7, title: "Something else" }]));
    h.app.loadCards();
    await h.keys("");
    expect(listText(h)).toContain("Reservoir works");
    expect(h.sink.text()).not.toContain("Something else");
    await walkTo(h, await headerOf(h, report));
    await h.keys(ENTER);
    expect(h.app.view().open?.topic).toBeTruthy();
    // The topic's head is the first row inside its box (the input below may still name the session).
    const head = () => h.sink.lines[h.sink.lines.findIndex(l => (l ?? "").includes("┌")) + 1] ?? "";
    expect(head()).toContain("Reservoir works");
    expect(head()).not.toContain("Something else");

    const again = harness({ now: () => T0, threads: [{ pane: 7, title: "Something else" }], state: h.state });
    await again.ready();
    if (again.app.view().open) await again.keys(ESC);
    expect(listText(again)).toContain("Reservoir works");
    expect(again.sink.text()).not.toContain("Something else");
    expect(topicFiles(again)).toEqual([topic.id + ".json"]);
    expect(readTopic(again, topic.id + ".json")).toMatchObject({ title: "Reservoir works", title_by: "owner" });
  });
});

describe("Ctrl+D closes the topic", () => {
  for (const place of PLACES) {
    test(`from ${place === "inside" ? "inside the open topic" : `the ${place} row`}: the topic is closed on disk, its rows and fold counts leave the list, open cards, the top counts and other topics stay`, async () => {
      const { h, report } = await setup(place);
      const files = topicFiles(h);
      const cards = outsideTopics(h);
      const sent = h.corgi.messages().length;
      // The counts as the list shows them with the row in place (inside a topic the list is not drawn).
      if (place !== "inside") await go(h, place);
      const open0 = openCount(h),
        working0 = foldCount(h, "working"),
        idle0 = foldCount(h, "idle or asleep");
      if (place === "inside") await go(h, place);
      await h.keys(CTRL_D);
      if (place === "inside") expect(h.app.view().open).toBeNull(); // back in the list

      const mine = topicsOf(h, 7);
      expect(mine).toHaveLength(1);
      expect(Number.isFinite(Date.parse(mine[0].closed_at ?? ""))).toBe(true);
      expect(openCount(h)).toBe(open0);
      expect(foldCount(h, "working")).toBe(working0 - (place === "working" ? 1 : 0));
      expect(foldCount(h, "idle or asleep")).toBe(idle0 - (place === "idle" ? 1 : 0));

      // Every fold open: the session is in none of them, and the other topics' rows are all there.
      await setFold(h, "fold:working", true);
      await setFold(h, "fold:quiet", true);
      const rows = listRows(h);
      const ours = rows.filter(l => l.includes(TITLE));
      if (place === "header") {
        // Its open card stays, under its header.
        expect(ours).toHaveLength(1);
        const card = rows.findIndex(l => l.includes(report!.question));
        expect(card).toBeGreaterThan(rows.indexOf(ours[0]));
        expect(h.where(report!.id)).toBe("open");
      } else expect(ours).toEqual([]);
      expect(rows.some(l => l.includes("you sent"))).toBe(false);
      for (const other of ["Weekly check-in", "Survey worker", "Hill path", "River gauge", "Other open?"]) expect([other, rows.some(l => l.includes(other))]).toEqual([other, true]);

      expect(h.corgi.messages()).toHaveLength(sent);
      expect(outsideTopics(h)).toEqual(cards);
      topicsWhole(h, files);
    });
  }

  test("inside the topic with words typed it closes nothing, keeps the words and says so; with the input cleared it closes and the list shows", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: TITLE, section: "ready" }, { pane: 9, title: "Survey worker" }] });
    await h.ready();
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(h.app.view().open?.topic).toBeTruthy();
    await h.keys("pebble");
    const before = h.sink.text();
    await h.keys(CTRL_D);
    expect(topicsOf(h, 7)).toEqual([]);
    expect(h.app.view().open?.topic).toBeTruthy();
    expect(h.app.view().open?.ui.editor.text).toBe("pebble");
    expect(gained(h, before, /\bwords\b/i)).not.toEqual([]);

    await h.keys(BACKSPACE.repeat(6));
    await h.keys(CTRL_D);
    expect(h.app.view().open).toBeNull();
    expect(topicsOf(h, 7).map(t => typeof t.closed_at)).toEqual(["string"]);
    expect(listText(h)).not.toContain(TITLE);
    expect(h.corgi.writes()).toEqual([]);
  });

  test("on a report's own row and in the open report, Ctrl+D closes that card as seen and leaves the topic open", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: TITLE }] });
    const topic = new TopicStore(h.state).ensureFor(h.asker(7), TITLE, new Date(T0 - 3_600_000));
    const first = h.file(7, { ...REPORT, question: "First report.", topic: topic.id } as any);
    const second = h.file(7, { ...REPORT, question: "Second report.", topic: topic.id } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    const before = topicBytes(h, topic.id);
    await walkTo(h, `card:${first.id}`);
    await h.keys(CTRL_D);
    expect(h.where(first.id)).toBe("resolved");
    expect(h.where(second.id)).toBe("open");
    expect(topicBytes(h, topic.id)).toBe(before);
    expect(listText(h)).toContain(TITLE);

    await walkTo(h, `card:${second.id}`);
    await h.keys(ENTER);
    expect(h.openId()).toBe(second.id);
    await h.keys(CTRL_D);
    expect(h.where(second.id)).toBe("resolved");
    expect(topicBytes(h, topic.id)).toBe(before);
    expect(h.corgi.messages()).toEqual([]);
  });

  for (const where of ["the header of a session with no topic file", "the header of a topic with a file", "inside a topic with a file"] as const) {
    test(`refused from ${where} while a live session waits on your answer: the reason is on screen, a topic file stays byte for byte, a session with none gets none`, async () => {
      const threads: LiveThread[] = [{ pane: 7, title: TITLE }, { pane: 9, title: "Survey worker" }];
      const h = harness({ now: () => T0, threads });
      const withFile = where !== "the header of a session with no topic file";
      const topic = withFile ? new TopicStore(h.state).ensureFor(h.asker(7), TITLE, new Date(T0 - 3_600_000)) : null;
      const q = h.file(7, { question: "North or south gauge?", ...(topic ? { topic: topic.id } : {}) });
      await h.ready();
      if (h.app.view().open) await h.keys(ESC);
      const files = topicFiles(h);
      const bytes = topic ? topicBytes(h, topic.id) : null;
      const header = await headerOf(h, q);
      if (where === "inside a topic with a file") {
        await h.keys(ENTER);
        expect(h.app.view().open?.topic).toBeTruthy();
      }
      const before = h.sink.text();
      expect(before).not.toMatch(/answer/i);
      await h.keys(CTRL_D);
      expect(gained(h, before, /answer/i)).not.toEqual([]);
      expect(topicFiles(h)).toEqual(files);
      if (topic) expect(topicBytes(h, topic.id)).toBe(bytes!);
      else expect(topicsOf(h, 7)).toEqual([]);
      expect(h.where(q.id)).toBe("open");
      if (h.app.view().open) await h.keys(ESC);
      expect(listText(h)).toContain(TITLE);
      expect(h.corgi.writes()).toEqual([]);
    });
  }

  test("with the session that asked gone, the topic closes, and its open question stays under its header", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 9, title: "Survey worker" }] });
    const old = new TopicStore(h.state).ensureFor(h.asker(99), "Old survey", new Date(T0 - 7_200_000));
    const q = h.file(99, { question: "Keep the north gauge?", topic: old.id });
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    const open0 = openCount(h);
    await headerOf(h, q);
    await h.keys(CTRL_D);
    expect(Number.isFinite(Date.parse(readTopic(h, old.id + ".json").closed_at ?? ""))).toBe(true);
    expect(h.where(q.id)).toBe("open");
    const rows = listRows(h);
    expect(rows.findIndex(l => l.includes("Keep the north gauge?"))).toBeGreaterThan(rows.findIndex(l => l.includes("Old survey")));
    expect(rows.some(l => l.includes("Old survey"))).toBe(true);
    expect(openCount(h)).toBe(open0);
  });
});

describe("a closed topic comes back by itself", () => {
  const filings: [string, string[]][] = [
    ["report", ["The gauges are read."]],
    ["ask", ["--kind", "direction", "--question", "North or south gauge?", "--option", "A: north", "--option", "B: south", "--pick", "A", "--why", "it is closer"]],
  ];
  for (const [cmd, argv] of filings) {
    test(`when one of its sessions files with \`${cmd}\`: the same topic file loses closed_at and gains reopened_at, and its rows are back`, async () => {
      const h = harness({ now: () => T0, threads: [{ pane: 7, title: TITLE, section: "ready" }, { pane: 9, title: "Survey worker" }] });
      await h.ready();
      await walkTo(h, "thread:pane:7");
      await h.keys(CTRL_D);
      const [closed] = topicsOf(h, 7);
      expect(typeof closed?.closed_at).toBe("string");
      expect(listText(h)).not.toContain(TITLE);

      const out: string[] = [], err: string[] = [];
      const io: CliIO = {
        env: { CORGI_PANE: "7" },
        cwd: "/w/main",
        corgi: h.corgi,
        store: h.store,
        out: s => void out.push(s),
        err: s => void err.push(s),
        now: () => new Date(T0 + 60_000),
      };
      expect([await runCardCommand(cmd, argv, io), err.join("")]).toEqual([0, ""]);
      h.app.loadCards();
      await h.keys("");

      const mine = topicsOf(h, 7);
      expect(mine.map(t => t.id)).toEqual([closed.id]);
      expect(mine[0].closed_at).toBeUndefined();
      expect(mine[0].reopened_at).toHaveLength(1);
      expect(Date.parse(mine[0].reopened_at![0])).toBeGreaterThanOrEqual(Date.parse(closed.closed_at!));
      const card = h.store.open().find(c => c.from?.pane === 7)!;
      expect(card.topic).toBe(closed.id);
      expect(listText(h)).toContain(TITLE);
      expect(listText(h)).toContain(cmd === "report" ? "The gauges are read." : "North or south gauge?");
    });
  }

  test("when you write to it from the tab: words sent from the open topic, and an answer on its open report, each bring it back", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: TITLE }] });
    const report = h.file(7, { ...REPORT, question: "Gauge readings are in." } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    const header = await headerOf(h, report);
    await h.keys(CTRL_D);
    const [topic] = topicsOf(h, 7);
    expect(typeof topic?.closed_at).toBe("string");

    await walkTo(h, header);
    await h.keys(ENTER);
    expect(h.app.view().open?.topic).toBeTruthy();
    await h.keys("check the dam" + ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    h.corgi.held[0].resolve(ok());
    await until("the topic back", () => readTopic(h, topic.id + ".json").closed_at === undefined);
    expect(readTopic(h, topic.id + ".json").reopened_at).toHaveLength(1);
    if (h.app.view().open) await h.keys(ESC);

    // Closed again; this time an answer on its report brings it back.
    await walkTo(h, await headerOf(h, report, ["group", "sent"]));
    await h.keys(CTRL_D);
    expect(typeof readTopic(h, topic.id + ".json").closed_at).toBe("string");
    await walkTo(h, `card:${report.id}`);
    await h.keys(ENTER);
    expect(h.openId()).toBe(report.id);
    await h.keys("thanks, read it" + ENTER);
    expect(h.corgi.messages()).toHaveLength(2);
    h.corgi.held[1].resolve(ok());
    await until("the topic back again", () => readTopic(h, topic.id + ".json").closed_at === undefined);
    expect(readTopic(h, topic.id + ".json").reopened_at).toHaveLength(2);
    expect(topicsOf(h, 7)).toHaveLength(1);
  });

  test("when a live session of it goes from working to waiting after the close; not while a session closed waiting goes on waiting, nor when another topic's session comes to wait", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: TITLE, status: "working" },
      { pane: 8, title: "Weekly check-in", section: "ready" },
      { pane: 9, title: "Survey worker", status: "working" },
    ];
    const h = harness({ now: () => T0, threads });
    await h.ready();
    await walkTo(h, "thread:pane:8");
    await h.keys(CTRL_D);
    await setFold(h, "fold:working", true);
    await walkTo(h, "thread:pane:7");
    await h.keys(CTRL_D);
    const [lake] = topicsOf(h, 7), [weekly] = topicsOf(h, 8);
    expect([typeof lake?.closed_at, typeof weekly?.closed_at]).toEqual(["string", "string"]);
    const lakeBytes = topicBytes(h, lake.id), weeklyBytes = topicBytes(h, weekly.id);

    for (let i = 0; i < 4; i++) {
      h.app.onWatch(h.watch(threads));
      h.app.loadCards();
      await settle();
    }
    h.app.onWatch(h.watch([threads[0], threads[1], { pane: 9, title: "Survey worker", section: "ready" }]));
    h.app.loadCards();
    await h.keys("");
    expect([topicBytes(h, lake.id), topicBytes(h, weekly.id)]).toEqual([lakeBytes, weeklyBytes]);
    expect(listText(h)).not.toContain(TITLE);
    expect(listText(h)).not.toContain("Weekly check-in");

    const waiting: LiveThread[] = [{ pane: 7, title: TITLE, section: "ready" }, threads[1], { pane: 9, title: "Survey worker", section: "ready" }];
    h.app.onWatch(h.watch(waiting));
    await h.keys("");
    const back = readTopic(h, lake.id + ".json");
    expect(back.closed_at).toBeUndefined();
    expect(back.reopened_at).toHaveLength(1);
    expect(listText(h)).toContain(TITLE);
    for (let i = 0; i < 3; i++) {
      h.app.onWatch(h.watch(waiting));
      h.app.loadCards();
      await settle();
    }
    expect(topicBytes(h, weekly.id)).toBe(weeklyBytes);
    await h.keys("");
    expect(listText(h)).not.toContain("Weekly check-in");
    expect(h.corgi.writes()).toEqual([]);
  });

  test("a restart alone brings nothing back, nor Corgi's time of a change before the close; a change after the close does", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE, section: "ready" }];
    const h = harness({ now: () => T0, threads });
    await h.ready();
    await walkTo(h, "thread:pane:7");
    await h.keys(CTRL_D);
    const [closed] = topicsOf(h, 7);
    const bytes = topicBytes(h, closed.id);
    const closedAt = Date.parse(closed.closed_at!);

    /** A new tab on the same state folder, later, with Corgi's time of pane 7's last change (ms) when given. */
    const restart = async (changedMs?: number) => {
      const t = harness({ now: () => T0 + 120_000, threads, state: h.state });
      if (changedMs !== undefined) {
        const list = JSON.parse(t.corgi.list);
        list.result.panes[0].agent.changed_at = changedMs * 1000;
        t.corgi.list = JSON.stringify(list);
      }
      await t.ready();
      for (let i = 0; i < 3; i++) {
        t.app.onWatch(t.watch());
        t.app.loadCards();
        await settle();
      }
      await t.keys("");
      return t;
    };
    let t = await restart();
    expect(topicBytes(h, closed.id)).toBe(bytes);
    expect(listText(t)).not.toContain(TITLE);
    t = await restart(closedAt - 5 * 60_000);
    expect(topicBytes(h, closed.id)).toBe(bytes);
    expect(listText(t)).not.toContain(TITLE);

    t = await restart(closedAt + 30_000);
    const back = readTopic(h, closed.id + ".json");
    expect(back.closed_at).toBeUndefined();
    expect(back.reopened_at).toHaveLength(1);
    expect(listText(t)).toContain(TITLE);
  });
});

describe("/reopen and closing twice", () => {
  test("/reopen undoes the last close first: after a card and then a topic, the topic, then the card, then it says nothing is left", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE, section: "ready" }, { pane: 9, title: "Survey worker" }];
    const h = harness({ now: () => T0, threads });
    const report = h.file(9, { ...REPORT, question: "Survey is done." } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    await walkTo(h, `card:${report.id}`);
    await h.keys(CTRL_D);
    expect(h.where(report.id)).toBe("resolved");
    await walkTo(h, "thread:pane:7");
    await h.keys(CTRL_D);
    const [topic] = topicsOf(h, 7);
    expect(typeof topic?.closed_at).toBe("string");

    await command(h, "/reopen");
    const back = readTopic(h, topic.id + ".json");
    expect(back.closed_at).toBeUndefined();
    expect(back.reopened_at).toHaveLength(1);
    expect(h.where(report.id)).toBe("resolved");
    expect(listText(h)).toContain(TITLE);

    await command(h, "/reopen");
    expect(h.where(report.id)).toBe("open");
    expect(readTopic(h, topic.id + ".json")).toEqual(back);

    const before = h.sink.text();
    await command(h, "/reopen");
    expect(gained(h, before, /nothing/i)).not.toEqual([]);
    expect(readTopic(h, topic.id + ".json")).toEqual(back);
    expect(h.where(report.id)).toBe("open");
    expect(h.corgi.writes()).toEqual([]);
  });

  test("a topic that came back by itself is left as it is by /reopen, which says so", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE, status: "working" }];
    const h = harness({ now: () => T0, threads });
    await h.ready();
    await setFold(h, "fold:working", true);
    await walkTo(h, "thread:pane:7");
    await h.keys(CTRL_D);
    const [topic] = topicsOf(h, 7);
    expect(typeof topic?.closed_at).toBe("string");
    h.app.onWatch(h.watch([{ pane: 7, title: TITLE, section: "ready" }]));
    await h.keys("");
    expect(readTopic(h, topic.id + ".json").closed_at).toBeUndefined();
    const bytes = topicBytes(h, topic.id);

    const before = h.sink.text();
    await command(h, "/reopen");
    expect(topicBytes(h, topic.id)).toBe(bytes);
    expect(gained(h, before, /already|nothing|unchanged|as it is|not /i)).not.toEqual([]);
    expect(listText(h)).toContain(TITLE);
  });

  test("Ctrl+D on the header of a topic closed already changes nothing and leaves nothing for /reopen: the next /reopen after the topic's goes to the card closed before it", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE }, { pane: 9, title: "Survey worker" }];
    const h = harness({ now: () => T0, threads });
    const other = h.file(9, { ...REPORT, question: "Survey is done." } as any);
    const report = h.file(7, { ...REPORT, question: "Gauge readings are in." } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);
    await walkTo(h, `card:${other.id}`);
    await h.keys(CTRL_D);
    expect(h.where(other.id)).toBe("resolved");
    const header = await headerOf(h, report);
    await h.keys(CTRL_D);
    const [topic] = topicsOf(h, 7);
    expect(typeof topic?.closed_at).toBe("string");
    const bytes = topicBytes(h, topic.id);

    // The header still shows for the open report; Ctrl+D on it again.
    await walkTo(h, header);
    await h.keys(CTRL_D);
    expect(topicBytes(h, topic.id)).toBe(bytes);
    expect(h.where(report.id)).toBe("open");

    await command(h, "/reopen");
    expect(readTopic(h, topic.id + ".json").closed_at).toBeUndefined();
    await command(h, "/reopen");
    expect(h.where(other.id)).toBe("open");
    expect(readTopic(h, topic.id + ".json").reopened_at).toHaveLength(1);
  });
});

describe("a topics folder that cannot be written", () => {
  for (const how of ["its lock is held", "it is read-only"] as const) {
    test(
      `when ${how}: Ctrl+N and Ctrl+D change nothing on disk, the screen says what failed within seconds, and a card can still be opened and answered`,
      async () => {
        const threads: LiveThread[] = [{ pane: 7, title: TITLE }, { pane: 8, title: "Weekly check-in" }, { pane: 10, title: "Hill path", section: "ready" }];
        const h = harness({ now: () => T0, threads });
        const topic = new TopicStore(h.state).ensureFor(h.asker(7), TITLE, new Date(T0 - 3_600_000));
        const report = h.file(7, { ...REPORT, question: "Gauge readings are in.", topic: topic.id } as any);
        const q = h.file(8, { question: "Which week?" });
        await h.ready();
        if (h.app.view().open) await h.keys(ESC);
        const snapshot = () => Object.fromEntries(readdirSync(topicsDir(h)).filter(f => f !== ".lock").map(f => [f, readFileSync(join(topicsDir(h), f), "utf8")]));
        const before = snapshot();
        const lock = join(topicsDir(h), ".lock");
        if (how === "its lock is held") writeFileSync(lock, "");
        else chmodSync(topicsDir(h), 0o500);
        try {
          const header = await headerOf(h, report);
          let screen = h.sink.text();
          let start = performance.now();
          await h.keys(CTRL_N);
          await h.keys("x" + ENTER);
          expect(performance.now() - start).toBeLessThan(5000);
          expect(gained(h, screen, /(not|n't|fail|unable|busy|denied)/i).filter(l => /nam|title/i.test(l))).not.toEqual([]);

          await walkTo(h, header);
          screen = h.sink.text();
          start = performance.now();
          await h.keys(CTRL_D);
          expect(performance.now() - start).toBeLessThan(5000);
          expect(gained(h, screen, /(not|n't|fail|unable|busy|denied)/i).filter(l => /clos/i.test(l))).not.toEqual([]);

          // A session with no topic file: no file is made.
          await walkTo(h, "thread:pane:10");
          await h.keys(CTRL_D);
          await walkTo(h, "thread:pane:10");
          await h.keys(CTRL_N + "y" + ENTER);
          expect(snapshot()).toEqual(before);
          expect(listText(h)).toContain(TITLE);
          expect(listText(h)).toContain("Hill path");

          // The tab goes on: the next keys open a card and answer it.
          await walkTo(h, `card:${q.id}`);
          await h.keys(ENTER);
          expect(h.openId()).toBe(q.id);
          await h.keys("1" + ENTER);
          expect(h.corgi.messages()).toHaveLength(1);
          expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "8"]);
          h.corgi.held[0].resolve(ok());
          await until("the answer resolved", () => h.where(q.id) === "resolved", 5000);
          expect(snapshot()).toEqual(before);
        } finally {
          if (how === "it is read-only") chmodSync(topicsDir(h), 0o700);
        }
      },
      10_000,
    );
  }
});

describe("untrusted and wide text", () => {
  test("a pasted title with escape sequences, a bell and a newline is stored and drawn as one clean line", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: TITLE, section: "ready" }] });
    await h.ready();
    await walkTo(h, "thread:pane:7");
    await h.keys(CTRL_N);
    await h.keys(BACKSPACE.repeat(TITLE.length + 3));
    await h.keys(paste("Bridge\x1b[31m red\x1b[0m\x07 bell\nsecond line\r\tend\x1b]0;x\x07"));
    await h.keys(ENTER);
    const [topic] = topicsOf(h, 7);
    expect(topic?.title_by).toBe("owner");
    expect(topic.title).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    for (const words of ["Bridge", "red", "bell", "second line", "end"]) expect([words, topic.title.includes(words)]).toEqual([words, true]);
    const row = listRows(h).find(l => l.includes("Bridge")) ?? "";
    expect(row).toContain("end");
  });

  test("a session's own title carrying OSC 52 and a screen clear never reaches the terminal while the topic is named, from the list or inside", async () => {
    const title = "Lake\x1b]52;c;SGVsbG8=\x07 drawdown\x1b[2J now";
    const h = harness({ now: () => T0, threads: [{ pane: 7, title, section: "ready" }] });
    await h.ready();
    const raw: string[] = [];
    const write = h.app.d.stdout.write.bind(h.app.d.stdout);
    h.app.d.stdout.write = ((s: string) => (raw.push(s), write(s))) as typeof h.app.d.stdout.write;
    await walkTo(h, "thread:pane:7");
    await h.keys(CTRL_N);
    await h.keys("X");
    await h.keys(ESC);
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(h.app.view().open?.topic).toBeTruthy();
    await h.keys(CTRL_N);
    await h.keys("Y");
    const out = raw.join("");
    expect(out).toContain("drawdown");
    for (const bad of ["\x1b]52", "\x07", "\x1b[2J"]) expect([JSON.stringify(bad), out.includes(bad)]).toEqual([JSON.stringify(bad), false]);
    await h.keys(ESC);
  });

  for (const columns of [40, 120]) {
    test(`no drawn line is wider than the screen at ${columns} columns while a long CJK title is typed, in the list and inside the topic`, async () => {
      const wide = "湖の水位を下げる計画🌊".repeat(10);
      const h = harness({ now: () => T0, columns, rows: 30, threads: [{ pane: 7, title: TITLE, section: "ready" }] });
      await h.ready();
      await walkTo(h, "thread:pane:7");
      await h.keys(CTRL_N);
      expect(tooWide(h, columns)).toEqual([]);
      await h.keys(paste(wide));
      expect(tooWide(h, columns)).toEqual([]);
      await h.keys("水位");
      expect(tooWide(h, columns)).toEqual([]);
      await h.keys(ESC);

      await walkTo(h, "thread:pane:7");
      await h.keys(ENTER);
      expect(h.app.view().open?.topic).toBeTruthy();
      await h.keys(CTRL_N);
      await h.keys(paste(wide));
      expect(tooWide(h, columns)).toEqual([]);
      await h.keys("水位");
      expect(tooWide(h, columns)).toEqual([]);
      await h.keys(ENTER);
      expect(topicsOf(h, 7)[0]?.title).toContain("湖の水位");
      expect(tooWide(h, columns)).toEqual([]);
    });
  }
});

describe("what did not change", () => {
  test("Enter on a topic's header opens it; a card's row opens the card; Tab goes to the pane; typing on a card row goes to the bottom line; /seen and /reopen for cards", async () => {
    const threads: LiveThread[] = [{ pane: 7, title: TITLE }, { pane: 8, title: "Weekly check-in" }];
    const h = harness({ now: () => T0, threads });
    const q = h.file(7, { question: "North or south gauge?" });
    const r1 = h.file(8, { ...REPORT, question: "First report." } as any);
    const r2 = h.file(8, { ...REPORT, question: "Second report." } as any);
    await h.ready();
    if (h.app.view().open) await h.keys(ESC);

    const header = await headerOf(h, q);
    await h.keys(ENTER);
    expect(h.app.view().open?.topic?.lead?.pane).toBe(7);
    await h.keys(ESC);
    await walkTo(h, `card:${q.id}`);
    await h.keys(ENTER);
    expect(h.openId()).toBe(q.id);
    await h.keys(ESC);
    await walkTo(h, `card:${q.id}`);
    await h.keys(TAB);
    await until("the focus", () => h.corgi.writes().length === 1);
    expect(h.corgi.writes()[0].args.slice(0, 2)).toEqual(["focus", "7"]);
    await walkTo(h, `card:${q.id}`);
    await h.keys("hello");
    expect(h.app.view().open).toBeNull();
    expect(h.app.screen.bottom.text).toBe("hello");
    await h.keys(BACKSPACE.repeat(5));
    expect(header).toBeTruthy();

    await command(h, "/seen");
    expect([h.where(r1.id), h.where(r2.id), h.where(q.id)]).toEqual(["resolved", "resolved", "open"]);
    await command(h, "/reopen");
    expect([h.where(r1.id), h.where(r2.id)]).toEqual(["open", "open"]);
    expect(topicFiles(h)).toEqual([]);
    expect(h.corgi.messages()).toEqual([]);
  });
});
