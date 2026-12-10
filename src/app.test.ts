// The effect runner, end to end: raw keys in, Corgi calls and card files out.
// A recording Corgi, the fake model, a real card store in a temporary folder.
import { afterEach, describe, expect, test } from "bun:test";
import { TopicStore } from "./topics";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { App } from "./app";
import { CardStore, type Card } from "./cards";
import type { CorgiRunner, RunResult, WatchSummary } from "./corgi";
import { fakeModel } from "./fake_model";
import { BUILTIN } from "./presets";
import { cleanup, listJson, tmpDir } from "../test/helpers";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const settle = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise<void>(r => setImmediate(r));
};

class RecordingCorgi implements CorgiRunner {
  calls: { args: string[]; stdin?: string }[] = [];
  answer: (args: string[]) => RunResult = () => ({ code: 0, stdout: "delivered\n", stderr: "" });
  constructor(private list: string) {}
  async run(args: string[], stdin?: string): Promise<RunResult> {
    this.calls.push({ args, stdin });
    if (args[0] === "list") return { code: 0, stdout: this.list, stderr: "" };
    return this.answer(args);
  }
  messages() {
    return this.calls.filter(c => c.args[0] === "message");
  }
}

const panes = [7, 8].map(p => ({ id: p, tab: p, workspace: 1, cwd: "/w", agent: { provider: "claude", session: `s-${p}`, name: `t${p}` } }));
const agent = (pane: number, title: string, status = "idle") => ({ pane, headless: null, title, provider: "claude", section: status, needs_input: false, unread: false, status, detail: "" });
const watchOf = (s7 = "idle"): WatchSummary => ({ running: true, workspaces: [{ id: 1, name: "main", agents: [agent(7, "Lake", s7), agent(8, "Check-in")] }] });

async function harness() {
  const state = tmpDir();
  made.push(state);
  const store = new CardStore(state);
  const corgi = new RecordingCorgi(listJson({ panes, workspaces: [{ id: 1, name: "main", cwd: "/w" }], viewers: [{ id: 42, workspace: 1, pane: 1, active: 5 }] }));
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi-never-run",
    model: fakeModel,
    summaries: { get: () => null, busy: 0, refresh: async () => {} } as any,
    ownPane: 1,
    exe: "/opt/whistle",
    outbox: `${state}/outbox`,
    stdin: {} as any,
    stdout: { columns: 100, rows: 40, write: () => true, on: () => {} } as any,
    cards: store,
    presets: BUILTIN,
    popIdleMs: null,
  });
  return { app, store, corgi, state };
}

function file(store: CardStore, over: Partial<Card> = {}) {
  return store.file({
    created: new Date().toISOString(),
    from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "Lake" },
    kind: "direction",
    question: "shoreline or inlet?",
    options: [
      { label: "A", line: "shoreline" },
      { label: "B", line: "inlet" },
    ],
    pick: { label: "B", why: "w" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    ...over,
  });
}

async function ready(h: Awaited<ReturnType<typeof harness>>, s7 = "idle") {
  h.app.loadCards();
  h.app.onWatch(watchOf(s7));
  await (h.app as any).refreshList();
}

