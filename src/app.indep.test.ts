// Independent tests of the tab (docs/design/PLAN-redesign.md, "Decided by the user", "Called by
// the planner", the screen's keys, and the build contract's "The card", "Order
// and views" and "The screen"), driven through `App` with raw terminal bytes:
// an agent's card, the send rule, and the order after a send. Expectations come
// from the plan and the old tab's rules, not from the code.
// Fakes only (test/indep_harness.ts): a recording Corgi that holds `message`
// calls, a hand-answered model, a real CardStore in a temporary folder.
import { afterEach, describe, expect, test } from "bun:test";
import {
  ALT_ENTER,
  BACKSPACE,
  CTRL_S,
  DOWN,
  ENTER,
  ESC,
  PERSON_WORDS,
  UP,
  cleanAll,
  harness,
  ok,
  paste,
  refused,
  settle,
  until,
} from "../test/indep_harness";

afterEach(cleanAll);

const resolvedLine = (id: string) => `(Resolved, no reply needed. To come back on it: whistle reply ${id} "…")`;
const replyLine = (id: string) => `(Reply on the card, not here: whistle reply ${id} "…")`;

// Leading `--`, quotes, a command substitution, backticks, a backslash, new
// lines and a blank line, non-ASCII and emoji: none of it may change on the
// way. It arrives as a paste (a new line typed as a key is a key) followed by
// typed words.
const PASTED = `--force "quoted" 'single' $(rm -rf ~) \`id\` \\n\n\nünïcödé 日本語 🐕 — ok\n`;
const TYPED = "last words";
const AWKWARD = PASTED + TYPED;

describe("an agent's card: Enter sends the words, unchanged, once, and resolves", () => {
  test("typed words, Enter pressed in a burst and again while the send runs: one message, exactly the plan's frame", async () => {
    const h = harness();
    const c = h.file(7, { question: "Stop at the shoreline or run to the inlet?" });
    await h.ready();
    expect(h.openId()).toBe(c.id); // the only card is open at start

    await h.keys(paste(PASTED));
    await h.keys(TYPED);
    expect(h.corgi.messages()).toHaveLength(0); // typing and pasting alone send nothing
    await h.keys(ENTER + ENTER + ENTER);
    await h.keys(ENTER + ALT_ENTER + CTRL_S); // still sending
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    expect(m.stdin).toBe(`[whistle card ${c.id}] Answer to your question "Stop at the shoreline or run to the inlet?": ${AWKWARD}\n${resolvedLine(c.id)}`);
    expect(h.where(c.id)).toBe("open"); // not resolved before Corgi takes it

    h.corgi.held[0].resolve(ok("messaged pane 7\n"));
    await until("the card to resolve", () => h.where(c.id) === "resolved");
    const done = h.store.find(c.id)!.card;
    const mine = done.messages.filter(x => x.from === "owner");
    expect(mine).toHaveLength(1);
    expect(mine[0].text).toBe(AWKWARD); // the stored words are the typed words
    expect(mine[0].reached).toBe(true);

    await h.keys(ENTER + ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
  });

  test("byte for byte: a pasted tab and trailing spaces arrive unchanged", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    const words = "col1\tcol2\nval1\tval2  ";
    await h.keys(paste(words));
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": ${words}\n${resolvedLine(c.id)}`);
  });

  test("a digit with the input empty picks that option, and Enter sends it", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    await h.keys("2");
    expect(h.corgi.messages()).toHaveLength(0); // a pick alone sends nothing
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const body = h.corgi.messages()[0].stdin!.split("\n")[0];
    // The frame is the plan's; the pick may go as its label or as "label: line".
    expect([`B`, `B: the second way`].map(a => `[whistle card ${c.id}] Answer to your question "${c.question}": ${a}`)).toContain(body);
  });

  test("a digit typed after other text is text, not a pick", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    await h.keys("give me 2");
    await h.keys(ENTER);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": give me 2\n${resolvedLine(c.id)}`);
  });

  test("Enter with nothing typed and nothing picked sends nothing and keeps the card", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    await h.keys(ENTER + ENTER);
    expect(h.corgi.messages()).toHaveLength(0);
    expect(h.where(c.id)).toBe("open");
  });

  for (const [name, key] of [
    ["Alt+Enter", ALT_ENTER],
    ["Ctrl+S", CTRL_S],
  ] as const)
    test(`${name} sends with a reply wanted and keeps the card open with the agent to move`, async () => {
      const h = harness();
      h.corgi.hold = false;
      const c = h.file(7);
      await h.ready();
      await h.keys("does the marsh come back by itself?");
      await h.keys(key);
      await until("the send", () => h.corgi.messages().length === 1);
      expect(h.corgi.messages()[0].stdin).toBe(
        `[whistle card ${c.id}] Answer to your question "${c.question}": does the marsh come back by itself?\n${replyLine(c.id)}`,
      );
      await until("the card to record the send", () => (h.store.get(c.id)?.messages.length ?? 0) > 0);
      const after = h.store.get(c.id)!;
      expect(h.where(c.id)).toBe("open");
      expect(after.turn).toBe("agent");
      expect(after.messages.at(-1)).toMatchObject({ from: "owner", text: "does the marsh come back by itself?", wants_reply: true, reached: true });
    });

  test("a second message on a card leaves out the question part and keeps the label", async () => {
    const h = harness();
    h.corgi.hold = false;
    const c = h.file(7);
    await h.ready();
    await h.keys("first words" + ALT_ENTER);
    await until("the first send to be recorded", () => h.store.get(c.id)?.turn === "agent");
    h.store.reply(c.id, { text: "Fair. What about the sluice?" }, h.asker(7));
    h.app.loadCards();
    await settle();
    // Back to the card (it may have stayed open; Esc then Enter opens the focused line otherwise).
    if (h.openId() !== c.id) {
      for (let i = 0; i < 6 && h.app.view().selected !== `card:${c.id}`; i++) await h.keys(DOWN);
      await h.keys(ENTER);
    }
    expect(h.openId()).toBe(c.id);
    await h.keys("leave it to find" + ENTER);
    await until("the second send", () => h.corgi.messages().length === 2);
    expect(h.corgi.messages()[1].stdin).toBe(`[whistle card ${c.id}] leave it to find\n${resolvedLine(c.id)}`);
  });
});

