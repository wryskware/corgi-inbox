import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, thread, tmpDir } from "../test/helpers";
import {
  CardStore,
  NO_OBJECTION,
  askerOf,
  buildCard,
  buildReply,
  cardMessage,
  currentChoices,
  type Asker,
  type Card,
  type NewCard,
} from "./cards";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

const SEVEN: Asker = { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "clouds" };
const EIGHT: Asker = { ...SEVEN, pane: 8, session: "s-8", title: "water" };

function agentCard(over: Partial<NewCard> = {}): NewCard {
  return {
    created: new Date(Date.now() - 60_000).toISOString(),
    from: SEVEN,
    kind: "look",
    question: "Which sky?",
    options: [
      { label: "A", line: "dark" },
      { label: "B", line: "violet" },
    ],
    pick: { label: "B", why: "logo" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    ...over,
  };
}

/** An old item as corgi-inbox wrote it: no messages, no turn, no priority. */
const OLD = {
  id: "20261201-olda1",
  created: "2026-12-01T10:00:00.000Z",
  from: SEVEN,
  kind: "approval",
  question: "May I delete the old saves?",
  options: [{ label: "Yes", line: "delete them" }],
  pick: { label: "Yes", why: "unused" },
  blocks: "release",
  pictures: [],
  ships_unless: false,
};

describe("old files", () => {
  test("an old open item loads as an agent's card with the owner to move, and reading leaves the file as it was", () => {
    const d = dir();
    mkdirSync(join(d, "open"), { recursive: true });
    const p = join(d, "open", `${OLD.id}.json`);
    const bytes = JSON.stringify(OLD);
    writeFileSync(p, bytes);
    const store = new CardStore(d);
    const [c] = store.open();
    expect(c).toMatchObject({ origin: "agent", party: "thread", turn: "owner", messages: [], priority: "high", priority_by: "agent", kind: "approval" });
    expect(store.find(OLD.id)?.where).toBe("open");
    store.count();
    expect(readFileSync(p, "utf8")).toBe(bytes);
  });

  test("an old resolved item shows its answer as one owner message; a shipped one's no-objection as a note", () => {
    const d = dir();
    mkdirSync(join(d, "resolved"), { recursive: true });
    const look = { ...OLD, id: "20261201-oldb2", kind: "look", answer: "yes, go", answered_at: "2026-12-02T10:00:00.000Z", reached: true, sent_to: "main · t" };
    const ship = { ...OLD, id: "20261201-oldc3", kind: "look", ships_unless: true, answer: NO_OBJECTION, answered_at: "2026-12-04T10:00:00.000Z", reached: false };
    writeFileSync(join(d, "resolved", `${look.id}.json`), JSON.stringify(look));
    writeFileSync(join(d, "resolved", `${ship.id}.json`), JSON.stringify(ship));
    const store = new CardStore(d);
    const a = store.find(look.id)!;
    expect(a.where).toBe("resolved");
    expect(a.card.priority).toBe("normal");
    expect(a.card.messages).toEqual([{ at: look.answered_at, from: "owner", text: "yes, go", reached: true, sent_to: "main · t" }]);
    expect(store.find(ship.id)!.card.messages.map(m => m.from)).toEqual(["note"]);
    // Newest first.
    expect(store.resolved().map(c => c.id)).toEqual([ship.id, look.id]);
  });
});

describe("the back-and-forth", () => {
  test("say, reply, resolve, reply again: the card reopens with its whole history", () => {
    const d = dir();
    const store = new CardStore(d);
    const c = store.file(agentCard());
    expect(c.turn).toBe("owner");

    const s1 = store.say(c.id, "B, but does the marsh come back?", { wantsReply: true, reached: true, sentTo: "pane:7" });
    expect(s1.ok && s1.card.turn).toBe("agent");
    const r1 = store.reply(c.id, { text: "By itself after one wet season." }, SEVEN);
    expect(r1.ok && r1.card.turn).toBe("owner");

    const s2 = store.say(c.id, "left to find", { reached: true, resolve: true });
    expect(s2.ok).toBe(true);
    expect(existsSync(join(d, "open", `${c.id}.json`))).toBe(false);
    const done = readJson(join(d, "resolved", `${c.id}.json`));
    expect(done.answer).toBe("left to find");
    expect(done.reached).toBe(true);
    expect(done.resolved_at).toBe(done.answered_at);

    const r2 = store.reply(c.id, { text: "One more thing." }, SEVEN);
    expect(r2.ok && r2.was).toBe("resolved");
    expect(existsSync(join(d, "resolved", `${c.id}.json`))).toBe(false);
    const back = readJson(join(d, "open", `${c.id}.json`));
    expect(back.messages.map((m: any) => `${m.from}:${m.text}`)).toEqual([
      "owner:B, but does the marsh come back?",
      "agent:By itself after one wet season.",
      "owner:left to find",
      "agent:One more thing.",
    ]);
    expect(back.reopened_at).toHaveLength(1);
    expect(back.resolved_at).toBeUndefined();
    expect(back.answer).toBeUndefined();
    expect(back.turn).toBe("owner");
    expect(readdirSync(join(d, "open"))).toEqual([`${c.id}.json`]);
  });

  test("reply is refused for another thread, a withdrawn card, a card with the dispatcher, and an unknown id", () => {
    const store = new CardStore(dir());
    const c = store.file(agentCard());
    expect(store.reply(c.id, { text: "x" }, EIGHT)).toEqual({ ok: false, why: "not-yours" });
    // A new conversation in the same pane is not the same thread.
    expect(store.reply(c.id, { text: "x" }, { ...SEVEN, session: "s-new" })).toEqual({ ok: false, why: "not-yours" });
    const owner = store.file({ ...agentCard(), from: null, kind: null, options: [], pick: null, question: "where does saving go?" });
    expect(owner).toMatchObject({ origin: "owner", party: "dispatcher" });
    expect(store.reply(owner.id, { text: "x" }, SEVEN)).toEqual({ ok: false, why: "dispatcher" });
    store.withdraw(c.id);
    expect(store.reply(c.id, { text: "x" }, SEVEN)).toEqual({ ok: false, why: "withdrawn" });
    expect(store.reply("20261208-nonee", { text: "x" }, SEVEN)).toEqual({ ok: false, why: "missing" });
    expect(store.find(c.id)!.card.messages).toEqual([]);
  });

  test("an owner's card: the dispatcher's turn, its answer, then handed to a thread that may reply", () => {
    const store = new CardStore(dir());
    const c = store.file({ ...agentCard(), from: null, kind: null, options: [], pick: null, question: "where does saving go?" });
    const s = store.say(c.id, "and autosave?", {});
    expect(s.ok && s.card.turn).toBe("dispatcher");
    const d = store.dispatcherSaid(c.id, { text: "Start a thread.", model: "m", effort: "medium", proposals: [{ kind: "forward", text: "t", verbatim: true, reason: "r", thread: "pane:8", title: "water" }] });
    expect(d.ok && d.card.turn).toBe("owner");
    expect(d.ok && d.card.messages[1].proposals?.[0]).toMatchObject({ kind: "forward", thread: "pane:8" });
    const t = askerOf(thread({ pane: 8, session: "s-8", key: "pane:8", title: "water" }));
    const h = store.handTo(c.id, t);
    expect(h.ok && h.card).toMatchObject({ party: "thread", origin: "owner" });
    expect(store.say(c.id, "please plan it", { wantsReply: true }).ok).toBe(true);
    const r = store.reply(c.id, { text: "on it" }, EIGHT);
    expect(r.ok && r.card.turn).toBe("owner");
  });

  test("note, retag, resolve and reopen", () => {
    const d = dir();
    const store = new CardStore(d);
    const c = store.file(agentCard());
    store.say(c.id, "go on", { wantsReply: true });
    const n = store.note(c.id, "the thread finished its turn without replying here");
    expect(n.ok && n.card.turn).toBe("owner");
    expect(n.ok && n.card.messages.at(-1)?.from).toBe("note");
    const t = store.retag(c.id, "low");
    expect(t.ok && t.card).toMatchObject({ priority: "low", priority_by: "owner" });
    expect(store.resolve(c.id).ok).toBe(true);
    expect(store.resolve(c.id)).toEqual({ ok: false, why: "resolved" });
    expect(store.say(c.id, "x")).toEqual({ ok: false, why: "resolved" });
    const o = store.reopen(c.id);
    expect(o.ok && o.card).toMatchObject({ turn: "owner", priority: "low" });
    expect(existsSync(join(d, "open", `${c.id}.json`))).toBe(true);
  });

  test("the newest set of choices an agent sent is the one a digit picks from", () => {
    const store = new CardStore(dir());
    const c = store.file(agentCard());
    const r = store.reply(c.id, { text: "two new ones", options: [{ label: "C", line: "c" }], pick: { label: "C", why: "w" } }, SEVEN);
    expect(r.ok && currentChoices(r.card).options.map(o => o.label)).toEqual(["C"]);
    expect(currentChoices(c).options.map(o => o.label)).toEqual(["A", "B"]);
  });

  test("resolved({sinceMs, limit}) takes the newest first", () => {
    const store = new CardStore(dir());
    const ids = [1, 2, 3].map(i => {
      const c = store.file(agentCard({ question: `q${i}` }));
      store.say(c.id, "ok", { resolve: true }, new Date(Date.now() - (4 - i) * 60_000));
      return c.id;
    });
    expect(store.resolved().map(c => c.id)).toEqual([...ids].reverse());
    expect(store.resolved({ limit: 2 }).map(c => c.id)).toEqual([ids[2], ids[1]]);
    expect(store.resolved({ sinceMs: Date.now() - 150_000 }).map(c => c.id)).toEqual([ids[2], ids[1]]);
  });
});

describe("the count", () => {
  test("a card whose turn is the agent's waits on nobody here", () => {
    const store = new CardStore(dir());
    const a = store.file(agentCard());
    store.file(agentCard());
    store.file(agentCard({ ships_unless: true }));
    store.say(a.id, "and?", { wantsReply: true });
    const n = store.count();
    expect(n).toMatchObject({ open: 1, shipped: 1, theirs: 1 });
  });
});

describe("two processes at once", () => {
  test("replies from several processes on one card are all kept, and no claim or temp file is left", async () => {
    const d = dir();
    const store = new CardStore(d);
    const c = store.file(agentCard());
    const script = join(dir(), "reply.ts");
    writeFileSync(
      script,
      `import { CardStore } from ${JSON.stringify(resolve(import.meta.dir, "cards.ts"))};
const [d, id, who] = process.argv.slice(2);
const s = new CardStore(d);
const asker = ${JSON.stringify(SEVEN)};
for (let i = 0; i < 6; i++) {
  const r = s.reply(id, { text: who + "-" + i }, asker);
  if (!r.ok) { console.error(r.why); process.exit(1); }
  if (i % 2) s.say(id, "o" + who + i, { resolve: true });
}`,
    );
    const ps = Array.from({ length: 6 }, (_, k) => Bun.spawn([process.execPath, script, d, c.id, `p${k}`], { stdout: "ignore", stderr: "pipe" }));
    const codes = await Promise.all(ps.map(p => p.exited));
    expect(codes).toEqual(codes.map(() => 0));
    const f = store.find(c.id)!;
    const texts = f.card.messages.filter(m => m.from === "agent").map(m => m.text);
    expect(texts).toHaveLength(36);
    expect(new Set(texts).size).toBe(36);
    for (const sub of ["open", "resolved", "withdrawn"])
      for (const n of existsSync(join(d, sub)) ? readdirSync(join(d, sub)) : []) expect(n).toBe(`${c.id}.json`);
    const where = ["open", "resolved"].filter(s => existsSync(join(d, s, `${c.id}.json`)));
    expect(where).toHaveLength(1);
  }, 20_000);
});

describe("what a thread receives", () => {
  const card = (over: Partial<Card> = {}): Card => ({ ...(agentCard() as any), id: "20261208-abcde", origin: "agent", party: "thread", priority: "normal", priority_by: "agent", messages: [], turn: "owner", ...over });

  test("the first answer names the question; the last line says it is resolved and how to come back", () => {
    expect(cardMessage(card(), "B, warmer", { wantsReply: false })).toBe(
      '[whistle card 20261208-abcde] Answer to your question "Which sky?": B, warmer\n(Resolved, no reply needed. To come back on it: whistle reply 20261208-abcde "…")',
    );
  });

  test("a reply wanted, a later message, an objection, and an owner's card handed over", () => {
    expect(cardMessage(card(), "x", { wantsReply: true }).split("\n")[1]).toBe('(Reply on the card, not here: whistle reply 20261208-abcde "…")');
    const later = card({ messages: [{ at: "t", from: "owner", text: "first" }] });
    expect(cardMessage(later, "second", { wantsReply: true })).toBe('[whistle card 20261208-abcde] second\n(Reply on the card, not here: whistle reply 20261208-abcde "…")');
    expect(cardMessage(card({ objected_at: "t" }), "keep it blue", { wantsReply: false }).split("\n")[0]).toBe(
      '[whistle card 20261208-abcde] Objection to what you shipped for "Which sky?" (you went ahead with B): keep it blue',
    );
    expect(cardMessage(card({ origin: "owner", kind: null }), "plan saving", { wantsReply: true }).split("\n")[0]).toBe("[whistle card 20261208-abcde] plan saving");
  });

  test("the owner's words are never changed", () => {
    const words = '  two lines\nwith "quotes" and a trailing space ';
    expect(cardMessage(card(), words, { wantsReply: false })).toContain(`: ${words}\n(`);
  });
});

describe("checking what an agent sends", () => {
  const now = new Date();
  const ask = (over: Record<string, unknown>) =>
    buildCard({ kind: "look", question: "Which?", options: ["A: a", "B: b"], pick: "A", why: "w", ...over }, SEVEN, now, () => true);

  test("priority: normal by default; high needs --blocks; an approval is always high", () => {
    expect(ask({}).ok && (ask({}) as any).card.priority).toBe("normal");
    expect(ask({ priority: "low" })).toMatchObject({ ok: true, card: { priority: "low" } });
    expect(ask({ priority: "high" })).toMatchObject({ ok: false });
    expect(ask({ priority: "high", blocks: "release" })).toMatchObject({ ok: true, card: { priority: "high" } });
    expect(ask({ priority: "urgent" })).toMatchObject({ ok: false });
    expect(ask({ kind: "approval" })).toMatchObject({ ok: true, card: { priority: "high" } });
    expect(ask({ kind: "approval", priority: "low" })).toMatchObject({ ok: false });
  });

  test("a reply keeps its line breaks, and is refused empty, too long, or with options and no pick", () => {
    expect(buildReply({ text: " one\ntwo \n" })).toEqual({ ok: true, message: { text: "one\ntwo" } });
    expect(buildReply({ text: "  " }).ok).toBe(false);
    expect(buildReply({ text: "x".repeat(4001) }).ok).toBe(false);
    expect(buildReply({ text: "x", options: ["A: a"] }).ok).toBe(false);
    expect(buildReply({ text: "x", pictures: ["rel.png"] }).ok).toBe(false);
    expect(buildReply({ text: "x", options: ["A: a", "B: b"], pick: "b", why: "w" })).toMatchObject({ ok: true, message: { pick: { label: "B" } } });
  });
});

describe("a change that died midway", () => {
  test("a stranded claim is put back under the card's own name, and the card is listed again", () => {
    const d = dir();
    const store = new CardStore(d);
    const c = store.file(agentCard());
    // What a killed change leaves: the card under a claim name, in no folder under its own.
    const { renameSync } = require("node:fs");
    renameSync(join(d, "open", `${c.id}.json`), join(d, "open", `.claim-${c.id}-deadbeef.json`));
    expect(store.recoverStale(60_000)).toEqual([]); // a fresh claim belongs to a change in progress
    expect(store.recoverStale(-1)).toEqual([c.id]);
    expect(store.open().map(x => x.id)).toEqual([c.id]);
    expect(store.say(c.id, "A", { resolve: true }).ok).toBe(true);
  });

  test("a claim is left alone while the card exists under its own name", () => {
    const d = dir();
    const store = new CardStore(d);
    const c = store.file(agentCard());
    writeFileSync(join(d, "open", `.claim-${c.id}-deadbeef.json`), "{}");
    expect(store.recoverStale(-1)).toEqual([]);
    expect(readJson(join(d, "open", `${c.id}.json`)).id).toBe(c.id);
  });
});
