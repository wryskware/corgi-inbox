import { afterEach, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT_ENTER, cleanAll, click, CTRL_S, deferred, DOWN, ENTER, ESC, harness, ok, settle, TAB, UP, type Harness } from "../test/indep_harness";
import type { Card } from "./cards";
import { TopicStore } from "./topics";

afterEach(cleanAll);

async function clickLine(h: Harness, text: string) {
  const row = h.sink.row(text);
  expect(row).toBeGreaterThanOrEqual(0);
  await h.keys(click(5, row + 1));
}

test("a topic reads in order, with five recent entries, read-only conversations and a stable waiting selection", async () => {
  const h = harness({ rows: 65 });
  const topics = new TopicStore(h.state);
  const epoch = Date.parse("2026-12-08T09:00:00Z");
  const at = (n: number) => new Date(epoch + n * 60_000);
  const topic = topics.ensureFor(h.asker(7), "Lake", at(-1));
  topics.rename(topic.id, "Survey");
  for (let i = 0; i < 6; i++) {
    const c = h.file(7, { question: "Past question " + i, created: at(i).toISOString() });
    h.store.say(c.id, "literal **answer**", { reached: true });
    h.store.reply(c.id, { text: "Look at **north**" }, h.asker(7), at(i));
    if (i === 5) h.store.withdraw(c.id, at(i));
    else h.store.resolve(c.id, at(i));
  }
  topics.join(topic.id, h.asker(8), undefined, at(6));
  topics.leave(topic.id, h.asker(8), at(7));
  h.file(9, { question: "Unrelated card" });
  const chosen = h.file(7, { question: "What needs attention?" });
  const shipped = h.file(7, { question: "Already shipped", ships_unless: true });
  const path = join(h.state, "transcript.jsonl");
  writeFileSync(path, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Ready for **review**" }] } }));
  const list = JSON.parse(h.corgi.list);
  list.result.panes[0].agent.transcript = path;
  h.corgi.list = JSON.stringify(list);
  await h.ready();
  await h.keys(ESC);
  await clickLine(h, "Survey");
  const order = ["Survey", "3 earlier", "Past question 3", "Past question 4", "withdrawn", "Weekly check-in joined",
    "Weekly check-in left", "What needs attention?", "Already shipped", "its last message", "Ready for review", "> write to this topic"];
  const rows = order.map(text => h.sink.row(text));
  expect(rows.every((row, i) => row >= 0 && (!i || row > rows[i - 1]))).toBe(true);
  expect(h.sink.text()).not.toContain("Unrelated card");
  expect(h.sink.text()).not.toContain("Past question 2");
  expect(h.sink.text()).toContain("shipped B");
  expect(h.sink.text()).toContain("you: literal **answer**");
  expect(h.store.get(shipped.id)?.ships_unless).toBe(true);
  h.file(7, { question: "New urgent card", priority: "high" });
  h.app.loadCards();
  await h.keys(ENTER);
  expect(h.openId()).toBe(chosen.id);
  await h.keys(ESC);
  expect(h.app.view().open?.topic?.title).toBe("Survey");
  await clickLine(h, "3 earlier");
  expect(h.sink.text()).toContain("Past question 0");
  await h.keys(DOWN + ENTER);
  expect(h.sink.text()).toContain("Look at north");
  expect(h.sink.text()).toContain("the first way");
  expect(h.sink.text()).toContain("literal **answer**");
  const snapshot = h.store.archived();
  await h.keys(ENTER);
  expect(h.sink.text()).not.toContain("Look at north");
  await clickLine(h, "Past question 4");
  expect(h.sink.text()).toContain("Look at north");
  await clickLine(h, "Past question 4");
  expect(h.store.archived()).toEqual(snapshot);
  await clickLine(h, "Already shipped");
  expect(h.openId()).toBe(shipped.id);
  expect(h.store.get(shipped.id)?.ships_unless).toBe(false);
  await h.keys(ESC);
  expect(h.app.view().open?.topic?.title).toBe("Survey");
  expect(h.corgi.writes()).toEqual([]);
});

test("a sessionless header opens by keyboard, reads its cards, and its input proposes a thread on it with no model call", async () => {
  const h = harness();
  const topics = new TopicStore(h.state);
  const topic = topics.ensureFor(h.asker(99), "Old survey");
  const card = h.file(99, { question: "Read me" });
  await h.ready();
  expect(h.openId()).toBe(card.id);
  await h.keys(ESC + UP + ENTER);
  expect(h.app.view().open?.topic?.key).toBe("topic:" + topic.id);
  expect(h.sink.text()).toContain("no agent is on this topic");
  expect(h.sink.text()).toContain("Enter proposes a new thread on this topic");
  await h.keys("ignore this");
  expect(h.app.view().open?.ui.editor.text).toBe("ignore this");
  // Ctrl+S proposes a new thread on the topic, on a card of yours; Esc comes back with the words kept.
  await h.keys(CTRL_S);
  expect(h.app.view().open?.card?.party).toBe("dispatcher");
  expect(h.sink.text()).toContain("Start a thread on Old survey");
  expect(h.modelCalls).toEqual([]);
  await h.keys(ESC);
  expect(h.app.view().open?.topic?.key).toBe("topic:" + topic.id);
  expect(h.app.view().open?.ui.editor.text).toBe("ignore this");
  await h.keys("\x03" + TAB);
  expect(h.app.view().open?.ui.editor.text).toBe("");
  await h.keys(ENTER);
  expect(h.openId()).toBe(card.id);
  await h.keys(ESC + ESC);
  await clickLine(h, "Read me");
  expect(h.openId()).toBe(card.id);
  await h.keys(ESC);
  expect(h.app.view().open).toBeNull();
  expect(h.corgi.writes()).toEqual([]);
  expect(h.modelCalls).toEqual([]);
});

for (const [name, key] of [["Enter", ENTER], ["Alt+Enter", ALT_ENTER], ["Ctrl+S", CTRL_S]]) {
  test(name + " sends once to the lead and files the new card on its topic", async () => {
    const h = harness();
    const topics = new TopicStore(h.state);
    const topic = topics.ensureFor(h.asker(7), "Survey");
    topics.join(topic.id, h.asker(8));
    h.file(7);
    h.file(8);
    await h.ready();
    await h.keys(ESC);
    await clickLine(h, "Weekly check-in");
    expect(h.sink.text()).toContain("2 sessions");
    expect(h.sink.text()).toContain("goes to Weekly check-in");
    await h.keys("  keep the spacing " + key + key);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args).toContain("8");
    h.corgi.held[0].resolve(ok());
    await settle();
    const cards = [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ topic: topic.id, question: "  keep the spacing ", from: { pane: 8 },
      messages: [{ text: "  keep the spacing ", reached: true, wants_reply: key !== ENTER }] });
    expect(h.where(cards[0].id)).toBe(key === ENTER ? "resolved" : "open");
    if (key !== ENTER) expect(h.openId()).toBe(cards[0].id);
  });
}

