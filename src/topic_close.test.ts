import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKSPACE, cleanAll, DOWN, ENTER, ESC, harness, ok, settle, type Harness, type LiveThread } from "../test/indep_harness";
import { FOLD_WORKING } from "./queue";
import { TopicStore, type Topic } from "./topics";

afterEach(cleanAll);

const CTRL_N = "\x0e",
  CTRL_D = "\x04",
  CTRL_C = "\x03",
  CTRL_U = "\x15";
const REPORT = { kind: "report" as const, options: [], pick: null };

/** The one topic a session is on, read from the store. */
function topicOf(h: Harness, pane: number): Topic | undefined {
  return new TopicStore(h.state).all().find(t => t.sessions.some(s => s.pane === pane));
}

/** The list's rows as drawn (not the bottom line, the hint or the status line). */
function rows(h: Harness) {
  const rules = h.sink.lines.flatMap((l, i) => (l?.startsWith("────") ? [i] : []));
  return h.sink.lines.slice(rules[0] + 1, rules[1]).join("\n");
}

/** The list, with any open card or topic left first. */
async function list(h: Harness) {
  if (h.app.screen.openKey) await h.keys(ESC);
  return rows(h);
}

async function on(h: Harness, row: string, keys: string) {
  h.app.screen.select(row);
  await h.keys(keys);
}

test("Ctrl+N on a topic's line names it from the list; the session's own title no longer replaces it", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake drawdown" }, { pane: 8, title: "Weekly check-in" }] });
  h.file(7, { question: "Which gauge?" });
  await h.ready();
  await h.keys(ESC);
  await on(h, "thread:pane:7", CTRL_N);
  // The title is an input holding the current title.
  expect(h.sink.text()).toContain("name the topic › Lake drawdown");
  expect(h.app.screen.naming?.editor.cursor).toBe("Lake drawdown".length);
  await h.keys(BACKSPACE.repeat("drawdown".length) + "survey" + ENTER);
  const topic = topicOf(h, 7)!;
  expect(topic).toMatchObject({ title: "Lake survey", title_by: "owner" });
  expect(h.sink.text()).toContain("Lake survey");
  // The session renames itself: the name you typed stays, in the list and in the topic.
  h.app.onWatch(h.watch([{ pane: 7, title: "Something else" }, { pane: 8, title: "Weekly check-in" }]));
  h.app.loadCards();
  h.app.draw();
  expect(h.sink.text()).toContain("Lake survey");
  expect(h.sink.text()).not.toContain("Something else");
  await on(h, "thread:pane:7", ENTER);
  expect(h.app.view().open?.topic?.title).toBe("Lake survey");
  expect(topicOf(h, 7)).toMatchObject({ title: "Lake survey", title_by: "owner" });
  expect(h.corgi.writes()).toEqual([]);
});

test("Esc leaves the title as it was, and an empty title keeps the old one", async () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const topic = store.ensureFor(h.asker(7), "Lake drawdown");
  h.file(7, { topic: topic.id });
  await h.ready();
  await h.keys(ESC);
  const before = JSON.stringify(store.get(topic.id));
  await on(h, "thread:pane:7", CTRL_N + "zzz" + ESC);
  expect(h.app.screen.naming).toBeNull();
  expect(JSON.stringify(store.get(topic.id))).toBe(before);
  await on(h, "thread:pane:7", CTRL_N + CTRL_U + ENTER);
  expect(JSON.stringify(store.get(topic.id))).toBe(before);
  expect(h.sink.text()).toContain("an empty name keeps the old one");
  // While a title is typed, keys do nothing else: Ctrl+D closes nothing, typing starts no card.
  await on(h, "thread:pane:7", CTRL_N + CTRL_D + "/reopen");
  expect(store.get(topic.id)?.closed_at).toBeUndefined();
  expect(h.app.screen.naming?.editor.text).toBe("Lake drawdown/reopen");
  await h.keys(ESC);
  expect(JSON.stringify(store.get(topic.id))).toBe(before);
});

