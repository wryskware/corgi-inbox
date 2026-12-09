// Independent tests of the card store and what a thread receives (docs/design/PLAN-redesign.md,
// "# Build contract" → "The card": the shapes, "Old files", "What changes a card",
// "What a thread receives"). Expectations come from the contract, not the code.
// Every test uses its own temporary state folder; times are passed in.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, tmpDir } from "../test/helpers";
import {
  CardStore,
  MAX_REPLY,
  buildCard,
  buildReply,
  cardMessage,
  currentChoices,
  normalize,
  replyLine,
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

const asker = (pane: number, session: string, over: Partial<Asker> = {}): Asker => ({
  pane,
  headless: null,
  provider: "claude",
  session,
  workspace: { id: 1, name: "main" },
  cwd: "/w",
  title: `thread ${pane}`,
  ...over,
});
const SEVEN = asker(7, "s-7");
const EIGHT = asker(8, "s-8");

const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 9, min, 0));

function agentCard(over: Partial<NewCard> = {}): NewCard {
  return {
    created: at(0).toISOString(),
    from: SEVEN,
    kind: "look",
    question: "Which sky colour for the title?",
    options: [
      { label: "A", line: "dark blue" },
      { label: "B", line: "violet dusk" },
    ],
    pick: { label: "B", why: "matches the logo" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    ...over,
  };
}

const names = (d: string) => (existsSync(d) ? readdirSync(d).sort() : []);
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
/** All files in the three card folders, as `folder/name`. */
const allFiles = (state: string) => ["open", "resolved", "withdrawn"].flatMap(f => names(join(state, f)).map(n => `${f}/${n}`));

describe("a reply to a resolved card", () => {
  test("opens that same card again in open/, with its whole history, and no new card appears", () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    expect(c.turn).toBe("owner");
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);

    expect(store.say(c.id, "B, but darker", { resolve: true, reached: true, sentTo: "main · thread 7" }, at(1)).ok).toBe(true);
    expect(allFiles(state)).toEqual([`resolved/${c.id}.json`]);

    const r = store.reply(c.id, { text: "Darker how: navy, or near black?" }, SEVEN, at(2));
    expect(r.ok).toBe(true);
    // The same card, back in open/, and nowhere else.
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);
    const back: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(back.id).toBe(c.id);
    expect(back.question).toBe("Which sky colour for the title?");
    expect(back.messages.map(m => [m.from, m.text])).toEqual([
      ["owner", "B, but darker"],
      ["agent", "Darker how: navy, or near black?"],
    ]);
    expect(back.turn).toBe("owner");
    expect(back.reopened_at).toEqual([at(2).toISOString()]);

    // Resolved and replied to again: still one card, the history grows, reopened_at gains a second time.
    expect(store.say(c.id, "navy", { resolve: true }, at(3)).ok).toBe(true);
    expect(store.reply(c.id, { text: "Done, navy it is." }, SEVEN, at(4)).ok).toBe(true);
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);
    const again: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(again.messages.map(m => m.text)).toEqual(["B, but darker", "Darker how: navy, or near black?", "navy", "Done, navy it is."]);
    expect(again.reopened_at).toEqual([at(2).toISOString(), at(4).toISOString()]);
  });

  test("the same thread replying from another folder, under a newer title, is still the card's thread", () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    const moved = asker(7, "s-7", { cwd: "/w/sub/dir", title: "renamed thread" });
    expect(store.reply(c.id, { text: "here" }, moved, at(1)).ok).toBe(true);
  });
});

