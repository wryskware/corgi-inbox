import { afterEach, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, harness, PRESETS } from "../test/indep_harness";
import { topicCommand } from "./topic_cmd";
import { resolveProposal } from "./proposals";
import { resolveTopic, topicForCard, TopicStore } from "./topics";

afterEach(cleanAll);
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));

test("a target-first interrupted merge finishes with the original timestamp and no second target write", () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const a = store.spawn(h.asker(7), "First", {}, PRESETS.presets[1], at(1));
  const b = store.spawn(h.asker(8), "Second", { card: "parent" }, undefined, at(0));
  store.leave(a.id, h.asker(7), at(2));
  store.close(b.id, [], at(3));
  const file = (id: string) => join(store.dir, id + ".json");
  const original = readFileSync(file(a.id), "utf8");
  const merged = store.merge(a.id, b.id, at(4));
  expect(merged.sessions).toEqual([b.sessions[0], { ...a.sessions[0], left: at(2).toISOString() }]);
  expect(merged.from).toEqual(b.from);
  expect(merged.reopened_at).toEqual([at(4).toISOString()]);
  // Reproduce exactly the files left by a crash between the two renames.
  writeFileSync(file(a.id), original);
  const targetBytes = readFileSync(file(b.id), "utf8");
  const targetInode = statSync(file(b.id)).ino;
  store.merge(a.id, b.id, at(5));
  expect(statSync(file(b.id)).ino).toBe(targetInode);
  expect(readFileSync(file(b.id), "utf8")).toBe(targetBytes);
  expect(h.readJson("topics", a.id)).toMatchObject({
    merged_into: b.id, merged_at: at(4).toISOString(), closed_at: at(4).toISOString(), sessions: JSON.parse(original).sessions,
  });
  expect(store.all().map(t => t.id)).toEqual([b.id]);
  expect(() => store.merge(a.id, b.id)).toThrow(/already.*merged/);
  expect(() => store.merge(b.id, a.id)).toThrow(/already.*merged/);
  expect(() => store.merge(b.id, b.id)).toThrow(/itself/);
});

test("the same membership is copied once, while a later stay by the same session is preserved", () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const a = store.spawn(h.asker(7), "East", {}, undefined, at(0));
  store.leave(a.id, h.asker(7), at(1));
  const b = store.spawn(h.asker(7), "Survey", {}, undefined, at(0));
  store.leave(b.id, h.asker(7), at(1));
  store.join(b.id, h.asker(7), undefined, at(2));
  expect(store.merge(a.id, b.id, at(3)).sessions).toEqual([
    { ...a.sessions[0], left: at(1).toISOString() }, { ...a.sessions[0], joined: at(2).toISOString() },
  ]);
});

test("two merges resolve historical ids in files, snapshots, filings, proposals and the topic command", async () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const [a, b, c] = ["East", "West", "Survey"].map((title, i) => store.spawn(h.asker(7 + i), title, {}, undefined, at(i)));
  const card = h.file(7, { topic: a.id });
  const old = h.file(8, { topic: b.id });
  h.store.resolve(old.id);
  store.merge(a.id, b.id, at(3));
  store.merge(b.id, c.id, at(4));
  expect(store.get(a.id)?.merged).toEqual([
    { id: a.id, title: "East", at: at(3).toISOString() }, { id: b.id, title: "West", at: at(4).toISOString() },
  ]);
  expect(store.filingId(h.asker(7))).toBe(c.id);
  expect(topicForCard(card, store.all()).topic?.id).toBe(c.id);
  expect(resolveProposal({ kind: "forward", title: "East", topic: a.id, thread: "pane:7", text: "  words", verbatim: true, reason: "" }, store.all()))
    .toMatchObject({ topic: c.id, title: "Survey", text: "  words" });
  let out = "";
  await topicCommand([a.id, "--json"], { store: h.store, corgi: h.corgi, env: {}, cwd: "/w", out: s => { out += s; }, err: s => { throw Error(s); } }, async () => h.asker(7), Date.now());
  expect(JSON.parse(out)).toMatchObject({ topic: { id: c.id }, open: [{ id: card.id }], history: [{ card: { id: old.id } }] });
  store.close(c.id);
  expect(store.filingId(h.asker(8))).toBe(c.id);
  expect(store.get(c.id)?.closed_at).toBeUndefined();
  expect(h.readJson("topics", a.id).closed_at).toBe(at(3).toISOString());
});

test("a corrupt link cycle stops in the store and in a snapshot", () => {
  const h = harness();
  const store = new TopicStore(h.state);
  const a = store.ensureFor(h.asker(7), "East"), b = store.ensureFor(h.asker(8), "West");
  a.merged_into = b.id;
  b.merged_into = a.id;
  for (const t of [a, b]) writeFileSync(join(store.dir, t.id + ".json"), JSON.stringify(t));
  expect(store.get(a.id)).toBeNull();
  expect(resolveTopic(a.id, [a, b])).toBeUndefined();
  expect(store.all()).toEqual([]);
});