test("inside the topic, Ctrl+N names it only with the input empty, and makes the file of a session that has none", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake drawdown", section: "ready" }] });
  await h.ready();
  await on(h, "thread:pane:7", ENTER);
  expect(h.app.view().open?.topic).toBeTruthy();
  await h.keys("draft" + CTRL_N);
  expect(h.app.screen.naming).toBeNull();
  expect(h.sink.text()).toContain("send or clear your words first");
  await h.keys(CTRL_C + CTRL_N);
  expect(h.sink.text()).toContain("name › Lake drawdown");
  expect(topicOf(h, 7)).toBeUndefined();
  await h.keys(CTRL_U + "Reservoir" + ENTER);
  expect(topicOf(h, 7)).toMatchObject({ title: "Reservoir", title_by: "owner" });
  expect(h.app.view().open?.topic?.title).toBe("Reservoir");
  expect(h.sink.text()).toContain("Reservoir");
  expect(h.corgi.writes()).toEqual([]);
  expect(h.store.open()).toEqual([]);
});

test("a store that cannot be written says so and changes nothing", async () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const topic = store.ensureFor(h.asker(7), "Lake drawdown");
  h.file(7, { topic: topic.id });
  await h.ready();
  await h.keys(ESC);
  const before = JSON.stringify(store.get(topic.id));
  writeFileSync(join(h.state, "topics", ".lock"), "");
  await on(h, "thread:pane:7", CTRL_N + "x" + ENTER);
  expect(h.sink.text()).toContain("could not name the topic");
  await on(h, "thread:pane:7", CTRL_D);
  expect(h.sink.text()).toContain("could not close the topic");
  expect(JSON.stringify(store.get(topic.id))).toBe(before);
  // The tab still works.
  await on(h, "thread:pane:7", ENTER);
  expect(h.app.view().open?.topic?.key).toBe("topic:" + topic.id);
});

const FOUR: LiveThread[] = [
  { pane: 7, title: "Lake drawdown", section: "ready" },
  { pane: 8, title: "Weekly check-in", status: "working" },
  { pane: 9, title: "Gauge report" },
  { pane: 10, title: "Hill path" },
];

test("Ctrl+D closes a topic from its rows: its lines leave the list, an open card stays under its header", async () => {
  const h = harness({ threads: FOUR });
  const report = h.file(9, REPORT);
  await h.ready();
  await h.keys(ESC);
  const counts = () => h.sink.lines[0];
  const headCounts = counts();
  // A waiting session that filed nothing, and has no topic file: the file is made, closed.
  await on(h, "thread:pane:7", CTRL_D);
  expect(topicOf(h, 7)?.closed_at).toBeString();
  expect(await list(h)).not.toContain("Lake drawdown");
  // A row in the working fold: the fold no longer counts it.
  await on(h, FOLD_WORKING, ENTER);
  expect(h.sink.text()).toContain("Weekly check-in");
  await on(h, "thread:pane:8", CTRL_D);
  expect(topicOf(h, 8)?.closed_at).toBeString();
  expect(await list(h)).not.toContain("Weekly check-in");
  expect(h.sink.text()).not.toMatch(/working \d/);
  // A topic with an open card: the card and its header stay, and the header can still be opened.
  await on(h, "thread:pane:9", CTRL_D);
  expect(topicOf(h, 9)?.closed_at).toBeString();
  const text = await list(h);
  expect(text).toContain("Gauge report");
  expect(text).toContain(report.question);
  expect(counts()).toBe(headCounts);
  await on(h, "thread:pane:9", ENTER);
  expect(h.app.view().open?.topic?.cards.map(c => c.id)).toEqual([report.id]);
  expect(h.sink.text()).toContain("closed");
  expect(h.corgi.writes()).toEqual([]);
  expect(h.store.open().map(c => c.id)).toEqual([report.id]);
});

