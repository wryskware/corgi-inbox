//! TOPIC-WORDS: the words say "topic", and typing on a session's row or `@name` on the bottom line opens the
//! topic with the words in its input, where the new card to a thread used to open. Through the real tab
//! (test/indep_harness.ts), with a recording Corgi and temporary state folders.
import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CTRL_S, cleanAll, DOWN, ENTER, ESC, harness, ok, settle, until, type Harness } from "../test/indep_harness";
import { TopicStore } from "./topics";

afterEach(cleanAll);

const WAITING = [
  { pane: 7, title: "Lake drawdown", section: "ready" },
  { pane: 8, title: "Weekly check-in", section: "ready" },
];

const open = (h: Harness) => h.app.view().open;
const input = (h: Harness) => open(h)?.ui.editor;
const ownerCards = (h: Harness) => [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
const rowKeys = (h: Harness) => h.app.view().entries.flatMap(e => ("key" in e && e.key ? [e.key] : []));

/** Selects a row of the list by its key, with the arrow keys from no selection. */
async function select(h: Harness, key: string) {
  await h.keys(ESC + ESC);
  for (let i = 0; i < 20 && h.app.screen.selectedKey !== key; i++) await h.keys(DOWN);
  expect(h.app.screen.selectedKey).toBe(key);
}

test("typing on a waiting session's row opens its topic with the words in its input; nothing is sent until Enter, then once", async () => {
  const h = harness({ threads: WAITING });
  await h.ready();
  await select(h, "thread:pane:7");
  await h.keys("use the north gauge");
  expect(h.app.screen.focus.kind).toBe("topic");
  expect(open(h)?.topic?.title).toBe("Lake drawdown");
  expect(input(h)?.text).toBe("use the north gauge");
  expect(h.corgi.messages()).toEqual([]);
  expect(ownerCards(h)).toEqual([]);
  expect(rowKeys(h).some(k => k.startsWith("draft:"))).toBe(false);
  await h.keys(ENTER);
  expect(h.corgi.messages()).toHaveLength(1);
  expect(h.corgi.messages()[0].args.slice(0, 2)).toEqual(["message", "7"]);
  h.corgi.held[0].resolve(ok());
  await until("the card resolved", () => ownerCards(h).some(c => h.where(c.id) === "resolved"));
  expect(ownerCards(h)).toHaveLength(1);
  expect(ownerCards(h)[0].messages.filter(m => m.from === "owner").map(m => m.text)).toEqual(["use the north gauge"]);
  expect(h.corgi.messages()).toHaveLength(1);
});

test("Ctrl+S from a topic opened by typing sends and keeps the card open with a reply wanted", async () => {
  const h = harness({ threads: WAITING });
  h.corgi.hold = false;
  await h.ready();
  await select(h, "thread:pane:8");
  await h.keys("is it done?" + CTRL_S);
  await until("the card filed", () => ownerCards(h).length === 1 && ownerCards(h)[0].messages.length === 1);
  const [card] = ownerCards(h);
  expect(card.messages[0]).toMatchObject({ text: "is it done?", wants_reply: true });
  expect(h.where(card.id)).toBe("open");
  expect(h.openId()).toBe(card.id);
});

test("words typed on the row are added after words already kept in that topic, the cursor at their end", async () => {
  const h = harness({ threads: WAITING });
  await h.ready();
  await select(h, "thread:pane:7");
  await h.keys("first thoughts" + ESC);
  expect(h.app.screen.focus.kind).toBe("list");
  expect(h.sink.text()).toContain("✎ words not sent");
  await select(h, "thread:pane:7");
  await h.keys("and more");
  expect(input(h)?.text).toBe("first thoughts\nand more");
  expect(input(h)?.cursor).toBe("first thoughts\nand more".length);
  expect(h.corgi.messages()).toEqual([]);
});

test("a session that would be folded away keeps a header in the list while its topic holds words, and only the header", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake drawdown", status: "working" }, { pane: 8, title: "Weekly check-in", status: "working" }] });
  await h.ready();
  await select(h, "fold:working");
  await h.keys(ENTER);
  await select(h, "thread:pane:7");
  await h.keys("when you are done" + ESC);
  const entries = h.app.view().entries;
  expect(entries.filter(e => e.t === "group" && e.thread?.key === "pane:7")).toHaveLength(1);
  expect(entries.some(e => e.t === "other" && e.thread.key === "pane:7")).toBe(false);
  expect(entries.some(e => e.t === "other" && e.thread.key === "pane:8")).toBe(true);
  expect(h.sink.row("✎ words not sent")).toBe(h.sink.row("Lake drawdown"));
  expect(h.sink.text()).toContain("1 working");
});

