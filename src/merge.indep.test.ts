// Independent tests of MERGE-MOVE (package 9), from docs/design/PLAN-topics.md ("Merge and move (package 9,
// MERGE-MOVE)", "The topic file") and docs/reference.md ("Merging topics.", "Moving a card."), not from the code:
// - the store: sessions joined in order of `joined` with their own fields, the source kept as a closed link, card
//   files untouched, ids resolved through a chain, a filing by a source session landing on the target, a closed
//   target reopened, refusals that change no file, a half-done merge completed once, a link cycle that ends;
// - the screen: the confirm step (counts, input kept, nothing sent), what cancels it, Alt+Enter, the three places
//   `/merge` is typed, the list and the open target afterwards, NAME matching, `//merge` sent literally;
// - `/move`: one Enter, `from` and `turn` kept, a note naming the old topic, the answer still going to the asking
//   session, moving back, refusals, a closed target reopened;
// - `whistle topic` with a merged id, and no hand-over to the target's live session by a merge alone.
// Topic files are written by hand in the shape the plan gives, so fixtures do not depend on the store's writers.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, BACKSPACE, cleanAll, DOWN, ENTER, ESC, harness, PRESETS, UP, type Harness, type LiveThread } from "../test/indep_harness";
import type { Asker } from "./cards";
import { topicCommand } from "./topic_cmd";
import { TopicStore } from "./topics";

afterEach(cleanAll);

const CTRL_U = "\x15";
// A fixed clock near the real one: the card store's and the topic lock's own clocks use the real time.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (minAgo: number) => new Date(T0 - minAgo * 60_000);
const iso = (minAgo: number) => at(minAgo).toISOString();

const SRC = "20261201-srcaa";
const DST = "20261201-dstbb";
const THIRD = "20261201-thrdc";
const MISSING = "20261201-nopee";
const MAIN = { id: 1, name: "main" };
const BETA = PRESETS.presets[1];
const GAMMA = PRESETS.presets[2];

/** Session titles differ from the topics' titles, so a topic's title on screen is the topic's line, not a session's. */
const ROW7 = "thread:pane:7", ROW8 = "thread:pane:8";
const THREADS: LiveThread[] = [
  { pane: 7, title: "pane seven work", section: "ready" },
  { pane: 8, title: "pane eight work", section: "ready" },
];

function sess(pane: number, session: string, joinedMinAgo: number, extra: object = {}) {
  return { pane, headless: null, provider: "claude", session, workspace: MAIN, cwd: "/w/main", title: `old ${pane}`, joined: iso(joinedMinAgo), ...extra };
}
/** A live pane's session entry, the same fields as its asker. */
const liveSess = (h: Harness, pane: number, joinedMinAgo: number) => ({ ...h.asker(pane), joined: iso(joinedMinAgo) });
function topic(id: string, title: string, sessions: object[], over: object = {}) {
  return { id, created: iso(800), title, title_by: "owner", sessions, ...over };
}
function writeTopic(state: string, t: { id: string; [k: string]: unknown }) {
  mkdirSync(join(state, "topics"), { recursive: true });
  writeFileSync(join(state, "topics", t.id + ".json"), JSON.stringify(t, null, 2), { mode: 0o600 });
}
const readTopic = (state: string, id: string) => JSON.parse(readFileSync(join(state, "topics", id + ".json"), "utf8"));
/** Every entry of `topics/` (lock and temporaries included) with its content. */
function snapshot(state: string): Record<string, string> {
  const d = join(state, "topics");
  if (!existsSync(d)) return {};
  return Object.fromEntries(readdirSync(d).sort().map(n => [n, readFileSync(join(d, n), "utf8")]));
}
const merged = (state: string, id: string) => readTopic(state, id).merged_into ?? null;

const opened = (h: Harness) => h.app.view().open;
const inputText = (h: Harness) => opened(h)?.ui.editor.text ?? null;
const lineWith = (h: Harness, ...parts: string[]) => h.sink.lines.find(l => parts.every(p => (l ?? "").includes(p))) ?? null;

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 40 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 40 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}
/** From the list: the topic's line (`row`: a topic with a live session is lined by its session's row) and Enter. */
async function openTopic(h: Harness, id: string, row = "topic:" + id) {
  if (opened(h)) await h.keys(ESC);
  await walkTo(h, row);
  await h.keys(ENTER);
  expect(opened(h)?.topic?.key).toBe("topic:" + id);
}
/** The list's rows, above the bottom input (the status line under it may name anything). */
const listRows = (h: Harness) => h.sink.lines.slice(0, Math.max(0, h.sink.row("type to ask"))).map(l => l ?? "");
async function openCard(h: Harness, id: string) {
  if (h.openId() !== id) h.app.screen.openCard(id);
  h.app.draw();
  expect(h.openId()).toBe(id);
}
async function type(h: Harness, s: string) {
  for (const ch of s) await h.keys(ch, 1);
}