test("Ctrl+D is refused while a live session waits on your answer, and inside the topic while words are typed", async () => {
  const h = harness({ threads: FOUR });
  const question = h.file(9);
  await h.ready();
  await h.keys(ESC);
  await on(h, "thread:pane:9", CTRL_D);
  expect(h.sink.text()).toContain("a session waits on your answer in this topic");
  expect(topicOf(h, 9)).toBeUndefined();
  expect(h.where(question.id)).toBe("open");
  // A report's Ctrl+D on its own row still closes the card.
  const report = h.file(10, REPORT);
  h.app.loadCards();
  await on(h, "card:" + report.id, CTRL_D);
  expect(h.where(report.id)).toBe("resolved");
  expect(topicOf(h, 10)).toBeUndefined();
  // Inside a topic, words in the input: nothing is closed.
  await on(h, "thread:pane:7", ENTER + "unsent" + CTRL_D);
  expect(h.sink.text()).toContain("send or clear your words first");
  expect(topicOf(h, 7)).toBeUndefined();
  expect(h.app.view().open?.ui.editor.text).toBe("unsent");
  // Cleared, Ctrl+D closes it and you are back in the list.
  await h.keys(CTRL_C + CTRL_D);
  expect(topicOf(h, 7)?.closed_at).toBeString();
  expect(h.app.view().open).toBeNull();
  expect(rows(h)).not.toContain("Lake drawdown");
  expect(h.corgi.writes()).toEqual([]);
});

test("a closed topic comes back when one of its sessions comes to wait, not while it goes on waiting", async () => {
  const threads: LiveThread[] = [{ pane: 7, title: "Lake drawdown", status: "working" }, { pane: 8, title: "Weekly check-in", section: "ready" }];
  const h = harness({ threads });
  const store = new TopicStore(h.state);
  const lake = store.ensureFor(h.asker(7), "Lake drawdown");
  const weekly = store.ensureFor(h.asker(8), "Weekly check-in");
  await h.ready();
  await h.keys(ESC);
  await on(h, "thread:pane:8", CTRL_D);
  await on(h, FOLD_WORKING, ENTER);
  await on(h, "thread:pane:7", CTRL_D);
  expect(store.get(lake.id)?.closed_at).toBeString();
  expect(store.get(weekly.id)?.closed_at).toBeString();
  // Weekly goes on waiting; Lake finishes its turn.
  for (let i = 0; i < 3; i++) h.app.onWatch(h.watch(threads));
  expect(store.get(weekly.id)?.closed_at).toBeString();
  h.app.onWatch(h.watch([{ pane: 7, title: "Lake drawdown", section: "ready" }, threads[1]]));
  const back = store.get(lake.id)!;
  expect(back.closed_at).toBeUndefined();
  expect(back.reopened_at).toHaveLength(1);
  expect(store.get(weekly.id)?.closed_at).toBeString();
  await h.keys("");
  expect(rows(h)).toContain("Lake drawdown");
  expect(rows(h)).not.toContain("Weekly check-in");
});

test("a restart alone brings nothing back; Corgi's time of a change after the close does", async () => {
  const threads: LiveThread[] = [{ pane: 7, title: "Lake drawdown", section: "ready" }];
  const h = harness({ threads });
  await h.ready();
  await on(h, "thread:pane:7", CTRL_D);
  const closed = topicOf(h, 7)!;
  expect(closed.closed_at).toBeString();
  const again = harness({ threads, state: h.state });
  await again.ready();
  again.app.onWatch(again.watch());
  expect(topicOf(h, 7)).toEqual(closed);
  expect(rows(again)).not.toContain("Lake drawdown");
  // Corgi says the session's state changed before the close: still closed.
  const stamp = (ms: number) => {
    const list = JSON.parse(again.corgi.list);
    list.result.panes[0].agent.changed_at = ms * 1000;
    again.corgi.list = JSON.stringify(list);
  };
  const at = Date.parse(closed.closed_at!);
  stamp(at - 60_000);
  await again.ready();
  expect(topicOf(h, 7)?.closed_at).toBe(closed.closed_at);
  stamp(at + 1_000);
  await again.ready();
  expect(topicOf(h, 7)?.closed_at).toBeUndefined();
  expect(rows(again)).toContain("Lake drawdown");
});

