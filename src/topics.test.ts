import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentCard, t7, t8 } from "../test/cards_fixture";
import { cleanup, tmpDir } from "../test/helpers";
import { askerOf, CardStore, normalize } from "./cards";
import { TopicStore, topicForCard, topicForThread } from "./topics";

const roots: string[] = [];
afterEach(() => { while (roots.length) cleanup(roots.pop()!); });
function store() {
  const root = tmpDir();
  roots.push(root);
  return new TopicStore(root);
}
const asker = askerOf(t7);

test("two filing processes waiting on the same lock get the same complete topic", async () => {
  const s = store();
  mkdirSync(s.dir);
  const lock = join(s.dir, ".lock");
  writeFileSync(lock, "");
  const code = `
    import { TopicStore } from "./src/topics";
    console.error("ready");
    console.log(new TopicStore(process.env.WHISTLE_STATE).ensureFor(${JSON.stringify(asker)}, "Lake").id);
  `;
  const spawn = () => Bun.spawn([process.execPath, "-e", code], {
    env: { PATH: process.env.PATH, HOME: s.state, WHISTLE_STATE: s.state, XDG_STATE_HOME: s.state },
    stdout: "pipe", stderr: "pipe",
  });
  const children = [spawn(), spawn()];
  try {
    await Promise.all(children.map(async child => {
      const reader = child.stderr.getReader();
      const ready = await reader.read();
      reader.releaseLock();
      expect(new TextDecoder().decode(ready.value).trim()).toBe("ready");
    }));
    unlinkSync(lock);
    const ids = await Promise.all(children.map(child => new Response(child.stdout).text()));
    expect(await Promise.all(children.map(c => c.exited))).toEqual([0, 0]);
    const [topic] = s.all();
    expect(ids.map(id => id.trim())).toEqual([topic.id, topic.id]);
    expect(readdirSync(s.dir)).toEqual([topic.id + ".json"]);
    expect(statSync(join(s.dir, topic.id + ".json")).mode & 0o777).toBe(0o600);
    expect(topic.sessions).toHaveLength(1);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all(children.map(c => c.exited));
  }
});

test("a live lock times out intact, a stale lock can be taken over", () => {
  const s = store();
  mkdirSync(s.dir);
  const lock = join(s.dir, ".lock");
  writeFileSync(lock, "");
  const start = performance.now();
  expect(s.filingId(asker)).toBeUndefined();
  const elapsed = performance.now() - start;
  expect(elapsed).toBeGreaterThan(1300);
  expect(elapsed).toBeLessThan(2500);
  expect(existsSync(lock)).toBe(true);
  const dead = new Date(Date.now() - 11000);
  utimesSync(lock, dead, dead);
  expect(s.ensureFor(asker, "Lake").title).toBe("Lake");
  expect(existsSync(lock)).toBe(false);
});

test("a closed topic reopens on filing and learns the rest of its session identity", () => {
  const s = store();
  const { id } = s.ensureFor({ ...asker, provider: null, session: null }, "Lake");
  s.close(id);
  expect(s.forAsker(asker)).toBeNull();
  const completed = { ...asker, headless: 11 };
  const topic = s.ensureFor(completed, "Other");
  expect(topic.id).toBe(id);
  expect(topic.closed_at).toBeUndefined();
  expect(topic.reopened_at).toHaveLength(1);
  expect(topic.sessions).toHaveLength(1);
  expect(topic.sessions[0]).toMatchObject(completed);
  expect(s.forAsker({ ...completed, pane: null })?.id).toBe(id);
});

test("leaving and rejoining records both memberships and preserves the owner’s title", () => {
  const s = store();
  const { id } = s.ensureFor(asker, "Lake");
  const other = askerOf(t8);
  s.join(id, other);
  s.leave(id, other);
  expect(s.forAsker(other)).toBeNull();
  s.join(id, other);
  expect(s.get(id)?.sessions.map(x => !!x.left)).toEqual([false, true, false]);
  expect(s.setAutoTitle(id, "Latest").title).toBe("Latest");
  s.rename(id, "Named");
  expect(s.setAutoTitle(id, "Stale").title).toBe("Named");
  expect(s.reopen(id).reopened_at).toBeUndefined();
  new CardStore(s.state).file(agentCard(t8));
  expect(() => s.close(id, [t8])).toThrow("waiting for an answer");
  expect(s.close(id, []).closed_at).toBeDefined();
  expect(s.reopen(id).reopened_at).toHaveLength(1);
});

test("readers skip missing and unreadable files, including malformed sessions", () => {
  const s = store();
  expect(s.all()).toEqual([]);
  expect(existsSync(s.dir)).toBe(false);
  const t = s.ensureFor(asker, "Lake");
  writeFileSync(join(s.dir, "broken.json"), "{");
  writeFileSync(join(s.dir, "partial.json"), JSON.stringify({ ...t, id: "partial", sessions: [null] }));
  expect(s.get("broken")).toBeNull();
  expect(s.get("../broken")).toBeNull();
  expect(s.all()).toEqual([t]);
});

test("placement prefers the file, then the asker's session history, then its old header", () => {
  const s = store();
  const lake = s.ensureFor(asker, "Lake");
  const other = s.ensureFor(askerOf(t8), "Other");
  const card = agentCard(t7, { topic: other.id });
  expect(topicForCard(card, s.all()).topic?.id).toBe(other.id);
  s.leave(lake.id, asker);
  expect(topicForCard({ ...card, topic: "missing" }, s.all()).topic?.id).toBe(lake.id);
  expect(topicForThread(t8, s.all()).topic?.id).toBe(other.id);
  expect(topicForThread(t7, s.all())).toEqual({ key: t7.key, title: t7.title });
  expect(topicForCard(card, [], [t7])).toEqual({ key: t7.key, title: t7.title });
  expect(topicForCard(card, [])).toEqual({ key: "claude:s-7", title: t7.title });
  expect(normalize(card)?.topic).toBe(other.id);
  for (const topic of [null, 42, "../elsewhere", ""]) expect(normalize({ ...card, topic })).not.toHaveProperty("topic");
});

test("the newest join wins when an asker without a session id could match two topics", () => {
  const s = store();
  const older = s.ensureFor(asker, "First", new Date("2026-12-01"));
  const newer = s.ensureFor({ ...asker, session: "next" }, "Next", new Date("2026-12-02"));
  const partial = { ...asker, session: null };
  expect(s.forAsker(partial)?.id).toBe(newer.id);
  s.close(newer.id);
  expect(s.ensureFor(partial, "Again").id).toBe(older.id);
});
