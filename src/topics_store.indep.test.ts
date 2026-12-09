// Independent tests of topic files and grouping by topic (TOPICS-STORE, package 1 of
// docs/design/PLAN-topics.md; docs/reference.md "Topics" and "State folder").
// Expectations come from the plan and the brief's requirements, not from the code:
// - a filing (`ask`, `report`) never fails and never waits long because of topics: an
//   unwritable `topics`, a fresh lock held by someone else, or junk beside the topic files
//   still file a whole card, at most without a topic;
// - a session's first filing makes one topic file; later filings from it carry the same id;
//   another session gets another topic; the title starts as the asker's title, else the last
//   folder name of its cwd; a session is its provider and session id, the pane only a way to
//   reach it; a closed topic opens again when one of its sessions files;
// - one topic per session when several processes race; a lock older than 10 seconds is dead;
//   no lock is left behind; nothing in `topics/` is moved or deleted, and a reader never sees
//   a partial file;
// - placement: the card's own `topic` when that file exists, else the topic with a session
//   matching who asked (one that has left included), else a group made up for who asked;
// - the queue groups by topic; the header's title follows the lead live session while the
//   title is automatic, and is the stored title when no session is live or the owner named it;
// - an open card always shows, whatever its topic's state;
// - old state keeps working: no topics gives exactly the pre-topics queue (src/queue.ts at
//   d12b06f, kept in test/fixtures/queue_before_topics.ts);
// - the tab gives cards it sends or hands over the thread's topic, stores a changed automatic
//   title on reload, never an owner's, and still sends when topics cannot be written;
// - `show` and `mine` name the card's topic title.
// Filings go through `runCardCommand` with a stub `corgi list`; races and readers use real
// child processes (test/topic_child.ts) whose HOME, XDG_STATE_HOME and WHISTLE_STATE all
// point into the test's temporary folder. The tab is test/indep_harness.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cleanAll, ENTER, harness, idFor, proposal, settle, until } from "../test/indep_harness";
import { cleanup, thread, tmpDir } from "../test/helpers";
import { agentCard, ownerCard, t10, t7, t8, t9 } from "../test/cards_fixture";
import { buildQueue as buildQueueBefore } from "../test/fixtures/queue_before_topics";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, type Asker, type Card } from "./cards";
import type { CorgiRunner, RunResult } from "./corgi";
import { SORTS, type CardView } from "./order";
import { buildQueue, type QueueInput } from "./queue";
import type { Thread } from "./threads";
import { TopicStore, topicForCard, type Topic } from "./topics";

const ROOT = resolve(import.meta.dir, "..");
const CHILD = join(ROOT, "test", "topic_child.ts");

const made: string[] = [];
afterEach(() => {
  cleanAll();
  while (made.length) {
    const d = made.pop()!;
    // A test that made a folder read-only gives it back before removing it.
    try { chmodSync(join(d, "topics"), 0o700); } catch {}
    cleanup(d);
  }
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

const T0 = new Date("2026-12-09T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

// ---- the command line, with a stub `corgi list` ----

interface Pane { session: string | null; name?: string }
/** Corgi's list, changeable during a test: pane → the session running there and its name. */
function corgiWith(panes: Record<number, Pane>): CorgiRunner & { panes: Record<number, Pane> } {
  const c = {
    panes,
    run: async (): Promise<RunResult> => ({
      code: 0,
      stderr: "",
      stdout: JSON.stringify({
        ok: true,
        result: {
          panes: Object.entries(c.panes).map(([id, p]) => ({
            id: Number(id), tab: Number(id), workspace: 1, cwd: "/w",
            agent: { provider: "claude", session: p.session, ...(p.name ? { name: p.name } : {}) },
          })),
          workspaces: [{ id: 1, name: "main", cwd: "/w" }],
          headless_sessions: [],
        },
        viewers: [],
      }),
    }),
  };
  return c;
}

const ASK = ["--kind", "direction", "--question", "Round per line or once at the end?", "--option", "A: per line", "--option", "B: once", "--pick", "B", "--why", "fewer cents lost"];

function cli(state: string, corgi: CorgiRunner | null) {
  const store = new CardStore(state);
  return async (pane: number, cmd: string, argv: string[], o: { now?: Date; cwd?: string } = {}) => {
    let out = "",
      err = "";
    const io: CliIO = {
      env: { CORGI_PANE: String(pane) },
      cwd: o.cwd ?? "/w/checkout",
      corgi,
      store,
      out: s => (out += s),
      err: s => (err += s),
      now: () => o.now ?? T0,
    };
    const code = await runCardCommand(cmd, argv, io);
    return { code, out, err, id: out.trim() };
  };
}

const topicNames = (state: string) => {
  const d = join(state, "topics");
  return existsSync(d) ? readdirSync(d).filter(n => n.endsWith(".json") && !n.startsWith(".")).sort() : [];
};
const rawTopic = (state: string, id: string): Topic => JSON.parse(readFileSync(join(state, "topics", `${id}.json`), "utf8"));
const rawCard = (state: string, id: string): Card => JSON.parse(readFileSync(join(state, "open", `${id}.json`), "utf8"));

const asker = (over: Partial<Asker> = {}): Asker => ({
  pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w/lake", title: "Lake drawdown", ...over,
});

// ---- child processes ----

function spawnChild(state: string, args: string[]) {
  const home = join(state, "child-home");
  mkdirSync(home, { recursive: true });
  const p = Bun.spawn([process.execPath, CHILD, ...args], {
    cwd: ROOT,
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, XDG_STATE_HOME: join(home, "xdg-state"), WHISTLE_STATE: state },
    stdout: "pipe",
    stderr: "pipe",
  });
  const killer = setTimeout(() => p.kill(9), 9_000);
  const done = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]).then(([out, err, code]) => {
    clearTimeout(killer);
    return { out: out.trim(), err, code };
  });
  return { p, done };
}