describe("a failed send keeps the text and the card and never resends", () => {
  for (const name of ["AgentBusy", "AgentBlocked", "DeliveryUnknown"])
    test(`${name}: the card stays open, the text stays in the input, and no key sends it again`, async () => {
      const h = harness();
      const c = h.file(7);
      await h.ready();
      const typed = "please rebase onto main";
      await h.keys(typed + ENTER);
      h.corgi.held[0].resolve(refused(name));
      await settle(6);
      h.app.draw();
      expect(h.where(c.id)).toBe("open");
      expect(h.store.get(c.id)!.messages.filter(m => m.from === "owner" && m.reached)).toHaveLength(0);
      expect(h.app.screen.ui(`card:${c.id}`).editor.text).toBe(typed);
      expect(h.sink.text()).toContain(typed);
      expect(h.sink.text()).toContain(name);

      await h.keys(ENTER + ENTER + ALT_ENTER + CTRL_S + UP + DOWN + ENTER);
      await settle(6);
      expect(h.corgi.messages()).toHaveLength(1);
      expect(h.where(c.id)).toBe("open");
    });

  test("DeliveryUnknown says to read the thread first; AgentBusy does not", async () => {
    const text: Record<string, string> = {};
    for (const name of ["DeliveryUnknown", "AgentBusy"]) {
      const h = harness();
      h.file(7);
      await h.ready();
      await h.keys("x" + ENTER);
      h.corgi.held[0].resolve(refused(name));
      await settle(6);
      h.app.draw();
      text[name] = h.sink.text().replace(/[│\s]+/g, " ");
    }
    expect(text.DeliveryUnknown).toMatch(/read the thread/i);
    expect(text.AgentBusy).not.toMatch(/read the thread/i);
  });

  test("Esc keeps the text: back on the card, the draft is still there and nothing was sent", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    await h.keys("half an answ");
    await h.keys(ESC);
    expect(h.openId()).toBeNull();
    for (let i = 0; i < 6 && h.app.view().selected !== `card:${c.id}`; i++) await h.keys(DOWN);
    await h.keys(ENTER);
    expect(h.openId()).toBe(c.id);
    expect(h.app.screen.ui(`card:${c.id}`).editor.text).toBe("half an answ");
    await h.keys(BACKSPACE + "wer" + ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].stdin).toContain(": half an answer\n");
  });
});

describe("the open card never changes under you", () => {
  test("a high card filed while you type is a line; your keys and your Enter stay on the open card; then the high card cuts in", async () => {
    const h = harness();
    h.corgi.hold = false;
    const mine = h.file(7, { question: "Which reed colour?" });
    const sibling = h.file(7, { question: "Fog at dawn?", priority: "low" });
    await h.ready();
    expect(h.openId()).toBe(mine.id);

    await h.keys("half an ");
    const high = h.file(8, { kind: "approval", priority: "high", blocks: "release", question: "May I delete the old saves?" });
    h.app.loadCards();
    await settle();
    expect(h.openId()).toBe(mine.id);
    await h.keys("answer" + ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(h.corgi.messages()[0].stdin).toContain(`: half an answer\n`);
    await until("the card to resolve", () => h.where(mine.id) === "resolved");
    h.app.draw();
    // A high card from elsewhere outranks the rest of this thread's run.
    expect(h.openId()).toBe(high.id);
    expect(h.where(sibling.id)).toBe("open");
  });

  test("a reply on the open card from its agent appears without touching the draft", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    await h.keys("my draft so far");
    // The agent comes back on this card (as `whistle reply` would).
    const r = h.store.reply(c.id, { text: "One more detail: the inlet floods in spring." }, h.asker(7));
    expect(r.ok).toBe(true);
    h.app.loadCards();
    await settle();
    h.app.draw();
    expect(h.openId()).toBe(c.id);
    expect(h.app.screen.ui(`card:${c.id}`).editor.text).toBe("my draft so far");
    expect(h.sink.text().replace(/[│\s]+/g, " ")).toContain("the inlet floods in spring.");
    expect(h.corgi.messages()).toHaveLength(0);
  });

  test("a pick made before the agent sent a new set of choices is not sent as one of the new choices", async () => {
    const h = harness();
    const c = h.file(7); // options A, B
    await h.ready();
    await h.keys("2"); // picks B
    const r = h.store.reply(
      c.id,
      {
        text: "New facts. Pick again.",
        options: [
          { label: "X", line: "keep the marsh" },
          { label: "Y", line: "drain the marsh" },
          { label: "Z", line: "drain half" },
        ],
        pick: { label: "Z", why: "a middle way" },
      },
      h.asker(7),
    );
    expect(r.ok).toBe(true);
    h.app.loadCards();
    await settle();
    h.app.draw();
    await h.keys(ENTER);
    // You chose B among A and B; "Y" is a choice you never made.
    for (const m of h.corgi.messages()) expect(m.stdin!.split("\n")[0]).not.toMatch(/: Y\b/);
  });
});