describe("the app", () => {
  test("at start the best card is open; Enter in a burst delivers the card's message once and resolves it", async () => {
    const h = await harness();
    const c = file(h.store);
    await ready(h);
    expect(h.app.screen.openKey).toBe(`card:${c.id}`);
    h.app.onInput("2");
    h.app.onInput(" and keep the marsh\r\r\r");
    await settle();
    const m = h.corgi.messages();
    expect(m).toHaveLength(1);
    expect(m[0].args).toEqual(["message", "7", "--stdin"]);
    expect(m[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "shoreline or inlet?": B: inlet — and keep the marsh\n(Resolved, no reply needed. To come back on it: whistle reply ${c.id} "…")`);
    expect(h.store.find(c.id)?.where).toBe("resolved");
  });

  test("Alt+Enter keeps the card open, waiting on the thread; when the thread ends its turn with no reply, the card comes back with a note", async () => {
    const h = await harness();
    const c = file(h.store, { options: [], pick: null, kind: "chore" });
    await ready(h);
    h.app.onInput("why that one?\x1b\r");
    await settle();
    expect(h.corgi.messages()[0].stdin).toContain(`(Reply on the card, not here: whistle reply ${c.id} "…")`);
    expect(h.store.get(c.id)?.turn).toBe("agent");
    // Resting right after the send is not a finished turn: it has not picked the message up yet.
    h.app.onWatch(watchOf("idle"));
    expect(h.store.get(c.id)?.turn).toBe("agent");
    await Bun.sleep(5);
    h.app.onWatch(watchOf("working"));
    await Bun.sleep(5);
    h.app.onWatch(watchOf("idle"));
    const after = h.store.get(c.id)!;
    expect(after.turn).toBe("owner");
    expect(after.messages.at(-1)).toMatchObject({ from: "note" });
    expect(after.messages.at(-1)!.text).toContain("ended its turn without replying");
  });

  test("a refused send keeps the card and the text, and no key sends it again", async () => {
    const h = await harness();
    const c = file(h.store);
    h.corgi.answer = () => ({ code: 1, stdout: "", stderr: "corgi: AgentBusy\n" });
    await ready(h);
    h.app.onInput("my words\r");
    await settle();
    h.app.onInput("\r\r\x1b\r");
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.store.get(c.id)?.messages).toHaveLength(0);
    expect(h.app.screen.ui(`card:${c.id}`).editor.text).toBe("my words");
  });

  test("the bottom line files an owner's card and asks the dispatcher; its answer is stored; Enter on the proposal forwards and hands the card over", async () => {
    const h = await harness();
    await ready(h);
    h.app.onInput("who owns the fog?\r");
    await settle(10);
    const [card] = h.store.open();
    expect(card.origin).toBe("owner");
    expect(card.question).toBe("who owns the fog?");
    const d = card.messages.find(m => m.from === "dispatcher")!;
    expect(d.proposals?.[0]).toMatchObject({ kind: "forward", thread: "pane:7", verbatim: true });
    expect(h.corgi.messages()).toHaveLength(0); // nothing sent without the owner's key
    h.app.onInput("\r");
    await settle(10);
    const m = h.corgi.messages();
    expect(m).toHaveLength(1);
    expect(m[0].stdin).toBe(`[whistle card ${card.id}] who owns the fog?\n(Reply on the card, not here: whistle reply ${card.id} "…")`);
    const after = h.store.get(card.id)!;
    expect(after.party).toBe("thread");
    expect(after.from?.pane).toBe(7);
    expect(after.turn).toBe("agent");
  });
});

test("a direct card and a forwarded dispatcher card acquire the recipient’s topic", async () => {
  const h = await harness();
  await ready(h);
  const topics = new TopicStore(h.state);
  expect(existsSync(topics.dir)).toBe(false);
  h.app.onInput("@Lake\r");
  h.app.onInput("first delivery\r");
  await settle();
  const [direct] = h.store.resolved();
  expect(direct.topic).toBeDefined();
  expect(topics.all().map(t => t.id)).toEqual([direct.topic!]);
  h.app.onInput("who owns the fog?\r");
  await settle(10);
  const [pending] = h.store.open();
  expect(pending.party).toBe("dispatcher");
  expect(pending.topic).toBeUndefined();
  h.app.onInput("\r");
  await settle(10);
  expect(h.store.get(pending.id)).toMatchObject({ topic: direct.topic, party: "thread", from: { pane: 7 } });
});

test("a resolved card can determine the lead after a restart, and the tab writes its title only on change", async () => {
  const h = await harness();
  const topics = new TopicStore(h.state);
  const older = file(h.store, { created: "2026-12-01T00:00:00.000Z" });
  const { id } = topics.ensureFor(older.from!, "Initial");
  const other = { ...older.from!, pane: 8, session: "s-8" };
  topics.join(id, other);
  const newer = file(h.store, { from: other, created: "2026-12-02T00:00:00.000Z" });
  h.store.say(older.id, "delivered last", { reached: true, resolve: true }, new Date("2026-12-03T00:00:00Z"));
  await ready(h);
  expect(h.app.queue().entries.find(e => e.t === "group")).toMatchObject({ title: "Lake", key: "thread:pane:7", cards: 1 });
  expect(h.app.queue().bestForThread("pane:7")?.id).toBe(newer.id);
  // The stored copy of the title is written with the next reload of the cards, not on a thread update.
  expect(topics.get(id)?.title).toBe("Initial");
  h.app.loadCards();
  expect(topics.get(id)?.title).toBe("Lake");
  const path = join(topics.dir, id + ".json");
  const before = statSync(path, { bigint: true });
  h.app.loadCards();
  h.app.view();
  expect(statSync(path, { bigint: true }).ctimeNs).toBe(before.ctimeNs);
  topics.rename(id, "Release blocker");
  h.app.loadCards();
  expect(h.app.queue().entries.find(e => e.t === "group")).toMatchObject({ title: "Release blocker" });
});

test("reading an older state folder keeps its thread rows, selection and files", async () => {
  const h = await harness();
  const c = file(h.store);
  await ready(h);
  expect(h.app.queue().entries.find(e => e.t === "group")).toMatchObject({ key: "thread:pane:7", group: "pane:7", title: "Lake" });
  expect(h.app.screen.openKey).toBe(`card:${c.id}`);
  expect(h.store.get(c.id)).not.toHaveProperty("topic");
  expect(existsSync(join(h.state, "topics"))).toBe(false);
});