describe("a reply that is refused changes nothing", () => {
  function setup() {
    const state = dir();
    const store = new CardStore(state);
    const mine = store.file(agentCard(), at(0));
    const gone = store.file(agentCard({ question: "Withdrawn one?" }), at(0));
    expect(store.withdraw(gone.id, at(1)).ok).toBe(true);
    const owners = store.file(
      agentCard({ from: null, kind: null, origin: "owner", party: "dispatcher", turn: "dispatcher", question: "where does saving go?", options: [], pick: null }),
      at(0),
    );
    const snapshot = () => Object.fromEntries(allFiles(state).map(f => [f, readFileSync(join(state, f), "utf8")]));
    return { state, store, mine, gone, owners, snapshot };
  }

  test("from a thread that is not the card's", () => {
    const { store, mine, snapshot } = setup();
    const before = snapshot();
    const r = store.reply(mine.id, { text: "I am another thread" }, EIGHT, at(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why).toBe("not-yours");
    expect(snapshot()).toEqual(before);
  });

  test("on a withdrawn card, even from its own thread", () => {
    const { store, gone, snapshot } = setup();
    const before = snapshot();
    const r = store.reply(gone.id, { text: "never mind the withdraw" }, SEVEN, at(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why).toBe("withdrawn");
    expect(snapshot()).toEqual(before);
  });

  test("on a card that is with the dispatcher", () => {
    const { store, owners, snapshot } = setup();
    const before = snapshot();
    const r = store.reply(owners.id, { text: "I will take this" }, SEVEN, at(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why).toBe("dispatcher");
    expect(snapshot()).toEqual(before);
  });

  test("on an id no card has", () => {
    const { store, snapshot } = setup();
    const before = snapshot();
    const r = store.reply("20261208-nope0", { text: "hello" }, SEVEN, at(2));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why).toBe("missing");
    expect(snapshot()).toEqual(before);
  });
});

describe("what changes a card", () => {
  test("say without resolve: the card stays open and it is the agent's turn; the owner message keeps how it was sent", () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    const r = store.say(c.id, "Why violet?", { wantsReply: true, reached: true, sentTo: "main · thread 7" }, at(1));
    expect(r.ok).toBe(true);
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);
    const now: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(now.turn).toBe("agent");
    expect(now.messages).toHaveLength(1);
    expect(now.messages[0]).toMatchObject({ from: "owner", text: "Why violet?", wants_reply: true, reached: true, sent_to: "main · thread 7", at: at(1).toISOString() });
  });

  test("note and the dispatcher's message both hand the turn back to the owner", () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    store.say(c.id, "Why violet?", { wantsReply: true, reached: true }, at(1));
    expect(store.note(c.id, "the thread finished its turn without replying here", at(2)).ok).toBe(true);
    let now: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(now.turn).toBe("owner");
    expect(now.messages.at(-1)).toMatchObject({ from: "note", text: "the thread finished its turn without replying here" });

    const o = store.file(
      agentCard({ from: null, kind: null, origin: "owner", party: "dispatcher", turn: "dispatcher", question: "where does saving go?", options: [], pick: null }),
      at(0),
    );
    expect(store.dispatcherSaid(o.id, { text: "No thread covers saving.", model: "m", effort: "medium", proposals: [] }, at(3)).ok).toBe(true);
    now = readJson(join(state, "open", `${o.id}.json`));
    expect(now.turn).toBe("owner");
    expect(now.messages.at(-1)).toMatchObject({ from: "dispatcher", text: "No thread covers saving.", model: "m", effort: "medium" });
  });

  test("an owner's card handed to a thread: that thread may reply, another may not", () => {
    const state = dir();
    const store = new CardStore(state);
    const o = store.file(
      agentCard({ from: null, kind: null, origin: "owner", party: "dispatcher", turn: "dispatcher", question: "where does saving go?", options: [], pick: null }),
      at(0),
    );
    expect(store.handTo(o.id, EIGHT).ok).toBe(true);
    let now: Card = readJson(join(state, "open", `${o.id}.json`));
    expect(now.party).toBe("thread");
    expect(now.from?.pane).toBe(8);
    expect(now.origin).toBe("owner");
    expect(store.reply(o.id, { text: "from seven" }, SEVEN, at(1)).ok).toBe(false);
    expect(store.reply(o.id, { text: "I have it: slots under saves/." }, EIGHT, at(2)).ok).toBe(true);
    now = readJson(join(state, "open", `${o.id}.json`));
    expect(now.messages.map(m => [m.from, m.text])).toEqual([["agent", "I have it: slots under saves/."]]);
  });

  test("resolve moves an open card to resolved/ with nothing sent; reopen brings it back with the owner to move", () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    expect(store.resolve(c.id, at(1)).ok).toBe(true);
    expect(allFiles(state)).toEqual([`resolved/${c.id}.json`]);
    expect(readJson(join(state, "resolved", `${c.id}.json`)).messages).toEqual([]);
    expect(store.reopen(c.id, at(2)).ok).toBe(true);
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);
    const now: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(now.turn).toBe("owner");
    expect(now.reopened_at).toEqual([at(2).toISOString()]);
  });

  test("resolved({sinceMs, limit}) reads resolved cards newest first", () => {
    const store = new CardStore(dir());
    const ids = [1, 2, 3].map(i => {
      const c = store.file(agentCard({ question: `q${i}?` }), at(0));
      store.say(c.id, `a${i}`, { resolve: true }, at(i * 10));
      return c.id;
    });
    expect(store.resolved().map(c => c.id)).toEqual([ids[2], ids[1], ids[0]]);
    expect(store.resolved({ limit: 2 }).map(c => c.id)).toEqual([ids[2], ids[1]]);
    expect(store.resolved({ sinceMs: at(20).getTime() }).map(c => c.id)).toEqual([ids[2], ids[1]]);
  });
});