test("writing to a closed topic brings it back", async () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const topic = store.ensureFor(h.asker(8), "Weekly check-in");
  const report = h.file(8, { ...REPORT, topic: topic.id });
  store.close(topic.id);
  await h.ready();
  await on(h, "thread:pane:8", ENTER);
  expect(h.app.view().open?.topic?.key).toBe("topic:" + topic.id);
  await h.keys("ESC please" + ENTER);
  expect(h.corgi.messages()).toHaveLength(1);
  h.corgi.held[0].resolve(ok());
  await settle();
  expect(store.get(topic.id)?.closed_at).toBeUndefined();
  expect(h.where(report.id)).toBe("open");
});

test("/reopen undoes the last close first: a topic, then still a card", async () => {
  const h = harness({ threads: FOUR });
  const report = h.file(10, REPORT);
  await h.ready();
  await h.keys(ESC);
  await on(h, "card:" + report.id, CTRL_D);
  expect(h.where(report.id)).toBe("resolved");
  await on(h, "thread:pane:7", CTRL_D);
  const closed = topicOf(h, 7)!;
  expect(closed.closed_at).toBeString();
  h.app.screen.select(null);
  await h.keys("/reopen" + ENTER);
  expect(topicOf(h, 7)?.closed_at).toBeUndefined();
  expect(topicOf(h, 7)?.reopened_at).toHaveLength(1);
  expect(h.where(report.id)).toBe("resolved");
  expect(rows(h)).toContain("Lake drawdown");
  await h.keys("/reopen" + ENTER);
  expect(h.where(report.id)).toBe("open");
  await h.keys("/reopen" + ENTER);
  expect(h.sink.text()).toContain("nothing to reopen");
  expect(h.corgi.writes()).toEqual([]);
});

// A session's own title is the session's text; a stored title is printed to agents by `mine` and `show`.
test("a stored title is one clean line, whoever wrote it and however it got there", async () => {
  const dirty = "Lake\x1b]52;c;SGVsbG8=\x07 drawdown\x1b[2J\nnow\x9b31m";
  const clean = "Lake drawdown now";
  const h = harness({ threads: [{ pane: 7, title: dirty, section: "ready", needs_input: true }] });
  const store = new TopicStore(h.state);
  // Made at a filing, from the session's own title.
  expect(store.ensureFor(h.asker(7), dirty).title).toBe(clean);
  const [topic] = store.all();
  // The automatic copy, and a name given through the store.
  expect(store.setAutoTitle(topic.id, dirty + " again").title).toBe(clean + " again");
  expect(store.rename(topic.id, "Mine\x1b[2J\tnow").title).toBe("Mine now");
  expect(() => store.rename(topic.id, "\x1b[2J\x07")).toThrow();
  expect(store.get(topic.id)?.title).toBe("Mine now");
  // A file written before titles were cleaned reads clean.
  const path = join(h.state, "topics", topic.id + ".json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), title: dirty, title_by: "auto" }));
  expect(store.get(topic.id)?.title).toBe(clean);
  // Ctrl+N then Enter with nothing typed keeps the title as shown, not the raw one.
  await h.ready();
  await h.keys(ESC);
  for (let i = 0; i < 10 && h.app.view().selected !== "thread:pane:7"; i++) await h.keys(DOWN);
  await h.keys("\x0e");
  await h.keys(ENTER);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  expect(stored).toMatchObject({ title: clean, title_by: "owner" });
});