// =====================================================================================

describe("a filing never fails or waits long because of topics (R1)", () => {
  test("a plain file where the topics folder should be: ask and report still file whole cards, without a topic, and the file is left alone", async () => {
    const state = dir();
    writeFileSync(join(state, "topics"), "not a folder\n");
    const run = cli(state, corgiWith({ 7: { session: "s-7", name: "Lake drawdown" } }));
    const asked = await run(7, "ask", ASK);
    const reported = await run(7, "report", ["The checkout tests pass again."]);
    for (const r of [asked, reported]) {
      expect(r.code).toBe(0);
      expect(r.err).toBe("");
      expect(r.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]+$/);
      expect(rawCard(state, r.id)).not.toHaveProperty("topic");
    }
    expect(rawCard(state, asked.id)).toMatchObject({ question: "Round per line or once at the end?", kind: "direction", from: { pane: 7, session: "s-7" } });
    expect(rawCard(state, reported.id)).toMatchObject({ question: "The checkout tests pass again.", kind: "report" });
    expect(readFileSync(join(state, "topics"), "utf8")).toBe("not a folder\n");
  });

  test.skipIf(process.getuid?.() === 0)("a topics folder that cannot be written: the card is filed without a topic", async () => {
    const state = dir();
    mkdirSync(join(state, "topics"));
    chmodSync(join(state, "topics"), 0o500);
    const r = await cli(state, corgiWith({ 7: { session: "s-7" } }))(7, "ask", ASK);
    expect(r.code).toBe(0);
    expect(rawCard(state, r.id)).not.toHaveProperty("topic");
    expect(rawCard(state, r.id).question).toBe("Round per line or once at the end?");
  });

  test("a fresh lock held by someone else: ask and report each file without a topic within a few seconds, and the other's lock is not taken", async () => {
    const state = dir();
    mkdirSync(join(state, "topics"));
    const lock = join(state, "topics", ".lock");
    writeFileSync(lock, "someone else\n");
    const run = cli(state, corgiWith({ 7: { session: "s-7" } }));
    for (const [cmd, args] of [["ask", ASK], ["report", ["done"]]] as const) {
      const started = performance.now();
      const r = await run(7, cmd, [...args]);
      const took = performance.now() - started;
      expect(r.code).toBe(0);
      expect(took).toBeLessThan(4_000); // "a few seconds": the plan's lock is short and a filing never waits on it
      expect(rawCard(state, r.id)).not.toHaveProperty("topic");
    }
    expect(new CardStore(state).open()).toHaveLength(2);
    // A lock younger than 10 seconds is alive: a filing that could not get it leaves it, and makes no topic.
    expect(readFileSync(lock, "utf8")).toBe("someone else\n");
    expect(topicNames(state)).toEqual([]);
  }, 10_000);

  test("junk beside the topic files (a broken file, a folder named like one) does not stop a filing, which still gets a topic; the junk stays", async () => {
    const state = dir();
    mkdirSync(join(state, "topics"));
    writeFileSync(join(state, "topics", "20261201-broke.json"), "{\"id\": \"20261201-br");
    mkdirSync(join(state, "topics", "20261202-dirxx.json"));
    const r = await cli(state, corgiWith({ 7: { session: "s-7", name: "Lake drawdown" } }))(7, "ask", ASK);
    expect(r.code).toBe(0);
    const topic = rawCard(state, r.id).topic;
    expect(topic).toBeDefined();
    expect(rawTopic(state, topic!).title).toBe("Lake drawdown");
    expect(readFileSync(join(state, "topics", "20261201-broke.json"), "utf8")).toBe("{\"id\": \"20261201-br");
    expect(existsSync(join(state, "topics", "20261202-dirxx.json"))).toBe(true);
  });
});