describe("an owner's priority tag", () => {
  test("survives the agent's replies, resolving and reopening", () => {
    const state = dir();
    const store = new CardStore(state);
    // An approval files as high; the owner lowers it.
    const c = store.file(agentCard({ kind: "approval", question: "Delete the old saves?", priority: "high" }), at(0));
    expect(store.retag(c.id, "low").ok).toBe(true);
    const read = () => store.find(c.id)!.card;
    expect(read()).toMatchObject({ priority: "low", priority_by: "owner" });

    store.say(c.id, "why?", { wantsReply: true }, at(1));
    store.reply(c.id, { text: "they are from the old format" }, SEVEN, at(2));
    expect(read()).toMatchObject({ priority: "low", priority_by: "owner" });
    store.say(c.id, "ok", { resolve: true }, at(3));
    store.reply(c.id, { text: "one more thing" }, SEVEN, at(4)); // reopens
    expect(store.find(c.id)!.where).toBe("open");
    expect(read()).toMatchObject({ priority: "low", priority_by: "owner" });
    store.resolve(c.id, at(5));
    store.reopen(c.id, at(6));
    expect(read()).toMatchObject({ priority: "low", priority_by: "owner" });
  });
});

describe("old files", () => {
  const oldItem = (over: Record<string, unknown> = {}) => ({
    id: "20261201-old01",
    created: at(0).toISOString(),
    from: SEVEN,
    kind: "look",
    question: "Old question?",
    options: [{ label: "A", line: "a" }],
    pick: { label: "A", why: "w" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    ...over,
  });

  function put(state: string, folder: string, v: { id: string }) {
    mkdirSync(join(state, folder), { recursive: true });
    const p = join(state, folder, `${v.id}.json`);
    writeFileSync(p, JSON.stringify(v, null, 2));
    return p;
  }

  test("an old item loads as an agent's card with the owner to move; an approval is high, anything else normal", () => {
    const look = normalize(oldItem())!;
    expect(look).toMatchObject({ origin: "agent", party: "thread", turn: "owner", messages: [], priority: "normal", priority_by: "agent" });
    expect(look.question).toBe("Old question?");
    const appr = normalize(oldItem({ kind: "approval" }))!;
    expect(appr).toMatchObject({ priority: "high", priority_by: "agent" });
    for (const k of ["chore", "direction"]) expect(normalize(oldItem({ kind: k }))!.priority).toBe("normal");
  });

  test("a resolved old item's answer shows as one owner message", () => {
    const c = normalize(oldItem({ answer: "A, keep it", answered_at: at(5).toISOString(), reached: true, sent_to: "main" }))!;
    expect(c.messages).toHaveLength(1);
    expect(c.messages[0]).toMatchObject({ from: "owner", text: "A, keep it" });
  });

  test("normalize leaves the object it was given as it was", () => {
    const v = oldItem({ answer: "x", answered_at: at(5).toISOString() });
    const copy = structuredClone(v);
    normalize(v);
    expect(v).toEqual(copy);
  });

  test("reading old files through the store never rewrites them", () => {
    const state = dir();
    const openP = put(state, "open", oldItem());
    const resP = put(state, "resolved", oldItem({ id: "20261201-old02", answer: "B", answered_at: at(5).toISOString(), reached: true, sent_to: "main" }));
    mkdirSync(join(state, "withdrawn"), { recursive: true });
    const before = [openP, resP].map(p => ({ text: readFileSync(p, "utf8"), mtime: statSync(p).mtimeMs }));

    const store = new CardStore(state);
    expect(store.open().map(c => c.id)).toEqual(["20261201-old01"]);
    expect(store.get("20261201-old01")!.turn).toBe("owner");
    expect(store.find("20261201-old02")!.where).toBe("resolved");
    expect(store.resolved().map(c => c.id)).toEqual(["20261201-old02"]);
    store.count(at(10).getTime());

    const after = [openP, resP].map(p => ({ text: readFileSync(p, "utf8"), mtime: statSync(p).mtimeMs }));
    expect(after).toEqual(before);
  });

  test("a reply to a resolved old item opens it again, its old answer kept as the first message", () => {
    const state = dir();
    put(state, "resolved", oldItem({ answer: "A, keep it", answered_at: at(5).toISOString(), reached: true, sent_to: "main" }));
    mkdirSync(join(state, "open"), { recursive: true });
    mkdirSync(join(state, "withdrawn"), { recursive: true });
    const store = new CardStore(state);
    expect(store.reply("20261201-old01", { text: "kept; one follow-up" }, SEVEN, at(6)).ok).toBe(true);
    expect(allFiles(state)).toEqual(["open/20261201-old01.json"]);
    const c: Card = readJson(join(state, "open", "20261201-old01.json"));
    expect(c.messages.map(m => [m.from, m.text])).toEqual([
      ["owner", "A, keep it"],
      ["agent", "kept; one follow-up"],
    ]);
  });
});

// ---- two processes at once ----

const CARDS_TS = resolve(import.meta.dir, "cards.ts");

/** Starts `n` child processes that each make one change to card `id` at the same moment. */
async function racers(state: string, id: string, jobs: { mode: "reply" | "note"; text: string }[]) {
  const scripts = dir();
  const script = join(scripts, "racer.ts");
  writeFileSync(
    script,
    `import { CardStore } from ${JSON.stringify(CARDS_TS)};
const [dir, id, mode, text, startAt] = process.argv.slice(2);
const store = new CardStore(dir);
const wait = Number(startAt) - Date.now();
if (wait > 0) await Bun.sleep(wait);
const asker = { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "thread 7" };
const r = mode === "note" ? store.note(id, text) : store.reply(id, { text }, asker);
console.log(JSON.stringify(r.ok ? { ok: true } : { ok: false, why: r.why }));
`,
  );
  // A shared start time, so the changes overlap; correctness does not depend on it.
  const startAt = Date.now() + 800;
  const procs = jobs.map(j => Bun.spawn([process.execPath, script, state, id, j.mode, j.text, String(startAt)], { stdout: "pipe", stderr: "pipe" }));
  const killer = setTimeout(() => procs.forEach(p => p.kill()), 20_000);
  try {
    return await Promise.all(
      procs.map(async p => {
        const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
        return { code, out: out.trim(), err };
      }),
    );
  } finally {
    clearTimeout(killer);
  }
}

describe("two processes changing one card at the same moment", () => {
  test("replies and notes from six processes on an open card are all kept, once each, in one file", async () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    const jobs = Array.from({ length: 6 }, (_, i) => ({ mode: (i % 2 ? "note" : "reply") as "reply" | "note", text: `change ${i}` }));
    const res = await racers(state, c.id, jobs);
    for (const r of res) {
      expect(r.code).toBe(0);
      expect(r.out).toBe(JSON.stringify({ ok: true }));
    }
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);
    const now: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(now.messages.map(m => m.text).sort()).toEqual(jobs.map(j => j.text).sort());
  }, 30_000);

  test("four replies racing on a resolved card: it opens once, every reply is kept, no second card", async () => {
    const state = dir();
    const store = new CardStore(state);
    const c = store.file(agentCard(), at(0));
    store.say(c.id, "B", { resolve: true }, at(1));
    const jobs = Array.from({ length: 4 }, (_, i) => ({ mode: "reply" as const, text: `follow-up ${i}` }));
    const res = await racers(state, c.id, jobs);
    for (const r of res) expect(r.out).toBe(JSON.stringify({ ok: true }));
    expect(allFiles(state)).toEqual([`open/${c.id}.json`]);
    const now: Card = readJson(join(state, "open", `${c.id}.json`));
    expect(now.messages[0]).toMatchObject({ from: "owner", text: "B" });
    expect(now.messages.slice(1).map(m => m.text).sort()).toEqual(jobs.map(j => j.text).sort());
    expect(now.reopened_at).toHaveLength(1);
  }, 30_000);
});