test("fileless sessions have old history and separate drafts, and an empty visit leaves no files", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake", section: "ready" }, { pane: 8, title: "Hill", section: "ready" }] });
  const old = h.file(7, { question: "Before topic files" });
  h.store.resolve(old.id);
  await h.ready();
  await clickLine(h, "Lake");
  expect(h.sink.text()).toContain("Before topic files");
  await h.keys("kept words" + ESC);
  await clickLine(h, "Hill");
  expect(h.sink.text()).not.toContain("Before topic files");
  expect(h.app.view().open?.ui.editor.text).toBe("");
  const empty = h.app.screen.openKey!;
  await h.keys(ESC);
  expect(h.app.screen.hasUi(empty)).toBe(false);
  await clickLine(h, "Lake");
  expect(h.app.view().open?.ui.editor.text).toBe("kept words");
  expect(existsSync(join(h.state, "topics"))).toBe(false);
  expect(h.store.open()).toEqual([]);
  const topic = new TopicStore(h.state).ensureFor(h.asker(7), "Lake");
  h.file(7, { topic: topic.id });
  h.app.loadCards();
  await h.keys(ESC);
  await clickLine(h, "Lake");
  expect(h.app.view().open?.topic?.key).toBe("topic:" + topic.id);
  expect(h.app.view().open?.ui.editor.text).toBe("kept words");
  expect(h.corgi.writes()).toEqual([]);
});

test("only the latest read of this opening can show its history, and draws never read the archive", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake", section: "ready" }] });
  const old = h.file(7, { question: "Current archive" });
  h.store.resolve(old.id);
  const reads: ReturnType<typeof deferred<Card[]>>[] = [];
  h.app.d.readArchived = () => {
    const d = deferred<Card[]>();
    reads.push(d);
    return d.promise;
  };
  await h.ready();
  await clickLine(h, "Lake");
  await h.keys(ESC);
  await clickLine(h, "Lake");
  h.app.loadCards();
  h.app.draw();
  h.app.draw();
  expect(reads).toHaveLength(3);
  reads[2].resolve(h.store.archived());
  await settle();
  expect(h.sink.text()).toContain("Current archive");
  for (const d of [reads[1], reads[0]]) {
    d.resolve([{ ...old, question: "Stale archive" }]);
    await settle();
    expect(h.sink.text()).not.toContain("Stale archive");
    expect(h.sink.text()).toContain("Current archive");
  }
});

test("a tall topic opens at the input, scrolls by page and wheel, and follows the selected card", async () => {
  const h = harness({ columns: 48, rows: 20, threads: [{ pane: 7, title: "Lake" }] });
  for (let i = 0; i < 16; i++) h.file(7, { question: "Gauge " + i + " 水".repeat(30) });
  await h.ready();
  await h.keys(ESC + UP + ENTER);
  expect(h.app.view().open?.topic?.title).toBe("Lake");
  expect(h.sink.text()).toContain("> write to this topic");
  expect(h.sink.lines.every(l => Bun.stringWidth(l) <= h.columns)).toBe(true);
  await h.keys("\x1b[5~");
  expect(h.sink.text()).toContain("Gauge");
  const scrolled = h.app.view().open!.ui.scroll;
  const y = h.sink.row("Gauge") + 1;
  await h.keys(`\x1b[<65;5;${y}M`);
  expect(h.app.view().open!.ui.scroll).toBeLessThan(scrolled);
  await h.keys(DOWN);
  expect(h.sink.text()).toContain("Gauge 1 ");
  await h.keys("\x1b[6~".repeat(3));
  expect(h.sink.text()).toContain("> write to this topic");
});