describe("a card gets its session's topic when it is filed (R2, R4, R5, R13)", () => {
  test("the first filing makes one topic; the next from the same session reuses it; another session gets another", async () => {
    const state = dir();
    const run = cli(state, corgiWith({ 7: { session: "s-7", name: "Lake drawdown" }, 8: { session: "s-8", name: "Weekly check-in" } }));
    expect(topicNames(state)).toEqual([]);

    const first = await run(7, "ask", ASK, { now: T0 });
    const id = rawCard(state, first.id).topic!;
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
    expect(topicNames(state)).toEqual([`${id}.json`]);
    const topic = rawTopic(state, id);
    expect(topic).toMatchObject({ id, title: "Lake drawdown", title_by: "auto", created: T0.toISOString() });
    expect(topic.closed_at).toBeUndefined();
    expect(topic.sessions).toHaveLength(1);
    expect(topic.sessions[0]).toMatchObject({ provider: "claude", session: "s-7", pane: 7, joined: T0.toISOString() });
    expect(topic.sessions[0].left).toBeUndefined();

    const second = await run(7, "report", ["Both fixes are on cart-fix."], { now: at(5) });
    expect(rawCard(state, second.id).topic).toBe(id);
    expect(topicNames(state)).toEqual([`${id}.json`]);
    expect(rawTopic(state, id).sessions).toHaveLength(1);

    const other = await run(8, "ask", ASK, { now: at(6) });
    const otherId = rawCard(state, other.id).topic!;
    expect(otherId).toBeDefined();
    expect(otherId).not.toBe(id);
    expect(topicNames(state)).toEqual([`${id}.json`, `${otherId}.json`].sort());
    expect(rawTopic(state, otherId)).toMatchObject({ title: "Weekly check-in", sessions: [{ session: "s-8", pane: 8 }] });
  });

  test("with no title of its own, a topic is named after the last folder of the asker's cwd", async () => {
    const state = dir();
    const r = await cli(state, corgiWith({ 9: { session: "s-9" } }))(9, "report", ["started"], { cwd: "/work/clients/storefront" });
    expect(rawTopic(state, rawCard(state, r.id).topic!).title).toBe("storefront");
  });

  test("a new conversation in a pane an older session used gets its own topic; the old topic is untouched", async () => {
    const state = dir();
    const corgi = corgiWith({ 7: { session: "s-old", name: "Lake drawdown" } });
    const run = cli(state, corgi);
    const old = rawCard(state, (await run(7, "ask", ASK, { now: T0 })).id).topic!;
    const before = readFileSync(join(state, "topics", `${old}.json`), "utf8");
    corgi.panes[7] = { session: "s-new", name: "Checkout rounding" };
    const fresh = rawCard(state, (await run(7, "ask", ASK, { now: at(30) })).id).topic!;
    expect(fresh).not.toBe(old);
    expect(rawTopic(state, fresh)).toMatchObject({ title: "Checkout rounding", sessions: [{ session: "s-new", pane: 7 }] });
    expect(readFileSync(join(state, "topics", `${old}.json`), "utf8")).toBe(before);

    // The same conversation reached through another pane is still the same session.
    corgi.panes[12] = { session: "s-new", name: "Checkout rounding" };
    delete corgi.panes[7];
    const moved = rawCard(state, (await run(12, "report", ["resumed elsewhere"], { now: at(40) })).id).topic;
    expect(moved).toBe(fresh);
    expect(topicNames(state)).toHaveLength(2);
  });

  test("a session first seen by its pane alone keeps its topic once its session id is known, and the stored session is completed", async () => {
    const state = dir();
    // Corgi cannot be asked: only the pane is known.
    const blind = await cli(state, null)(7, "ask", ASK, { now: T0 });
    const id = rawCard(state, blind.id).topic!;
    expect(rawTopic(state, id).sessions[0]).toMatchObject({ pane: 7, session: null });

    const corgi = corgiWith({ 7: { session: "s-7", name: "Lake drawdown" } });
    const seen = await cli(state, corgi)(7, "report", ["now with an id"], { now: at(1) });
    expect(rawCard(state, seen.id).topic).toBe(id);
    expect(topicNames(state)).toEqual([`${id}.json`]);
    expect(rawTopic(state, id).sessions).toHaveLength(1);
    expect(rawTopic(state, id).sessions[0]).toMatchObject({ pane: 7, session: "s-7", provider: "claude" });

    // Now that the session is known, a later conversation in that pane is another session.
    corgi.panes[7] = { session: "s-later" };
    const later = await cli(state, corgi)(7, "report", ["a new conversation"], { now: at(2) });
    expect(rawCard(state, later.id).topic).not.toBe(id);
  });

  test("a closed topic opens again when one of its sessions files: closed_at goes and the time is kept in reopened_at", async () => {
    const state = dir();
    const run = cli(state, corgiWith({ 7: { session: "s-7", name: "Lake drawdown" } }));
    const id = rawCard(state, (await run(7, "ask", ASK, { now: T0 })).id).topic!;
    new TopicStore(state).close(id, [], at(10));
    expect(rawTopic(state, id).closed_at).toBe(at(10).toISOString());

    const again = await run(7, "report", ["back on it"], { now: at(20) });
    expect(rawCard(state, again.id).topic).toBe(id);
    expect(topicNames(state)).toEqual([`${id}.json`]);
    const t = rawTopic(state, id);
    expect(t.closed_at).toBeUndefined();
    expect(t.reopened_at).toEqual([at(20).toISOString()]);
  });

  test("show and mine name the card's own topic by its current title", async () => {
    const state = dir();
    const run = cli(state, corgiWith({ 7: { session: "s-7", name: "Lake drawdown" }, 8: { session: "s-8", name: "Weekly check-in" } }));
    const mine = await run(7, "ask", ASK);
    const theirs = await run(8, "report", ["fog report"]);
    const topics = new TopicStore(state);
    topics.rename(rawCard(state, mine.id).topic!, "Checkout rounding");

    const shown = await run(7, "show", [mine.id]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("Checkout rounding");
    const listed = await run(7, "mine", []);
    expect(listed.out).toContain(mine.id);
    expect(listed.out).toContain("Checkout rounding");
    // Another thread's card names its own topic, not the caller's.
    const other = await run(7, "show", [theirs.id]);
    expect(other.out).toContain("Weekly check-in");
    expect(other.out).not.toContain("Checkout rounding");
  });
});

describe("the lock: one topic per session, and no lock left behind (R3)", () => {
  test("eight processes that ensure a topic for one session at the same moment make one file and all get its id", async () => {
    const state = dir();
    const start = Date.now() + 1_500; // every child is up by then, so they all try at once
    const who = JSON.stringify(asker());
    const kids = Array.from({ length: 8 }, () => spawnChild(state, ["ensure", String(start), who]));
    const results = await Promise.all(kids.map(k => k.done));
    for (const r of results) expect(r).toMatchObject({ code: 0, err: "" });
    const ids = new Set(results.map(r => r.out));
    expect(ids.size).toBe(1);
    const [id] = ids;
    expect(topicNames(state)).toEqual([`${id}.json`]);
    expect(rawTopic(state, id).sessions).toHaveLength(1);
    expect(existsSync(join(state, "topics", ".lock"))).toBe(false);
  }, 10_000);

  test("eight processes that find the same dead lock at the same moment still make one file", async () => {
    const state = dir();
    mkdirSync(join(state, "topics"));
    const lock = join(state, "topics", ".lock");
    writeFileSync(lock, "a writer that died\n");
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(lock, old, old);
    const start = Date.now() + 1_500;
    const who = JSON.stringify(asker());
    const results = await Promise.all(Array.from({ length: 8 }, () => spawnChild(state, ["ensure", String(start), who]).done));
    for (const r of results) expect(r).toMatchObject({ code: 0, err: "" });
    expect(new Set(results.map(r => r.out)).size).toBe(1);
    expect(topicNames(state)).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  }, 10_000);

  test("a lock older than 10 seconds is taken as dead: the change goes through at once and no lock is left", () => {
    const state = dir();
    mkdirSync(join(state, "topics"));
    const lock = join(state, "topics", ".lock");
    writeFileSync(lock, "a writer that died\n");
    const old = (Date.now() - 11_000) / 1000;
    utimesSync(lock, old, old);
    const started = performance.now();
    const t = new TopicStore(state).ensureFor(asker(), "Lake drawdown", T0);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(topicNames(state)).toEqual([`${t.id}.json`]);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("nothing in topics/ is moved or deleted, and a topic file is always whole (R7)", () => {
  test("make, join, leave, rename, automatic title, close, reopen and a reopening filing only ever add files, each whole, with no lock left", () => {
    const state = dir();
    const store = new TopicStore(state);
    const a7 = asker(), a8 = asker({ pane: 8, session: "s-8", title: "Weekly check-in" }), a9 = asker({ pane: 9, session: "s-9", title: "Rig export" });
    let ids: string[] = [];
    let seen: string[] = [];
    const step = (what: string, f: () => unknown) => {
      f();
      const now = topicNames(state);
      for (const n of seen) expect(now, `after ${what}`).toContain(n);
      for (const n of now) expect(rawTopic(state, n.slice(0, -5)).id, `after ${what}`).toBe(n.slice(0, -5));
      expect(existsSync(join(store.dir, ".lock")), `a lock after ${what}`).toBe(false);
      seen = now;
    };
    step("make", () => ids.push(store.ensureFor(a7, "Lake drawdown", T0).id));
    step("make another", () => ids.push(store.ensureFor(a8, "Weekly check-in", at(1)).id));
    const [A, B] = ids;
    step("join", () => store.join(A, a9, undefined, at(2)));
    step("leave", () => store.leave(A, a9, at(3)));
    step("rename", () => store.rename(A, "Checkout rounding"));
    step("automatic title", () => store.setAutoTitle(B, "Weekly sync"));
    step("close", () => store.close(A, [], at(4)));
    step("a filing that reopens", () => store.ensureFor(a7, "Lake drawdown", at(5)));
    step("close the other", () => store.close(B, [], at(6)));
    step("reopen", () => store.reopen(B, at(7)));
    expect(seen).toEqual([`${A}.json`, `${B}.json`].sort());
    // The session that left is still in its topic's history.
    expect(rawTopic(state, A).sessions.find(s => s.session === "s-9")).toMatchObject({ left: at(3).toISOString() });
  });

  test("a reader in the middle of many writes from another process always reads whole JSON", async () => {
    const state = dir();
    const id = new TopicStore(state).ensureFor(asker(), "start", T0).id;
    const path = join(state, "topics", `${id}.json`);
    const marker = join(state, "churn-done");
    const child = spawnChild(state, ["churn", id, "150", "200000", marker]);
    const titles = new Set<string>();
    let reads = 0;
    const bad: string[] = [];
    const end = performance.now() + 8_000;
    // Reads until the writer says it is done (bounded by the clock, independent of it).
    while (!existsSync(marker) && performance.now() < end) {
      let text = "";
      try {
        text = readFileSync(path, "utf8");
        const t = JSON.parse(text) as Topic;
        if (t.id !== id) bad.push(`id ${t.id}`);
        titles.add(t.title.slice(0, 4));
      } catch (e) {
        bad.push(`${(e as Error).message.slice(0, 80)} (${text.length} bytes)`);
      }
      reads++;
    }
    const r = await child.done;
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(bad.slice(0, 5)).toEqual([]);
    expect(titles.size).toBeGreaterThan(1); // the reads did overlap the writes
    expect(rawTopic(state, id).title.startsWith("149 ")).toBe(true);
    expect(topicNames(state)).toEqual([`${id}.json`]);
    expect(reads).toBeGreaterThan(0);
  }, 10_000);
});

describe("titles (R6)", () => {
  test("an automatic title follows setAutoTitle; after a rename it is the owner's and setAutoTitle changes nothing", () => {
    const store = new TopicStore(dir());
    const { id } = store.ensureFor(asker(), "Lake drawdown", T0);
    expect(store.setAutoTitle(id, "Lake drawdown, phase 2").title).toBe("Lake drawdown, phase 2");
    expect(store.get(id)).toMatchObject({ title: "Lake drawdown, phase 2", title_by: "auto" });
    store.rename(id, "Gauge calibration");
    expect(store.get(id)).toMatchObject({ title: "Gauge calibration", title_by: "owner" });
    store.setAutoTitle(id, "Something an agent said");
    expect(store.get(id)).toMatchObject({ title: "Gauge calibration", title_by: "owner" });
  });

  test("the tab stores the lead live session's own title when it reloads its cards, and never overwrites the owner's", async () => {
    const h = harness({ now: () => T0.getTime() });
    const topics = new TopicStore(h.state);
    const { id } = topics.ensureFor({ ...h.asker(7), title: "An older name" }, "An older name", T0);
    h.file(7, { topic: id });
    await h.ready();
    h.app.loadCards(); // the reload, now that the threads are known
    expect(topics.get(id)).toMatchObject({ title: "Lake drawdown", title_by: "auto" });
    expect(h.app.queue().entries.find(e => e.t === "group")).toMatchObject({ title: "Lake drawdown" });

    topics.rename(id, "Gauge calibration");
    h.app.loadCards();
    h.app.onWatch(h.watch());
    h.app.loadCards();
    expect(topics.get(id)).toMatchObject({ title: "Gauge calibration", title_by: "owner" });
    expect(h.app.queue().entries.find(e => e.t === "group")).toMatchObject({ title: "Gauge calibration" });
  });
});

// ---- the queue, as a pure function ----

const queueInput = (over: Partial<QueueInput>): QueueInput => ({
  cards: [],
  threads: [t7, t8, t9, t10],
  known: true,
  since: new Map(),
  summary: () => null,
  view: { all: true },
  sort: "thread",
  open: { shipped: false, working: false, quiet: false },
  ...over,
});
const headers = (q: ReturnType<typeof buildQueue>) => q.entries.filter(e => e.t === "group" && !e.noCard) as Extract<ReturnType<typeof buildQueue>["entries"][number], { t: "group" }>[];
const cardsUnder = (q: ReturnType<typeof buildQueue>) => {
  const out: Record<string, string[]> = {};
  let current = "";
  for (const e of q.entries) {
    if (e.t === "group") current = e.title;
    if (e.t === "card") (out[current] ??= []).push(e.card.id);
  }
  return out;
};
const session = (t: Thread, joined: Date, over: Partial<Topic["sessions"][number]> = {}) => ({
  pane: t.pane, headless: t.headless, provider: t.provider, session: t.session, workspace: t.workspace, cwd: t.cwd ?? "", title: t.title, joined: joined.toISOString(), ...over,
});
const gone6 = thread({ key: "pane:6", pane: 6, session: "s-6", title: "Old lake thread" });

describe("placement (R8)", () => {
  const T: Topic = {
    id: "20261209-lakes", created: T0.toISOString(), title: "Lake gauges", title_by: "auto",
    sessions: [session(gone6, T0, { left: at(5).toISOString() }), session(t7, at(6))],
  };
  const U: Topic = { id: "20261209-check", created: T0.toISOString(), title: "Check-ins", title_by: "auto", sessions: [session(t8, T0)] };

  test("its own topic when that file exists, else the topic of a matching session (one that left included), else a group for who asked", () => {
    const named = agentCard(gone6, { topic: T.id });
    const stripped = agentCard(gone6); // the older tab rewrote it without `topic`
    const dangling = agentCard(t7, { topic: "20261209-nosuch" });
    const handed = agentCard(t8, { topic: T.id }); // its own topic wins over its asker's
    const strippedLive = agentCard(t8);
    const loose = agentCard(t9);
    const topics = [T, U];
    expect(topicForCard(named, topics).topic?.id).toBe(T.id);
    expect(topicForCard(stripped, topics).topic?.id).toBe(T.id);
    expect(topicForCard(dangling, topics).topic?.id).toBe(T.id);
    expect(topicForCard(handed, topics).topic?.id).toBe(T.id);
    expect(topicForCard(strippedLive, topics).topic?.id).toBe(U.id);
    expect(topicForCard(loose, topics).topic).toBeUndefined();

    const cards = [named, stripped, dangling, handed, strippedLive, loose];
    const q = buildQueue(queueInput({ cards, topics }));
    const under = cardsUnder(q);
    expect(Object.keys(under).sort()).toEqual([t7.title, t8.title, t9.title].sort()); // live sessions name the automatic titles
    expect(under[t7.title].sort()).toEqual([named.id, stripped.id, dangling.id, handed.id].sort());
    expect(under[t8.title]).toEqual([strippedLive.id]);
    // A card with no topic lands where it did before topics.
    const before = buildQueueBefore({ ...queueInput({ cards: [loose] }), drafts: [] });
    expect(q.groupOf.get(loose.id)).toBe(before.groupOf.get(loose.id));
  });
});

describe("the queue groups by topic (R9, R10)", () => {
  test("cards from two live sessions on one topic sit under one header, titled after the session that filed last", () => {
    const topic: Topic = { id: "20261209-twoss", created: T0.toISOString(), title: "Stored", title_by: "auto", sessions: [session(t7, T0), session(t8, at(1))] };
    const early = agentCard(t8, { created: at(10).toISOString() });
    const late = agentCard(t7, { created: at(20).toISOString() });
    const q = buildQueue(queueInput({ cards: [early, late], topics: [topic] }));
    const hs = headers(q);
    expect(hs).toHaveLength(1);
    expect(hs[0]).toMatchObject({ cards: 2, gone: false, title: t7.title });
    expect(q.groupOf.get(early.id)).toBe(q.groupOf.get(late.id));
    // The two sessions sit in different workspaces; grouped by workspace, the topic is still one header.
    expect(t7.workspace.id).not.toBe(t8.workspace.id);
    expect(headers(buildQueue(queueInput({ cards: [early, late], topics: [topic], sort: "workspace" })))).toHaveLength(1);
  });

  test("a gone session's card and a live one's on one topic sit under one header, not shown as gone", () => {
    const topic: Topic = { id: "20261209-handx", created: T0.toISOString(), title: "Stored", title_by: "auto", sessions: [session(gone6, T0), session(t7, at(30))] };
    const old = agentCard(gone6);
    const now = agentCard(t7);
    const hs = headers(buildQueue(queueInput({ cards: [old, now], topics: [topic] })));
    expect(hs).toHaveLength(1);
    expect(hs[0]).toMatchObject({ cards: 2, gone: false, title: t7.title });
  });

  test("the header's title: the live session's own while automatic, the stored one with no live session, the owner's always", () => {
    const auto: Topic = { id: "20261209-autot", created: T0.toISOString(), title: "Stored copy", title_by: "auto", sessions: [session(t7, T0)] };
    const named: Topic = { ...auto, title: "Gauge calibration", title_by: "owner" };
    const c = agentCard(t7);
    const title = (topic: Topic, threads: Thread[]) => headers(buildQueue(queueInput({ cards: [c], topics: [topic], threads })))[0].title;
    expect(title(auto, [t7, t8])).toBe(t7.title);
    expect(title(auto, [t8])).toBe("Stored copy");
    expect(title(named, [t7, t8])).toBe("Gauge calibration");
    expect(title(named, [t8])).toBe("Gauge calibration");
  });

  test("an open card shows whatever its topic's state: a closed topic does not hide it", () => {
    const closed: Topic = { id: "20261209-shutx", created: T0.toISOString(), title: "Shut", title_by: "owner", closed_at: at(1).toISOString(), sessions: [session(t7, T0)] };
    const c = agentCard(t7, { topic: closed.id });
    for (const sort of SORTS) {
      const q = buildQueue(queueInput({ cards: [c], topics: [closed], sort }));
      expect(q.entries.some(e => e.t === "card" && e.card.id === c.id), sort).toBe(true);
      expect(q.waiting.map(x => x.id), sort).toEqual([c.id]);
    }
    const narrowed = buildQueue(queueInput({ cards: [c], topics: [closed], view: { thread: t7.key } }));
    expect(narrowed.entries.some(e => e.t === "card" && e.card.id === c.id)).toBe(true);
  });
});

describe("old state keeps working (R11)", () => {
  test("with no topics folder and cards without a topic, the queue is the pre-topics queue, across every sort and view", () => {
    const gone = thread({ key: "pane:99", pane: 99, session: "s-99", title: "Gone one", workspace: { id: 2, name: "other" } });
    const cards: Card[] = [
      agentCard(t7, { kind: "look" }),
      agentCard(t7, { turn: "agent" }),
      agentCard(t8, { priority: "high", blocks: "the release", kind: "approval" }),
      agentCard(gone, { priority: "low" }),
      agentCard(t7, { from: { pane: 55, headless: null, provider: null, session: null, workspace: { id: 1, name: "ws" }, cwd: "/w", title: null } }),
      agentCard(t7, { from: { pane: null, headless: 3, provider: "codex", session: null, workspace: null, cwd: "/h", title: "headless one" } }),
      agentCard(t7, { from: { pane: null, headless: null, provider: null, session: null, workspace: null, cwd: "/outside", title: null } }),
      ownerCard(),
      agentCard(t9, { ships_unless: true, kind: "look" }),
      agentCard(t10, { kind: "report", options: [], pick: null }),
    ];
    const noFolder = new TopicStore(dir()).all();
    expect(noFolder).toEqual([]);
    const views: CardView[] = [{ all: true }, { workspace: 1 }, { workspace: 2 }, { thread: "pane:7" }, { thread: "claude:s-99" }, { thread: "you" }];
    let compared = 0;
    for (const known of [true, false])
      for (const sort of SORTS)
        for (const view of views) {
          const base = {
            cards, known, sort, view,
            since: new Map([["pane:9", T0.getTime()]]),
            summary: (t: Thread) => (t.key === "pane:9" ? { about: "rigs", inflight: "", needs: { kind: "question" as const, line: "start walk cycles?" } } : null),
            open: { shipped: true, working: false, quiet: true },
            traces: [{ thread: "pane:10", words: "go on", at: T0.getTime(), seen: false }],
            pinned: (t: Thread) => t.key === "pane:9",
          };
          // The unfiled card to a thread, and its row, are gone since TOPIC-WORDS: the queue before topics is taken with none.
          const before = buildQueueBefore({ ...queueInput(base), drafts: [] });
          const label = `${sort} ${JSON.stringify(view)} known=${known}`;
          for (const q of [buildQueue(queueInput(base)), buildQueue(queueInput({ ...base, topics: noFolder }))]) {
            // The one difference since the topic view: the header of a group with no live session is a
            // stop of its own, keyed by its topic, where it had no key before.
            const stops = new Set(q.entries.flatMap(e => (e.t === "group" && !e.thread && e.key?.startsWith("topic:~") ? [e.key] : [])));
            // `unknown[]`: the queue before topics still names the unfiled card's row among its kinds of entry.
            expect<unknown[]>(q.entries.map(e => (e.t === "group" && e.key && stops.has(e.key) ? { ...e, key: null } : e)), label).toEqual(before.entries);
            expect(q.order.filter(k => !stops.has(k)), label).toEqual(before.order);
            expect(q.waiting, label).toEqual(before.waiting);
            expect([...q.groupOf].filter(([k]) => !stops.has(k)), label).toEqual([...before.groupOf]);
            for (const c of cards) expect(q.keyOf(c), `${label} ${c.id}`).toBe(before.keyOf(c));
            for (const t of [t7, t8, t9, t10]) expect(q.bestForThread(t.key)?.id, label).toBe(before.bestForThread(t.key)?.id);
            compared++;
          }
        }
    expect(compared).toBe(2 * SORTS.length * views.length * 2);
  });
});

describe("the tab gives what it sends the thread's topic (R12)", () => {
  test("a card opened to a thread and sent takes that thread's topic; a thread with none gets one made; files only grow", async () => {
    const h = harness({ now: () => T0.getTime() });
    h.corgi.hold = false;
    const topics = new TopicStore(h.state);
    const lake = topics.ensureFor(h.asker(7), "Lake drawdown", T0).id;
    await h.ready();

    await h.keys("@Lake");
    await h.keys(ENTER);
    await h.keys("use the nightly snapshot" + ENTER);
    await until("the card to the lake thread", () => h.store.resolved().length === 1);
    const [toLake] = h.store.resolved();
    expect(toLake.topic).toBe(lake);
    expect(topicNames(h.state)).toEqual([`${lake}.json`]);

    await h.keys("@Weekly");
    await h.keys(ENTER);
    await h.keys("skip this week" + ENTER);
    await until("the card to the check-in thread", () => h.store.resolved().length === 2);
    const toWeekly = h.store.resolved().find(c => c.id !== toLake.id)!;
    expect(toWeekly.topic).toBeDefined();
    expect(toWeekly.topic).not.toBe(lake);
    expect(topicNames(h.state)).toEqual([`${lake}.json`, `${toWeekly.topic}.json`].sort());
    expect(rawTopic(h.state, toWeekly.topic!).sessions).toMatchObject([{ pane: 8, session: "s-8" }]);
    expect(h.corgi.messages().map(m => m.args[1])).toEqual(["7", "8"]);
  });

  test("a card with the dispatcher handed to a thread takes that thread's topic", async () => {
    const h = harness({ now: () => T0.getTime() });
    h.corgi.hold = false;
    const weekly = new TopicStore(h.state).ensureFor(h.asker(8), "Weekly check-in", T0).id;
    await h.ready();
    await h.keys("who owns the fog at dawn?");
    await h.keys(ENTER);
    await until("the dispatcher call", () => h.modelCalls.length > 0);
    const [card] = h.store.open().filter(c => c.origin === "owner");
    expect(card.topic).toBeUndefined();
    h.modelCalls[0].resolve({ say: "", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Weekly check-in"), text: "who owns the fog at dawn?" })] });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    await h.keys(ENTER);
    await until("the card to be handed over", () => h.store.get(card.id)?.party === "thread");
    expect(h.store.get(card.id)).toMatchObject({ topic: weekly, from: { pane: 8 } });
    expect(topicNames(h.state)).toEqual([`${weekly}.json`]);
  });

  test("when topics cannot be written, the words still go out and the card is still filed", async () => {
    const h = harness({ now: () => T0.getTime() });
    h.corgi.hold = false;
    writeFileSync(join(h.state, "topics"), "in the way\n");
    await h.ready();
    await h.keys("@Lake");
    await h.keys(ENTER);
    await h.keys("use the nightly snapshot" + ENTER);
    await until("the card to the lake thread", () => h.store.resolved().length === 1);
    await settle();
    expect(h.corgi.messages().map(m => m.args)).toEqual([["message", "7", "--stdin"]]);
    expect(h.corgi.messages()[0].stdin).toContain("use the nightly snapshot");
    const [card] = h.store.resolved();
    expect(card).toMatchObject({ question: "use the nightly snapshot", from: { pane: 7 } });
    expect(card.topic).toBeUndefined();
    expect(readFileSync(join(h.state, "topics"), "utf8")).toBe("in the way\n");
  });
});