// ---- what a thread receives ----

describe("what a thread receives", () => {
  const ID = "20261208-abcde";
  const card = (over: Partial<Card> = {}): Card => ({
    ...(agentCard({ question: "Which sky?" }) as Card),
    id: ID,
    origin: "agent",
    party: "thread",
    priority: "normal",
    priority_by: "agent",
    messages: [],
    turn: "owner",
    ...over,
  });
  const RESOLVED = `(Resolved, no reply needed. To come back on it: whistle reply ${ID} "…")`;
  const WANTED = `(Reply on the card, not here: whistle reply ${ID} "…")`;
  // Words a careless builder would trim, collapse, quote or escape.
  const WORDS = '  B, but "darker" -- $HOME `x`\n\nsecond paragraph\twith a tab  ';

  test("the two reply lines, word for word", () => {
    expect(replyLine(ID, false)).toBe(RESOLVED);
    expect(replyLine(ID, true)).toBe(WANTED);
  });

  test("the first answer names the question; the owner's words are kept exactly; the last line follows whether a reply is wanted", () => {
    expect(cardMessage(card(), WORDS, { wantsReply: false })).toBe(`[whistle card ${ID}] Answer to your question "Which sky?": ${WORDS}\n${RESOLVED}`);
    expect(cardMessage(card(), WORDS, { wantsReply: true })).toBe(`[whistle card ${ID}] Answer to your question "Which sky?": ${WORDS}\n${WANTED}`);
  });

  test("a later message on the card leaves out the question part", () => {
    const later = card({
      messages: [
        { at: at(1).toISOString(), from: "owner", text: "why violet?", wants_reply: true, reached: true },
        { at: at(2).toISOString(), from: "agent", text: "It matches the logo." },
      ],
    });
    const m = cardMessage(later, WORDS, { wantsReply: false });
    expect(m).toBe(`[whistle card ${ID}] ${WORDS}\n${RESOLVED}`);
    expect(m).not.toContain("Answer to your question");
  });

  test("an owner's card handed to a thread sends the words alone, then the reply line", () => {
    const handed = card({ origin: "owner", party: "thread", kind: null, question: "where does saving go?", options: [], pick: null, from: SEVEN });
    expect(cardMessage(handed, WORDS, { wantsReply: true })).toBe(`[whistle card ${ID}] ${WORDS}\n${WANTED}`);
  });
});