// ---------------------------------------------------------------------------------------------------------------

describe("merge at the store", () => {
  test("the target gains the source's sessions in order of joined with their own fields, keeps its title and from, records the merge and reopens; the source stays as a closed link with its own sessions", () => {
    const h = harness();
    const srcSessions = [sess(91, "gone-91", 500, { left: iso(400), preset: BETA }), sess(93, "s-93", 200)];
    const dstSessions = [sess(92, "gone-92", 450, { left: iso(300) }), sess(94, "gone-94", 100, { preset: GAMMA })];
    writeTopic(h.state, topic(SRC, "Source work", srcSessions));
    writeTopic(h.state, topic(DST, "Target work", dstSessions, { title_by: "auto", from: { card: "20261130-cardx" }, closed_at: iso(50) }));
    new TopicStore(h.state).merge(SRC, DST, at(10));

    const b = readTopic(h.state, DST);
    expect(b.sessions.map((s: { pane: number }) => s.pane)).toEqual([91, 92, 93, 94]);
    expect(b.sessions).toEqual([srcSessions[0], dstSessions[0], srcSessions[1], dstSessions[1]]);
    expect(b.title).toBe("Target work");
    expect(b.from).toEqual({ card: "20261130-cardx" });
    expect(b.merged).toEqual([{ id: SRC, title: "Source work", at: iso(10) }]);
    expect(b.closed_at).toBeUndefined();
    expect(b.merged_into).toBeUndefined();

    const a = readTopic(h.state, SRC);
    expect(a).toMatchObject({ merged_into: DST, merged_at: iso(10), closed_at: iso(10), title: "Source work" });
    expect(a.sessions).toEqual(srcSessions);
  });

  test("no card file is rewritten; through two merges the oldest id leads to the last target, which names both", () => {
    const h = harness();
    writeTopic(h.state, topic(SRC, "East", [sess(91, "gone-91", 500)]));
    writeTopic(h.state, topic(DST, "West", [sess(92, "gone-92", 400)]));
    writeTopic(h.state, topic(THIRD, "Survey", [sess(93, "gone-93", 300)]));
    const open = h.file(91, { topic: SRC } as any);
    const done = h.file(91, { topic: SRC } as any);
    h.store.resolve(done.id);
    const paths = [join(h.state, "open", open.id + ".json"), join(h.state, "resolved", done.id + ".json")];
    const before = paths.map(p => [readFileSync(p, "utf8"), statSync(p).mtimeMs]);

    const store = new TopicStore(h.state);
    store.merge(SRC, DST, at(20));
    expect(store.get(SRC)?.id).toBe(DST);
    expect(store.all().map(t => t.id).sort()).toEqual([DST, THIRD].sort());
    store.merge(DST, THIRD, at(10));
    expect(store.get(SRC)?.id).toBe(THIRD);
    expect(store.get(DST)?.id).toBe(THIRD);
    expect(store.all().map(t => t.id)).toEqual([THIRD]);
    expect(readTopic(h.state, THIRD).merged.map((m: { id: string }) => m.id).sort()).toEqual([SRC, DST].sort());
    expect(h.store.get(open.id)?.topic).toBe(SRC);
    expect(paths.map(p => [readFileSync(p, "utf8"), statSync(p).mtimeMs])).toEqual(before);
  });

  test("a filing by a session that was on the source lands on the target, with no new topic file and no second entry for it", () => {
    const h = harness();
    const asker: Asker = { pane: 93, headless: null, provider: "claude", session: "s-93", workspace: MAIN, cwd: "/w/main", title: "old 93" };
    writeTopic(h.state, topic(SRC, "Source work", [{ ...asker, joined: iso(200) }]));
    writeTopic(h.state, topic(DST, "Target work", [sess(94, "s-94", 100)]));
    const store = new TopicStore(h.state);
    store.merge(SRC, DST, at(10));
    expect(store.filingId(asker, at(5))).toBe(DST);
    expect(store.filingTopic(asker)?.id).toBe(DST);
    expect(Object.keys(snapshot(h.state)).filter(n => n.endsWith(".json")).sort()).toEqual([DST + ".json", SRC + ".json"].sort());
    expect(readTopic(h.state, DST).sessions.filter((s: { session: string }) => s.session === "s-93")).toHaveLength(1);
  });

  test("refusals change no file: into itself, a source or target already merged away, a missing id, and the same pair again", () => {
    const h = harness();
    writeTopic(h.state, topic(SRC, "East", [sess(91, "gone-91", 500)]));
    writeTopic(h.state, topic(DST, "West", [sess(92, "gone-92", 400)]));
    writeTopic(h.state, topic(THIRD, "Survey", [sess(93, "gone-93", 300)]));
    const store = new TopicStore(h.state);
    store.merge(SRC, DST, at(20));
    const before = snapshot(h.state);
    const attempts: [string, string, string][] = [
      ["itself", THIRD, THIRD],
      ["source merged away", SRC, THIRD],
      ["target merged away", THIRD, SRC],
      ["missing source", MISSING, THIRD],
      ["missing target", THIRD, MISSING],
      ["the same pair again", SRC, DST],
    ];
    for (const [what, from, into] of attempts) {
      let threw = false;
      try { store.merge(from, into, at(5)); } catch { threw = true; }
      expect({ what, threw }).toEqual({ what, threw: true });
      expect({ what, files: snapshot(h.state) }).toEqual({ what, files: before });
    }
    expect(readTopic(h.state, DST).merged).toHaveLength(1);
    expect(readTopic(h.state, DST).sessions).toHaveLength(2);
  });

  test("a half-done merge (target written, source not marked) is completed by running it again, with no duplicate session or record", () => {
    const h = harness();
    const s91 = sess(91, "gone-91", 500), s92 = sess(92, "gone-92", 400);
    writeTopic(h.state, topic(SRC, "East", [s91]));
    writeTopic(h.state, topic(DST, "West", [s91, s92], { merged: [{ id: SRC, title: "East", at: iso(30) }] }));
    const store = new TopicStore(h.state);
    store.merge(SRC, DST, at(5));
    const a = readTopic(h.state, SRC), b = readTopic(h.state, DST);
    expect(a.merged_into).toBe(DST);
    expect(typeof a.closed_at).toBe("string");
    expect(a.sessions).toEqual([s91]);
    expect(b.sessions).toEqual([s91, s92]);
    expect(b.merged).toEqual([{ id: SRC, title: "East", at: iso(30) }]);
    expect(store.all().map(t => t.id)).toEqual([DST]);
    expect(store.get(SRC)?.id).toBe(DST);
  });

  test("a three-topic link cycle written by hand ends: get returns, and none of them is listed", () => {
    const h = harness();
    writeTopic(h.state, topic(SRC, "East", [sess(91, "gone-91", 500)], { merged_into: DST, merged_at: iso(9), closed_at: iso(9) }));
    writeTopic(h.state, topic(DST, "West", [sess(92, "gone-92", 400)], { merged_into: THIRD, merged_at: iso(8), closed_at: iso(8) }));
    writeTopic(h.state, topic(THIRD, "Survey", [sess(93, "gone-93", 300)], { merged_into: SRC, merged_at: iso(7), closed_at: iso(7) }));
    const store = new TopicStore(h.state);
    const got = store.get(SRC);
    expect(got === null || [SRC, DST, THIRD].includes(got.id)).toBe(true);
    expect(store.all()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

/** Source "Lake drawdown": live pane 7 and a session that left (2 sessions), two open cards and a closed one.
 * Target "Weekly check-in": live pane 8 and one open card. */
function twoTopics(over: { dstClosed?: boolean } = {}) {
  const h = harness({ now: () => T0, threads: THREADS, columns: 160, rows: 60 });
  writeTopic(h.state, topic(SRC, "Lake drawdown", [sess(97, "gone-97", 400, { left: iso(350) }), liveSess(h, 7, 300)]));
  writeTopic(h.state, topic(DST, "Weekly check-in", [liveSess(h, 8, 200)], over.dstClosed ? { closed_at: iso(30) } : {}));
  const c1 = h.file(7, { topic: SRC, question: "Lower the gate by a metre?" } as any);
  const c2 = h.file(7, { topic: SRC, question: "Open the spillway first?" } as any);
  const c3 = h.file(7, { topic: SRC, question: "Was the old gauge right?" } as any);
  h.store.resolve(c3.id);
  const d1 = h.file(8, { topic: DST, question: "Move the check-in to Friday?" } as any);
  return { h, c1, c2, c3, d1 };
}
const nothingSent = (h: Harness) => {
  expect(h.corgi.writes()).toEqual([]);
  expect(h.modelCalls).toEqual([]);
};

describe("merge on the screen", () => {
  test("in an open topic, the first Enter only says what will happen (target's full title, the source's counts) and keeps the command; the second merges; nothing is sent", async () => {
    const { h } = twoTopics();
    const files = snapshot(h.state);
    await h.ready();
    await openTopic(h, SRC, ROW7);
    await type(h, "/merge week");
    await h.keys(ENTER);
    expect(snapshot(h.state)).toEqual(files);
    const line = lineWith(h, "Weekly check-in", "2 sessions");
    expect(line).not.toBeNull();
    expect(line).toContain("3 cards");
    expect(inputText(h)).toBe("/merge week");
    nothingSent(h);
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBe(DST);
    nothingSent(h);
  });

  test("Alt+Enter never confirms a merge, before or after the preview, and sends nothing to the session", async () => {
    const { h } = twoTopics();
    await h.ready();
    await openTopic(h, SRC, ROW7);
    await type(h, "/merge week");
    await h.keys(ALT_ENTER);
    await h.keys(ALT_ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    await h.keys(ENTER);
    await h.keys(ALT_ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    nothingSent(h);
  });

  test("Esc after the preview drops it: back in the topic, the kept command needs two Enters again", async () => {
    const { h } = twoTopics();
    await h.ready();
    await openTopic(h, SRC, ROW7);
    await type(h, "/merge week");
    await h.keys(ENTER);
    await h.keys(ESC);
    expect(opened(h)).toBeNull();
    await openTopic(h, SRC, ROW7);
    expect(inputText(h)).toBe("/merge week");
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBe(DST);
  });

  test("in an open card, an edit that restores the same text still drops the preview; the merge takes the card's topic, and the card is not answered", async () => {
    const { h, c1 } = twoTopics();
    await h.ready();
    const card = h.store.get(c1.id)!;
    await openCard(h, c1.id);
    await type(h, "/merge week");
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    await h.keys(BACKSPACE);
    await h.keys("k");
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBe(DST);
    expect(h.where(c1.id)).toBe("open");
    expect(h.store.get(c1.id)).toEqual(card);
    nothingSent(h);
  });

  test("on the list with a session's row selected, typing a letter after the preview drops it; the merge then takes that session's topic", async () => {
    const { h } = twoTopics();
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, ROW7);
    await type(h, "/merge weekl");
    await h.keys(ENTER);
    await h.keys("y");
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBe(DST);
    nothingSent(h);
  });

  test("on the list with a card's row selected, the merge takes the card's topic; afterwards the list shows its cards under the target and no line for the source, and the open target says it was merged in", async () => {
    const { h, c1 } = twoTopics();
    await h.ready();
    await h.keys(ESC);
    const card = h.store.get(c1.id)!;
    await walkTo(h, "card:" + c1.id);
    await type(h, "/merge week");
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBeNull();
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBe(DST);
    expect(h.store.get(c1.id)).toEqual(card);
    nothingSent(h);

    await h.keys(ESC);
    h.app.draw();
    const rows = listRows(h);
    expect(rows.filter(l => l.includes("Lake drawdown"))).toEqual([]);
    const head = rows.findIndex(l => l.includes("Weekly check-in"));
    expect(head).toBeGreaterThanOrEqual(0);
    for (const q of ["Lower the gate by a metre?", "Open the spillway first?"]) {
      expect(rows.findIndex(l => l.includes(q))).toBeGreaterThan(head);
    }
    await openTopic(h, DST, ROW8);
    expect(lineWith(h, "Lake drawdown", "merged in")).not.toBeNull();
  });

  test("a topic id works as NAME, and the whole title in another case wins over a longer title it starts", async () => {
    const { h } = twoTopics();
    writeTopic(h.state, topic(THIRD, "Weekly check-in notes", [sess(93, "gone-93", 300, { left: iso(250) })]));
    await h.ready();
    await openTopic(h, SRC, ROW7);
    await type(h, "/merge WEEKLY CHECK-IN");
    await h.keys(ENTER);
    expect(lineWith(h, '"Weekly check-in"', "2 sessions")).not.toBeNull();
    expect(h.sink.text()).not.toContain("several");
    await h.keys(CTRL_U);
    await type(h, "/merge " + DST);
    await h.keys(ENTER);
    expect(lineWith(h, "Weekly check-in", "2 sessions")).not.toBeNull();
    await h.keys(ENTER);
    expect(merged(h.state, SRC)).toBe(DST);
    expect(readTopic(h.state, THIRD).merged).toBeUndefined();
  });

  test("//merge in a card with a live thread sends the literal /merge to it and merges nothing", async () => {
    const { h, c1 } = twoTopics();
    h.corgi.hold = false;
    await h.ready();
    await openCard(h, c1.id);
    await type(h, "//merge words");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0];
    expect(m.args.slice(0, 2)).toEqual(["message", "7"]);
    expect(m.stdin).toContain("/merge words");
    expect(m.stdin).not.toContain("//merge");
    expect(merged(h.state, SRC)).toBeNull();
    expect(h.modelCalls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("move", () => {
  test("one Enter puts the card on the target, keeps its from and turn, adds a note naming the old topic; the list shows it under the target; nothing is sent", async () => {
    const { h, c1 } = twoTopics();
    await h.ready();
    const before = h.store.get(c1.id)!;
    await openCard(h, c1.id);
    await type(h, "/move week");
    await h.keys(ENTER);
    const after = h.store.get(c1.id)!;
    expect(after.topic).toBe(DST);
    expect(after.from).toEqual(before.from);
    expect(after.turn).toBe(before.turn);
    expect(after.messages).toHaveLength(before.messages.length + 1);
    const note = after.messages.at(-1)!;
    expect(note.from).toBe("note");
    expect(note.text).toContain("Lake drawdown");
    nothingSent(h);

    if (opened(h)) await h.keys(ESC);
    h.app.draw();
    const q = h.sink.row("Lower the gate by a metre?");
    expect(q).toBeGreaterThanOrEqual(0);
    // The nearest topic line above the card is the target's.
    const heads = h.sink.lines.map((l, i) => [i, l ?? ""] as const).filter(([i, l]) => i < q && (l.includes("Lake drawdown") || l.includes("Weekly check-in")));
    expect(heads.at(-1)?.[1]).toContain("Weekly check-in");
  });

  test("an answer on a moved card still goes to the session that asked, not to the target's session", async () => {
    const { h, c1 } = twoTopics();
    h.corgi.hold = false;
    await h.ready();
    await openCard(h, c1.id);
    await type(h, "/move week");
    await h.keys(ENTER);
    expect(h.store.get(c1.id)?.topic).toBe(DST);
    await openCard(h, c1.id);
    await type(h, "lower it slowly");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "7"]);
    expect(h.corgi.messages()[0].stdin).toContain("lower it slowly");
  });

  test("NAME matching: whole title over prefix, prefix over substring, a unique substring, an id", async () => {
    const { h, c1 } = twoTopics();
    const lone = (n: number) => [sess(n, `gone-${n}`, 300, { left: iso(250) })];
    const SURVEY = "20261201-survy", SURVEY_E = "20261201-surve", CHECKLIST = "20261201-chkls", NORTH = "20261201-north";
    writeTopic(h.state, topic(SURVEY, "Survey", lone(81)));
    writeTopic(h.state, topic(SURVEY_E, "Survey east", lone(82)));
    writeTopic(h.state, topic(CHECKLIST, "Checklist", lone(83)));
    writeTopic(h.state, topic(NORTH, "Old north notes", lone(84)));
    await h.ready();
    const moveTo = async (name: string) => {
      await openCard(h, c1.id);
      await h.keys(CTRL_U);
      await type(h, "/move " + name);
      await h.keys(ENTER);
      return h.store.get(c1.id)?.topic;
    };
    expect(await moveTo("SURVEY")).toBe(SURVEY);
    expect(await moveTo("survey e")).toBe(SURVEY_E);
    expect(await moveTo("check")).toBe(CHECKLIST);
    expect(await moveTo("north")).toBe(NORTH);
    expect(await moveTo(DST)).toBe(DST);
    expect(await moveTo("lake")).toBe(SRC);
    nothingSent(h);
  });

  test("refusals leave the card as it was: several matches (named), no match, the topic it is already on, a card of yours to the dispatcher", async () => {
    const { h, c1 } = twoTopics();
    const lone = (n: number) => [sess(n, `gone-${n}`, 300, { left: iso(250) })];
    writeTopic(h.state, topic("20261201-survy", "Survey", lone(81)));
    writeTopic(h.state, topic("20261201-surve", "Survey east", lone(82)));
    const mine = h.file(7, { origin: "owner", party: "dispatcher", from: null, question: "Where does this go?" } as any);
    await h.ready();
    const cardFile = (id: string) => readFileSync(join(h.state, "open", id + ".json"), "utf8");
    const before = cardFile(c1.id);
    const files = snapshot(h.state);
    const attempt = async (id: string, name: string) => {
      await openCard(h, id);
      await h.keys(CTRL_U);
      await type(h, "/move " + name);
      await h.keys(ENTER);
    };
    await attempt(c1.id, "surv");
    expect(lineWith(h, '"Survey"', '"Survey east"')).not.toBeNull();
    expect(cardFile(c1.id)).toBe(before);
    await attempt(c1.id, "zzzz");
    expect(lineWith(h, "no topic")).not.toBeNull();
    expect(cardFile(c1.id)).toBe(before);
    await attempt(c1.id, "lake drawdown");
    expect(cardFile(c1.id)).toBe(before);
    const mineBefore = cardFile(mine.id);
    await attempt(mine.id, "week");
    expect(cardFile(mine.id)).toBe(mineBefore);
    expect(lineWith(h, "dispatcher", "move")).not.toBeNull();
    expect(snapshot(h.state)).toEqual(files);
    nothingSent(h);
  });

  test("a move reopens a closed target, and another move puts the card back", async () => {
    const { h, c1 } = twoTopics({ dstClosed: true });
    await h.ready();
    await openCard(h, c1.id);
    await type(h, "/move " + DST);
    await h.keys(ENTER);
    expect(h.store.get(c1.id)?.topic).toBe(DST);
    expect(readTopic(h.state, DST).closed_at).toBeUndefined();
    await openCard(h, c1.id);
    await h.keys(CTRL_U);
    await type(h, "/move lake");
    await h.keys(ENTER);
    expect(h.store.get(c1.id)?.topic).toBe(SRC);
    expect(h.store.get(c1.id)?.messages.filter(m => m.from === "note")).toHaveLength(2);
    nothingSent(h);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("other readers", () => {
  test("whistle topic with the source's id describes the target and lists the source's card", async () => {
    const { h, c1, d1 } = twoTopics();
    new TopicStore(h.state).merge(SRC, DST, at(10));
    let out = "", err = "";
    const code = await topicCommand([SRC], { store: h.store, corgi: h.corgi, env: {}, cwd: "/w/main", out: s => { out += s; }, err: s => { err += s; } },
      async () => h.asker(7), T0);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("Weekly check-in");
    expect(out).toContain(DST);
    expect(out).toContain(c1.question);
    expect(out).toContain(d1.question);
  });

  test("a merge hands no card to the target's live session: a card whose session is gone keeps its from (a target's own such card is handed over, as before)", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const gone99: Asker = { pane: 99, headless: null, provider: "claude", session: "gone-99", workspace: MAIN, cwd: "/w/main", title: "old 99" };
    const gone98: Asker = { ...gone99, pane: 98, session: "gone-98", title: "old 98" };
    writeTopic(h.state, topic(SRC, "Lake drawdown", [{ ...gone99, joined: iso(400) }]));
    writeTopic(h.state, topic(DST, "Weekly check-in", [{ ...gone98, joined: iso(500), left: iso(450) }, liveSess(h, 8, 200)]));
    const orphan = h.file(99, { topic: SRC, from: gone99, question: "Keep the old weir?" } as any);
    const own = h.file(98, { topic: DST, from: gone98, question: "Move the meeting?" } as any);
    await h.ready();
    h.app.loadCards();
    // The control: the target's own card whose session is gone goes to its live session (CONTINUE's hand-over).
    expect(h.store.get(own.id)?.from?.session).toBe("s-8");
    new TopicStore(h.state).merge(SRC, DST, new Date(Date.now()));
    h.app.loadCards();
    await h.ready();
    h.app.loadCards();
    expect(h.store.get(orphan.id)?.from).toEqual(gone99);
    expect(h.corgi.writes().filter(w => w.args[0] === "message")).toEqual([]);
  });
});