test("typing on the row of a session that has a card goes to the bottom line, and opens nothing", async () => {
  const h = harness({ threads: WAITING });
  h.file(7);
  await h.ready();
  await select(h, "thread:pane:7");
  await h.keys("hello");
  expect(h.app.screen.focus.kind).toBe("list");
  expect(h.app.screen.bottom.text).toBe("hello");
});

test("@name with words opens the topic with the words and the bottom line's pictures in its input; nothing is sent", async () => {
  const h = harness({ threads: WAITING });
  await h.ready();
  await h.keys(ESC);
  expect(h.sink.text()).toContain("send to a topic (@name)");
  h.app.screen.bottomPictures = ["/pictures/a.png"];
  await h.keys("@weekly please rerun it");
  expect(h.sink.text()).not.toContain("no topic's title matches");
  await h.keys(ENTER);
  expect(open(h)?.topic?.title).toBe("Weekly check-in");
  expect(input(h)?.text).toBe("please rerun it");
  expect(open(h)?.ui.pictures).toEqual(["/pictures/a.png"]);
  expect(h.app.screen.bottom.text).toBe("");
  expect(h.app.screen.bottomPictures).toEqual([]);
  expect(h.corgi.messages()).toEqual([]);
  expect(ownerCards(h)).toEqual([]);
});

test("@name matches topic titles: a named topic by its name, live ones before those no agent is on, then those that start with the letters", async () => {
  const h = harness({ threads: [
    { pane: 7, title: "Lake drawdown" },
    { pane: 8, title: "Weekly check-in" },
    { pane: 9, title: "Check the lake gauge" },
  ] });
  const topics = new TopicStore(h.state);
  topics.rename(topics.ensureFor(h.asker(7), "Lake drawdown").id, "Survey of the lake");
  const gone = h.asker(5);
  topics.ensureFor({ ...gone, title: "A lake plan" }, "A lake plan");
  await h.ready();
  await h.keys(ESC + "@lake");
  const titles = () => h.app.view().bottom.matches.map(m => m.title);
  // Live first, then the letters at the start first, then by title; the no-agent topic last.
  expect(titles()).toEqual(["Check the lake gauge", "Survey of the lake", "A lake plan"]);
  await h.keys("\x15@surv");
  expect(titles()).toEqual(["Survey of the lake"]);
  await h.keys("\x15@check");
  expect(titles()).toEqual(["Check the lake gauge", "Weekly check-in"]);
  await h.keys("\x15@drawdown");
  expect(titles()).toEqual([]);
});

test("a topic no agent is on opens from @name, and the words stay on the bottom line with a note", async () => {
  const h = harness({ threads: WAITING });
  const id = new TopicStore(h.state).ensureFor({ ...h.asker(5), title: "Old plan" }, "Old plan").id;
  await h.ready();
  await h.keys(ESC + "@old plan these words");
  await h.keys(ENTER);
  expect(open(h)?.topic?.key).toBe("topic:" + id);
  expect(open(h)?.thread).toBeNull();
  expect(h.app.screen.bottom.text).toBe("@old plan these words");
  expect(h.sink.text()).toContain("your words stay on the bottom line");
  expect(h.sink.text()).toContain("no agent is on this topic");
  await h.keys(ESC);
  expect(h.app.screen.bottom.text).toBe("@old plan these words");
  expect(h.corgi.messages()).toEqual([]);

  // With no words, it just opens, and the bottom line is cleared.
  h.app.screen.bottom.clear();
  await h.keys("@old" + ENTER);
  expect(open(h)?.topic?.key).toBe("topic:" + id);
  expect(h.app.screen.bottom.text).toBe("");
});

