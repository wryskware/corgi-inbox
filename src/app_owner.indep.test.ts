// Independent tests of the cards you open (docs/design/PLAN-redesign.md: the dispatcher
// "answers on the card ... proposes one action to confirm", "Nothing is sent
// ... without a key", the second mock-up and its keys, and the build
// contract's "The dispatcher" and "The screen"), driven through `App` with raw
// terminal bytes. Also the old tab's rules for routing: nothing is sent while
// a dispatcher call or a send is in flight, a late answer after Esc does not
// come back, a new thread's prompt never goes on a command line, and a gone
// thread's answer is never messaged into the old pane.
// Fakes only (test/indep_harness.ts). The model is answered by hand; the ids
// in its answers (T1, W2, F2, P2, C1) are read from the prompt it was given.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readLaunch } from "./send";
import {
  ALT_ENTER,
  CTRL_S,
  DOWN,
  ENTER,
  ESC,
  LEFT,
  RIGHT,
  TAB,
  WORKSPACES,
  click,
  cleanAll,
  harness,
  idFor,
  ok,
  proposal,
  refused,
  settle,
  until,
  type Harness,
} from "../test/indep_harness";

afterEach(cleanAll);

const replyLine = (id: string) => `(Reply on the card, not here: whistle reply ${id} "…")`;
const flat = (s: string) => s.replace(/[│┌┐└┘─\s]+/g, " ");

/** Types on the bottom line (no card open) and presses Enter: files your card and asks the dispatcher. */
async function ask(h: Harness, words: string) {
  await h.keys(words);
  await h.keys(ENTER);
  await until("the dispatcher call", () => h.modelCalls.length > 0);
  const [card] = h.store.open().filter(c => c.origin === "owner");
  return card;
}

/** Opens a card from the list, wherever focus is. */
async function openCard(h: Harness, id: string) {
  if (h.openId() === id) return;
  if (h.openId()) await h.keys(ESC);
  for (let i = 0; i < 12 && h.app.view().selected !== `card:${id}`; i++) await h.keys(DOWN);
  expect(h.app.view().selected).toBe(`card:${id}`);
  await h.keys(ENTER);
  expect(h.openId()).toBe(id);
}