describe("after a send, the next card stays with the thread", () => {
  test("the thread's next open card follows, though another thread's card is older", async () => {
    const h = harness();
    h.corgi.hold = false;
    const now = Date.now();
    const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
    const a1 = h.file(7, { created: at(50), question: "A1?" });
    const b1 = h.file(8, { created: at(40), question: "B1, older than A2?" });
    const a2 = h.file(7, { created: at(10), question: "A2?" });
    await h.ready();
    expect(h.openId()).toBe(a1.id); // the oldest of equal rank opens first
    await h.keys("done" + ENTER);
    await until("A1 to resolve", () => h.where(a1.id) === "resolved");
    h.app.draw();
    expect(h.openId()).toBe(a2.id);
    await h.keys("done too" + ENTER);
    await until("A2 to resolve", () => h.where(a2.id) === "resolved");
    h.app.draw();
    expect(h.openId()).toBe(b1.id); // the thread has none left: the best of the rest
  });

  test("Alt+Enter leaves the card with the agent; the next card you are owed is not that one", async () => {
    const h = harness();
    h.corgi.hold = false;
    const a1 = h.file(7, { question: "A1?" });
    const a2 = h.file(7, { question: "A2?" });
    await h.ready();
    await h.keys("what do you think?" + ALT_ENTER);
    await until("the card to wait on the agent", () => h.store.get(a1.id)?.turn === "agent");
    h.app.draw();
    // Either the card stays open for more, or the next card opens; never a card waiting on someone else's move but this one.
    expect([a1.id, a2.id]).toContain(h.openId()!);
    expect(h.corgi.messages()).toHaveLength(1);
  });
});

describe("a thread that ends its turn with no reply", () => {
  test("a reply on the card before the turn ends leaves no note", async () => {
    const h = harness();
    h.corgi.hold = false;
    const c = h.file(7, { options: [], pick: null, kind: "chore" });
    await h.ready();
    await h.keys("why that one?" + ALT_ENTER);
    await until("the card to wait on the agent", () => h.store.get(c.id)?.turn === "agent");
    // The send's time and the turn's start must differ on the clock: the card's times are wall-clock ms.
    await Bun.sleep(5);
    h.app.onWatch(h.watch([{ pane: 7, title: "Lake drawdown", status: "working" }, { pane: 8, title: "Weekly check-in" }]));
    await Bun.sleep(5);
    h.store.reply(c.id, { text: "Because it drains faster." }, h.asker(7));
    h.app.loadCards();
    h.app.onWatch(h.watch());
    await settle();
    const after = h.store.get(c.id)!;
    expect(after.messages.filter(m => m.from === "note")).toHaveLength(0);
    expect(after.turn).toBe("owner");
  });

  test("ended with no reply: the card gets a note and comes back to you, once", async () => {
    const h = harness();
    h.corgi.hold = false;
    const c = h.file(7, { options: [], pick: null, kind: "chore" });
    await h.ready();
    await h.keys("why that one?" + ALT_ENTER);
    await until("the card to wait on the agent", () => h.store.get(c.id)?.turn === "agent");
    // The send's time and the turn's start must differ on the clock: the card's times are wall-clock ms.
    await Bun.sleep(5);
    h.app.onWatch(h.watch([{ pane: 7, title: "Lake drawdown", status: "working" }, { pane: 8, title: "Weekly check-in" }]));
    await Bun.sleep(5);
    h.app.onWatch(h.watch());
    h.app.onWatch(h.watch()); // the same idle state seen again
    await settle();
    const after = h.store.get(c.id)!;
    expect(after.turn).toBe("owner");
    expect(h.where(c.id)).toBe("open");
    expect(after.messages.filter(m => m.from === "note")).toHaveLength(1);
    expect(after.messages.at(-1)!.text).not.toMatch(PERSON_WORDS);
    expect(h.corgi.messages()).toHaveLength(1); // the program never messages the thread by itself
  });
});