test("/sort topic and /filter topic are the commands; the old word thread does the same; the menu offers topic", async () => {
  const h = harness({ threads: WAITING });
  h.file(7);
  h.file(8);
  await h.ready();
  await h.keys(ESC);
  await h.keys("/sort age" + ENTER);
  await h.keys("/sort topic" + ENTER);
  expect(h.app.screen.sort).toBe("thread");
  expect(h.sink.text()).toContain("sort: by topic");
  await h.keys("/sort age" + ENTER + "/sort thread" + ENTER);
  expect(h.app.screen.sort).toBe("thread");
  await h.keys("/sort ");
  const menu = h.app.view().bottom.commands!.map(c => c.label);
  expect(menu).toContain("topic");
  expect(menu).not.toContain("thread");
  h.app.screen.bottom.clear();

  for (const word of ["topic", "thread"]) {
    await h.keys("/filter off" + ENTER);
    await select(h, "thread:pane:8");
    await h.keys(`/filter ${word}` + ENTER);
    expect(h.app.screen.view).toEqual({ thread: "pane:8" });
    expect(h.sink.text()).toContain("view: Weekly check-in");
  }
  await h.keys("/filter t");
  expect(h.app.view().bottom.commands!.map(c => c.label)).toContain("topic");
  h.app.screen.bottom.clear();
  await h.keys(ESC + "/filter topic" + ENTER);
  expect(h.sink.text()).toContain("select a card or a topic");
});

const frames: string[] = [];
/** A /restart file, as a tab leaves it, and the next start of a tab on the same state folder. */
async function restartWith(h: Harness, saved: object) {
  const token = randomUUID();
  writeFileSync(join(h.state, `restart-${token}.json`), JSON.stringify(saved), { mode: 0o600 });
  process.env.WHISTLE_RESTART_DRAFTS = token;
  const next = harness({ state: h.state, threads: WAITING });
  next.app.d.stdin = { on() {}, off() {}, isTTY: false } as any;
  (next.app.d as any).corgiBin = "/bin/true";
  // Every frame, for a note the status line shows before something newer takes its place.
  const write = next.app.d.stdout.write;
  next.app.d.stdout.write = ((s: string) => (frames.push(s), write(s))) as typeof write;
  next.app.start();
  await next.ready();
  return next;
}

test("/restart: words kept in a topic come back in its input", async () => {
  const h = harness({ threads: WAITING });
  await h.ready();
  await select(h, "thread:pane:7");
  await h.keys("kept across" + ESC);
  const saved = h.app.screen.restartDrafts();
  expect(saved.cards.map(c => c.key)).toEqual(["topic:~claude:s-7"]);
  const next = await restartWith(h, saved);
  try {
    await select(next, "thread:pane:7");
    await next.keys(ENTER);
    expect(input(next)?.text).toBe("kept across");
  } finally {
    (next.app as any).stop();
  }
});

test("/restart from an older tab: an unsent card to a thread lands in that session's topic input, after the words kept there; one to a gone session goes to the bottom line, which says so", async () => {
  const h = harness({ threads: WAITING });
  const next = await restartWith(h, {
    bottom: "half a question",
    pictures: [],
    cards: [
      { key: "topic:~claude:s-7", text: "kept words", pictures: [], pick: null, choicesSig: "" },
      { key: "draft:pane:7", text: "old card words", pictures: ["/pictures/a.png"], pick: null, choicesSig: "" },
      { key: "draft:pane:5", text: "to a gone session", pictures: ["/pictures/b.png"], pick: null, choicesSig: "" },
    ],
  });
  try {
    await settle();
    expect(next.app.screen.bottom.text).toBe("half a question\nto a gone session");
    expect(next.app.screen.bottomPictures).toEqual(["/pictures/b.png"]);
    expect(frames.join("")).toContain("words you had not sent to a session that is gone are on the bottom line");
    expect(next.app.screen.keptTopics()).toEqual(["topic:~claude:s-7"]);
    expect(rowKeys(next).some(k => k.startsWith("draft:"))).toBe(false);
    next.app.screen.bottom.clear();
    next.app.screen.bottomPictures = [];
    await select(next, "thread:pane:7");
    await next.keys(ENTER);
    expect(input(next)?.text).toBe("kept words\nold card words");
    expect(open(next)?.ui.pictures).toEqual(["/pictures/a.png"]);
    expect(next.corgi.messages()).toEqual([]);
  } finally {
    (next.app as any).stop();
  }
});