describe("the bottom line asks the dispatcher; nothing is sent without your key", () => {
  test("Enter in a burst files one card and makes one call on the dispatcher's model; nothing reaches a thread", async () => {
    const h = harness();
    await h.ready();
    expect(h.openId()).toBeNull();
    await h.keys("we need a proper save system: slots plus autosave");
    await h.keys(ENTER + ENTER + ENTER);
    await settle(6);
    expect(h.modelCalls).toHaveLength(1);
    expect(h.modelCalls[0].req.model).toBe("model-dispatch"); // the presets file's dispatcher, not a guess
    const mine = h.store.open();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ origin: "owner", party: "dispatcher", question: "we need a proper save system: slots plus autosave" });
    expect(h.corgi.writes()).toEqual([]);
  });

  test("the dispatcher's answer and proposals are kept on the card and survive a restart; only Enter there forwards", async () => {
    const h = harness();
    await h.ready();
    const card = await ask(h, "who owns the fog at dawn?");
    const req = h.modelCalls[0].req;
    h.modelCalls[0].resolve({ say: "The check-in thread listed it.", proposals: [proposal({ kind: "forward", target: idFor(req.prompt, "T", "Weekly check-in"), text: "who owns the fog at dawn?" })] });
    await until("the answer to be stored", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    expect(h.corgi.writes()).toEqual([]); // a proposal alone sends nothing

    // A restart: a new tab on the same state folder.
    const again = harness({ state: h.state });
    again.corgi.hold = false;
    await again.ready();
    await openCard(again, card.id);
    expect(flat(again.sink.text())).toContain("The check-in thread listed it.");
    expect(flat(again.sink.text())).toContain("Weekly check-in");
    for (const k of [TAB, "\x1b[A", DOWN, "\x1b[A"]) await again.keys(k);
    expect(again.corgi.messages()).toHaveLength(0); // no key but Enter carries it out
    await again.keys(ENTER);
    await until("the forward", () => again.corgi.messages().length === 1);
    expect(again.modelCalls).toHaveLength(0); // the stored proposal, not a new call
    const m = again.corgi.messages()[0];
    expect(m.args).toEqual(["message", "8", "--stdin"]);
    expect(m.stdin).toBe(`[whistle card ${card.id}] who owns the fog at dawn?\n${replyLine(card.id)}`);
    await until("the card to be handed over", () => again.store.get(card.id)?.party === "thread");
    const after = again.store.get(card.id)!;
    expect(after.from?.pane).toBe(8);
    expect(after.turn).toBe("agent");
  });

  for (const [name, key] of [
    ["Alt+Enter", ALT_ENTER],
    ["Ctrl+S", CTRL_S],
  ] as const)
    test(`${name} with an empty input on your card does not carry out the proposal (only Enter does)`, async () => {
      const h = harness();
      h.corgi.hold = false;
      await h.ready();
      const card = await ask(h, "who owns the fog?");
      h.modelCalls[0].resolve({ say: "", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Lake drawdown"), text: "who owns the fog?" })] });
      await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
      await h.keys(key);
      await settle(8);
      expect(h.corgi.writes()).toEqual([]);
      expect(h.store.get(card.id)?.party).toBe("dispatcher");
    });

  test("↓ highlights the second proposal and Enter carries out that one only", async () => {
    const h = harness();
    h.corgi.hold = false;
    await h.ready();
    const card = await ask(h, "which thread owns the reeds?");
    const p = h.modelCalls[0].req.prompt;
    h.modelCalls[0].resolve({
      say: "Either.",
      proposals: [
        proposal({ target: idFor(p, "T", "Lake drawdown"), text: "which thread owns the reeds?" }),
        proposal({ target: idFor(p, "T", "Weekly check-in"), text: "which thread owns the reeds?" }),
      ],
    });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    h.app.draw();
    await h.keys(DOWN);
    await h.keys(ENTER);
    await until("the forward", () => h.corgi.messages().length >= 1);
    await settle(6);
    expect(h.corgi.messages().map(m => m.args)).toEqual([["message", "8", "--stdin"]]);
  });

  test("with text in the input, Enter asks the dispatcher again with it; the proposal is not carried out", async () => {
    const h = harness();
    await h.ready();
    const card = await ask(h, "where do the reeds go?");
    const p = h.modelCalls[0].req.prompt;
    h.modelCalls[0].resolve({ say: "Lake.", proposals: [proposal({ target: idFor(p, "T", "Lake drawdown"), text: "where do the reeds go?" })] });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    await h.keys("no, I mean the colours");
    await h.keys(ENTER);
    await until("a second call", () => h.modelCalls.length === 2);
    expect(h.modelCalls[1].req.prompt).toContain("no, I mean the colours");
    expect(h.corgi.writes()).toEqual([]);
    expect(h.store.get(card.id)!.messages.some(m => m.from === "owner" && m.text === "no, I mean the colours")).toBe(true);
  });

  test("words the dispatcher wrote are shown whole before anything is sent, and then sent exactly", async () => {
    const h = harness({ columns: 60 });
    h.corgi.hold = false;
    await h.ready();
    const card = await ask(h, "tell the lake thread to plan saving");
    const written =
      "Please plan a save system for the drawdown level: three manual slots plus an autosave at each sluice, and say which of the existing checkpoints it replaces before touching any code.";
    h.modelCalls[0].resolve({ say: "I wrote it out for you.", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Lake drawdown"), text: written })] });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    h.app.draw();
    // Before any message goes, the whole text has been on screen.
    let shown = flat(h.sink.text()).includes(written);
    for (let i = 0; i < 3 && h.corgi.messages().length === 0; i++) {
      await h.keys(ENTER);
      if (h.corgi.messages().length === 0) shown ||= flat(h.sink.text()).includes(written);
    }
    await until("the send", () => h.corgi.messages().length === 1);
    expect(shown).toBe(true);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${card.id}] ${written}\n${replyLine(card.id)}`);
  });
});

describe("a dispatcher call in flight", () => {
  test("an answer that arrives after Esc does not come back, and no Enter sends on it", async () => {
    const h = harness();
    h.corgi.hold = false;
    await h.ready();
    const card = await ask(h, "about the clouds");
    await h.keys(ESC);
    h.modelCalls[0].resolve({ say: "Late.", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Lake drawdown"), text: "about the clouds" })] });
    await settle(8);
    expect((h.store.get(card.id)?.messages ?? []).filter(m => m.from === "dispatcher" && (m.proposals?.length ?? 0) > 0)).toEqual([]);
    await openCard(h, card.id);
    await h.keys(ENTER + ENTER);
    await settle(6);
    expect(h.corgi.messages()).toHaveLength(0);
  });

  test("keys are not blocked: while it looks you can open an agent's card and answer it; the answer lands on your card after", async () => {
    const h = harness();
    h.corgi.hold = false;
    const theirs = h.file(7, { question: "Shoreline or inlet?" });
    await h.ready();
    await h.keys(ESC); // the agent's card opened at start; back to the list
    const mine = await ask(h, "who owns the fog?");
    expect(h.store.open().find(c => c.id === mine.id)).toBeTruthy();
    // Go to the agent's card by a click on its line, not by Esc.
    h.app.draw();
    const row = h.sink.row("Shoreline or inlet?");
    expect(row).toBeGreaterThanOrEqual(0);
    await h.keys(click(6, row + 1));
    expect(h.openId()).toBe(theirs.id);
    await h.keys("inlet" + ENTER);
    await until("the answer to the agent", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);

    h.modelCalls[0].resolve({ say: "Nobody yet.", proposals: [] });
    await until("the dispatcher's answer on your card", () => (h.store.get(mine.id)?.messages ?? []).some(m => m.from === "dispatcher" && m.text.includes("Nobody yet.")));
    expect(h.corgi.messages()).toHaveLength(1);
  });

  test("Enter pressed while a forward is being sent delivers once", async () => {
    const h = harness();
    await h.ready();
    const card = await ask(h, "ship it");
    h.modelCalls[0].resolve({ say: "", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Lake drawdown"), text: "ship it" })] });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    await h.keys(ENTER + ENTER + ENTER);
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    h.corgi.held[0].resolve(ok());
    await settle(6);
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
  });
});

describe("a new thread from a proposal", () => {
  test("← → change the preset on screen; Enter starts it in the proposal's folder on that preset, the prompt only in the outbox; the card resolves with a note", async () => {
    const h = harness();
    await h.ready();
    const words = `--model x "quoted" $(rm -rf ~) 日本語: plan a save system`;
    const card = await ask(h, words);
    const p = h.modelCalls[0].req.prompt;
    h.modelCalls[0].resolve({
      say: "No thread covers saving.",
      proposals: [
        proposal({
          kind: "new_thread",
          workspace: idFor(p, "W", '"second"'),
          folder: idFor(p, "F", WORKSPACES[1].cwd),
          preset: idFor(p, "P", "Beta high"),
          text: words,
          reason: "a new system",
        }),
      ],
    });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    h.app.draw();
    expect(h.sink.text()).toContain("Beta high"); // the suggested preset is named before anything starts
    await h.keys(RIGHT);
    expect(h.sink.text()).toContain("Gamma max");
    expect(h.corgi.writes()).toEqual([]);
    await h.keys(ENTER);
    await until("the new tab", () => h.corgi.calls.some(c => c.args[0] === "tab"));
    await settle(6);

    expect(h.corgi.messages()).toHaveLength(0);
    const tab = h.corgi.calls.filter(c => c.args[0] === "tab");
    expect(tab).toHaveLength(1);
    expect(tab[0].args[1]).toBe("new");
    expect(tab[0].args.some(a => a.includes(WORKSPACES[1].cwd))).toBe(true);
    const line = tab[0].args.join(" ");
    for (const piece of ["$(rm", "quoted", "日本語", "plan a save"]) expect(line).not.toContain(piece);

    const files = h.outboxFiles();
    expect(files).toHaveLength(1);
    const launch = readLaunch(readFileSync(files[0], "utf8"));
    expect(launch.prompt).toBe(words);
    expect(launch.agent).toBe("claude");
    const at = (flag: string) => launch.args[launch.args.indexOf(flag) + 1];
    expect(at("--model")).toBe("model-gamma");
    expect(at("--effort")).toBe("max");

    await until("the card to resolve", () => h.where(card.id) === "resolved");
    const done = h.store.find(card.id)!.card;
    expect(done.messages.some(m => m.from === "note")).toBe(true);
  });

  test("← goes the other way: from the suggested preset to the one before it", async () => {
    const h = harness();
    await h.ready();
    const card = await ask(h, "start the shader work");
    const p = h.modelCalls[0].req.prompt;
    h.modelCalls[0].resolve({
      say: "",
      proposals: [proposal({ kind: "new_thread", workspace: idFor(p, "W", '"main"'), folder: idFor(p, "F", WORKSPACES[0].cwd), preset: idFor(p, "P", "Beta high"), text: "start the shader work" })],
    });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    await h.keys(LEFT);
    await h.keys(ENTER);
    await until("the outbox file", () => h.outboxFiles().length === 1);
    const launch = readLaunch(readFileSync(h.outboxFiles()[0], "utf8"));
    expect(launch.args[launch.args.indexOf("--model") + 1]).toBe("model-alpha");
  });
});

describe("reopen a resolved card", () => {
  test("Enter brings it back with its history and your words on it, and resolves your card", async () => {
    const h = harness();
    h.corgi.hold = false;
    const old = h.file(7, { question: "Where do the reeds go?" });
    expect(h.store.say(old.id, "on the south bank", { resolve: true, reached: true }).ok).toBe(true);
    await h.ready();
    const words = "about the reeds: put them on the north bank after all";
    const card = await ask(h, words);
    const p = h.modelCalls[0].req.prompt;
    h.modelCalls[0].resolve({ say: "That was settled on a card.", proposals: [proposal({ kind: "reopen", target: idFor(p, "C", "Where do the reeds go?"), text: words })] });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    await h.keys(ENTER);
    await until("the old card to reopen", () => h.where(old.id) === "open");
    await until("your card to resolve", () => h.where(card.id) === "resolved");
    const back = h.store.get(old.id)!;
    expect(back.question).toBe("Where do the reeds go?");
    const texts = back.messages.map(m => m.text);
    expect(texts).toContain("on the south bank");
    expect(texts.some(t => t.includes(words))).toBe(true);
    expect(texts.indexOf("on the south bank")).toBeLessThan(texts.findIndex(t => t.includes(words)));
    expect(back.reopened_at?.length ?? 0).toBeGreaterThan(0);
  });
});

describe("straight to a thread, with no model call", () => {
  test("@name on the bottom line reaches that thread with your words only", async () => {
    const h = harness();
    await h.ready();
    await h.keys("@weekly hello there, are the bosses cut?");
    await h.keys(ENTER + ENTER);
    await until("the message", () => h.corgi.messages().length >= 1);
    await settle(6);
    expect(h.modelCalls).toHaveLength(0);
    const m = h.corgi.messages();
    expect(m).toHaveLength(1);
    expect(m[0].args).toEqual(["message", "8", "--stdin"]);
    const [card] = h.store.open().concat(h.store.resolved({}));
    expect(card).toBeTruthy();
    const [first, last, ...rest] = m[0].stdin!.split("\n");
    expect(first).toBe(`[whistle card ${card.id}] hello there, are the bosses cut?`);
    expect(rest).toEqual([]);
    expect(last).toMatch(new RegExp(`^\\((Reply on the card, not here|Resolved, no reply needed\\. To come back on it): whistle reply ${card.id} "…"\\)$`));
    expect(card.party).toBe("thread");
    expect(card.from?.pane).toBe(8);
  });

  test("typing on a waiting thread's line that has no card reaches that thread, and nothing goes before Enter", async () => {
    const h = harness({
      threads: [
        { pane: 7, title: "Lake drawdown" },
        { pane: 9, title: "Rig export", section: "ready", needs_input: true },
      ],
    });
    await h.ready();
    for (let i = 0; i < 10 && h.app.view().selected !== "thread:pane:9"; i++) await h.keys(DOWN);
    expect(h.app.view().selected).toBe("thread:pane:9");
    await h.keys("start the walk cycles");
    expect(h.corgi.messages()).toHaveLength(0);
    await h.keys(ENTER + ENTER);
    await until("the message", () => h.corgi.messages().length >= 1);
    await settle(6);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "9", "--stdin"]);
    expect(h.corgi.messages()[0].stdin!.split("\n")[0]).toMatch(/^\[whistle card \S+\] start the walk cycles$/);
  });
});

describe("a thread that is gone", () => {
  const live = [{ pane: 7, title: "Lake drawdown" }];

  test("the answer is not messaged to the old pane; it goes through the dispatcher's proposal, and the card ends only once that send succeeds", async () => {
    const h = harness({ threads: live });
    const c = h.file(9, { question: "Which sky colour?" });
    await h.ready();
    await openCard(h, c.id);
    expect(flat(h.sink.text())).toMatch(/gone/i);
    // No agent is on its topic: Enter proposes a new thread on it with no model call; Ctrl+O there asks the dispatcher.
    await h.keys("violet" + ENTER);
    expect(h.modelCalls).toHaveLength(0);
    await h.keys("\x0f");
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    expect(h.corgi.messages()).toHaveLength(0);
    h.modelCalls[0].resolve({ say: "The lake thread can take it.", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Lake drawdown"), text: "violet" })] });
    await until("the answer", () => (h.store.get(c.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    expect(h.corgi.messages()).toHaveLength(0); // a proposal alone sends nothing
    await h.keys(ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toContain("violet");
    // Not closed or handed over before the send succeeds.
    expect(h.where(c.id)).toBe("open");
    expect(h.store.get(c.id)!.from?.pane).toBe(9);
    h.corgi.held[0].resolve(ok());
    // Its end: resolved, or handed to the thread that took the words (the plan's "The model").
    await until("the card to close or be handed over", () => h.where(c.id) !== "open" || h.store.get(c.id)?.from?.pane === 7);
    const after = h.store.find(c.id)!.card;
    expect(after.messages.some(m => m.from === "owner" && m.text === "violet" && m.reached === true)).toBe(true);
    expect(h.corgi.messages().every(m => m.args[1] !== "9")).toBe(true);
  });

  test("a refused send on the proposal leaves the card open", async () => {
    const h = harness({ threads: live });
    const c = h.file(9);
    await h.ready();
    await openCard(h, c.id);
    await h.keys("violet" + ENTER + "\x0f");
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    h.modelCalls[0].resolve({ say: "", proposals: [proposal({ target: idFor(h.modelCalls[0].req.prompt, "T", "Lake drawdown"), text: "violet" })] });
    await until("the answer", () => (h.store.get(c.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    await h.keys(ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    h.corgi.held[0].resolve(refused("AgentBusy"));
    await settle(8);
    expect(h.where(c.id)).toBe("open");
    expect(h.store.get(c.id)!.from?.pane).toBe(9); // not handed to a thread that did not take it
  });

  test("the pane lives on but runs another conversation: nothing is messaged into it", async () => {
    const h = harness({ threads: [{ pane: 7, title: "Lake drawdown", session: "s-new" }] });
    const c = h.file(7, { from: { ...h.asker(7), session: "s-old", title: "earlier talk" } });
    await h.ready();
    await openCard(h, c.id);
    await h.keys("violet" + ENTER + ENTER + ALT_ENTER + CTRL_S);
    await settle(8);
    expect(h.corgi.messages()).toHaveLength(0);
  });
});
