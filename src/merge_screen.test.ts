import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKSPACE, cleanAll, ENTER, ESC, harness, TAB } from "../test/indep_harness";
import { topicRows } from "./dispatch";
import { makeLaunchTopic } from "./spawn";
import { TopicStore } from "./topics";

afterEach(cleanAll);

test("merge from the open topic previews all cards, cancels on edit, then shows the combined history", async () => {
  const h = harness();
  const topics = new TopicStore(h.state);
  const a = topics.ensureFor(h.asker(99), "Old survey"), b = topics.ensureFor(h.asker(8), "Weekly check-in");
  const open = h.file(99, { topic: a.id }), closed = h.file(99, { topic: a.id });
  h.store.resolve(closed.id);
  topics.close(b.id);
  const bytes = () => [join(h.state, "open", open.id + ".json"), join(h.state, "resolved", closed.id + ".json")].map(p => readFileSync(p, "utf8"));
  const before = bytes();
  await h.ready();
  await h.keys(ESC);
  h.app.screen.select("topic:" + a.id);
  await h.keys(ENTER + "/merge CHECK-IN" + ENTER);
  expect(h.sink.text()).toContain('Enter again merges "Old survey" into "Weekly check-in": 1 session and 2 cards');
  expect(h.app.view().open?.ui.editor.text).toBe("/merge CHECK-IN");
  await h.keys("x" + BACKSPACE + ENTER);
  expect(topics.get(a.id)?.id).toBe(a.id);
  await h.keys(ENTER);
  expect(topics.get(a.id)?.id).toBe(b.id);
  expect(h.app.view().open?.topic?.key).toBe("topic:" + b.id);
  expect(h.sink.text()).toContain('"Old survey" merged in');
  expect(h.app.view().open?.topic?.history.some(l => "card" in l && l.card.id === closed.id)).toBe(true);
  expect(topicRows(h.app.context(), h.store.open()).byKey.get("topic:" + b.id)?.cards.map(c => c.id)).toEqual([open.id]);
  expect(bytes()).toEqual(before);
  h.app.loadCards();
  expect(bytes()).toEqual(before);
  expect(h.corgi.writes()).toEqual([]);
  expect(h.modelCalls).toEqual([]);
});

test("a list merge completes fileless topic names, Esc disarms it, and only the destination gets a file", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Lake", section: "ready" }, { pane: 8, title: "Weekly survey", section: "ready" }] });
  await h.ready();
  h.app.screen.select("thread:pane:7");
  await h.keys("/merge wee" + TAB + ENTER);
  expect(h.app.screen.bottom.text).toBe("/merge Weekly survey");
  expect(h.sink.text()).toContain("1 session and 0 cards");
  const topics = new TopicStore(h.state);
  expect(topics.all()).toEqual([]);
  await h.keys(ESC);
  await h.keys(ENTER);
  expect(topics.all()).toEqual([]);
  await h.keys(ENTER);
  expect(topics.all()).toHaveLength(1);
  expect(topics.all()[0].sessions.map(s => s.pane)).toEqual([8, 7]);
  expect(topics.filingTopic(h.asker(7))?.title).toBe("Weekly survey");
  expect(h.app.screen.bottom.text).toBe("");
  expect(h.corgi.writes()).toEqual([]);
});

test("moving in a card and from its row preserves the turn, original recipient and literal slash text", async () => {
  const h = harness();
  h.corgi.hold = false;
  const topics = new TopicStore(h.state);
  const a = topics.ensureFor(h.asker(7), "Lake drawdown"), b = topics.ensureFor(h.asker(8), "Weekly check-in");
  topics.close(b.id);
  topics.spawn(h.asker(99), "Other weekly check-in");
  const card = h.file(7, { topic: a.id, turn: "agent" });
  await h.ready();
  h.app.screen.openCard(card.id);
  await h.keys("/move check-in" + ENTER);
  expect(h.sink.text()).toContain('several topics match: "Weekly check-in", "Other weekly check-in"');
  await h.keys("\x15/move absent" + ENTER);
  expect(h.sink.text()).toContain("no topic matches");
  await h.keys("\x15/move WEEKly" + ENTER);
  expect(h.store.get(card.id)).toMatchObject({ topic: b.id, from: card.from, turn: "agent", messages: [{ from: "note", text: 'moved from "Lake drawdown"' }] });
  expect(topics.get(b.id)?.closed_at).toBeUndefined();
  await h.keys(ESC);
  h.app.screen.select("card:" + card.id);
  await h.keys("/move la" + TAB + ENTER);
  expect(h.store.get(card.id)?.topic).toBe(a.id);
  await h.keys("/move " + b.id + ENTER);
  expect(h.store.get(card.id)?.topic).toBe(b.id);
  expect(h.modelCalls).toEqual([]);
  expect(h.corgi.writes()).toEqual([]);
  h.app.screen.openCard(card.id);
  await h.keys("//move  literal words " + ENTER);
  expect(h.corgi.messages()[0]).toMatchObject({ args: ["message", "7", "--stdin"] });
  expect(h.corgi.messages()[0].stdin).toContain("/move  literal words ");
});

test("a dispatcher card refuses a move without calling the model or creating a target", async () => {
  const h = harness();
  const c = h.file(7, { origin: "owner", party: "dispatcher", from: null });
  await h.ready();
  h.app.screen.openCard(c.id);
  await h.keys("/move Weekly" + ENTER);
  expect(h.sink.text()).toContain("a card of yours to the dispatcher cannot be moved");
  expect(h.store.get(c.id)?.messages).toEqual([]);
  expect(new TopicStore(h.state).all()).toEqual([]);
  expect(h.modelCalls).toEqual([]);
  expect(h.corgi.writes()).toEqual([]);
});

test("an existing destination session leaves a moved card alone; a later launch through an old id can take it over", async () => {
  const h = harness();
  const topics = new TopicStore(h.state);
  const now = Date.now();
  const a = topics.spawn(h.asker(95), "East", {}, undefined, new Date(now - 5000));
  const b = topics.spawn(h.asker(8), "Survey", {}, undefined, new Date(now - 4000));
  const source = topics.spawn(h.asker(96), "West");
  const card = h.file(96, { topic: source.id });
  topics.merge(a.id, b.id, new Date(now - 2000));
  await h.ready();
  h.app.screen.openCard(card.id);
  await h.keys("/move " + a.id + ENTER);
  h.app.loadCards();
  expect(h.store.get(card.id)).toMatchObject({ topic: b.id, from: card.from });
  const continued = makeLaunchTopic(h.state, { agent: "claude", args: [], prompt: "", topic: {
    join: a.id, title: "East", from: {}, workspace: { id: 1, name: "main" }, cwd: "/w/main",
  } }, 7, new Date(Date.now() + 1000));
  expect(continued?.id).toBe(b.id);
  h.app.loadCards();
  expect(h.store.get(card.id)?.from?.session).toBe("s-7");
  expect(h.corgi.writes()).toEqual([]);
});