describe("checking what an agent sends", () => {
  test("ask: priority is normal by default, low and high are taken as given, an unknown word is refused", () => {
    const base = { kind: "chore", question: "Log in to the store page." };
    const def = buildCard(base, SEVEN, at(0), () => true);
    expect(def.ok && def.card.priority).toBe("normal");
    const low = buildCard({ ...base, priority: "low" }, SEVEN, at(0), () => true);
    expect(low.ok && low.card.priority).toBe("low");
    expect(buildCard({ ...base, priority: "high" }, SEVEN, at(0), () => true).ok).toBe(false);
    const high = buildCard({ ...base, priority: "high", blocks: "the store upload" }, SEVEN, at(0), () => true);
    expect(high.ok && high.card.priority).toBe("high");
    expect(buildCard({ ...base, priority: "urgent", blocks: "x" }, SEVEN, at(0), () => true).ok).toBe(false);
  });

  test("reply: line breaks kept; empty refused; at most MAX_REPLY characters", () => {
    const r = buildReply({ text: "one\n\ntwo" });
    expect(r.ok && r.message.text).toBe("one\n\ntwo");
    expect(buildReply({ text: "" }).ok).toBe(false);
    expect(buildReply({ text: "x".repeat(MAX_REPLY) }).ok).toBe(true);
    expect(buildReply({ text: "x".repeat(MAX_REPLY + 1) }).ok).toBe(false);
  });

  test("the choices a digit picks from are the newest set an agent sent, else the question's", () => {
    const store = new CardStore(dir());
    const c = store.file(agentCard(), at(0));
    expect(currentChoices(store.get(c.id)!).options.map(o => o.label)).toEqual(["A", "B"]);
    const reply = buildReply({ text: "Three now:", options: ["C: navy", "D: black", "E: teal"], pick: "D", why: "reads at night" });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    store.reply(c.id, reply.message, SEVEN, at(1));
    store.say(c.id, "hmm", { wantsReply: true }, at(2));
    store.reply(c.id, { text: "no new choices here" }, SEVEN, at(3));
    const now = currentChoices(store.get(c.id)!);
    expect(now.options).toEqual([
      { label: "C", line: "navy" },
      { label: "D", line: "black" },
      { label: "E", line: "teal" },
    ]);
    expect(now.pick).toEqual({ label: "D", why: "reads at night" });
  });
});
