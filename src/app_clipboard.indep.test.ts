// Independent tests of Ctrl+V as "paste the clipboard's picture" and of the
// view moving to Ctrl+F. Expectations come from the requirements, not from the
// code: \x06 is Ctrl+F and \x16 is still Ctrl+V; Ctrl+F steps the view
// (everything, the workspace, the thread, everything) in the list and on a
// card, even while that card is sending; Ctrl+V never changes the view; it
// attaches the clipboard's picture to the input typed text would go to (the
// bottom line, the topic's input of a selected thread that has no card, an open
// card's input), once, leaving the words alone, so that it is sent exactly as
// a pasted picture; a refusal attaches nothing and is the note until a later
// success; a card that is sending, failed or confirming takes nothing; with no
// clipboard reader Ctrl+V does nothing. The screen is driven directly with a
// World built from the real queue (keys in, effects out); the tab is driven
// through `App` with raw bytes (test/indep_harness.ts), its clipboard a
// hand-made function or the real reader over a wl-paste stand-in.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { threadFor, type Card } from "./cards";
import { clipboardPictures } from "./clipboard";
import { buildQueue } from "./queue";
import { Screen, type Effect, type World } from "./screen";
import { InputParser, type Key } from "./tui/input";
import type { Thread } from "./threads";
import { agentCard, ownerCard, t7, t8, t9 } from "../test/cards_fixture";
import { cleanup, fakeWlPaste } from "../test/helpers";
import { DOWN, ENTER, ESC, PRESETS, cleanAll, harness, idFor, proposal, until, type Harness } from "../test/indep_harness";

const CTRL_F = "\x06",
  CTRL_V = "\x16";

type Clip = { pictures: string[] } | { error: string };

function world(cards: Card[], s: Screen, o: { clipboard?: () => Clip; attach?: (t: string) => Clip | null } = {}): World {
  const threads: Thread[] = [t7, t8, t9];
  return {
    queue: buildQueue({ cards, threads, known: true, since: new Map(), summary: () => null, view: s.view, sort: s.sort, kept: s.keptTopics(), open: s.folds }),
    card: id => cards.find(c => c.id === id) ?? null,
    threadOf: c => threadFor(c, threads),
    known: true,
    threads,
    looking: () => false,
    presets: PRESETS,
    ...(o.attach ? { attach: o.attach } : {}),
    ...(o.clipboard ? { clipboard: o.clipboard } : {}),
  };
}
const K = (name: any): Key => ({ name });
const press = (s: Screen, w: World, ...keys: (Key | string)[]): Effect[] => keys.flatMap(k => s.key(typeof k === "string" ? { text: k } : k, w));
const P = "/state/pictures/aaaa.png",
  Q = "/state/pictures/bbbb.jpg";
/** A clipboard whose answer the test sets, counting how often it is read. */
function clip(first: Clip) {
  const c = { next: first, reads: 0, fn: () => (c.reads++, c.next) };
  return c;
}
/** A paste of `path` that the World's `attach` takes as that picture. */
const pastePic = (path: string): Key => ({ text: path, paste: true });
const attachPaths = (t: string): Clip | null => (t.startsWith("/") ? { pictures: [t] } : null);

describe("keys", () => {
  test("\\x06 is Ctrl+F and \\x16 is still Ctrl+V, also between typed letters", () => {
    const p = new InputParser();
    expect(p.feed(CTRL_F)).toEqual([{ name: "ctrl-f" }]);
    expect(p.feed(CTRL_V)).toEqual([{ name: "ctrl-v" }]);
    expect(p.feed(`a${CTRL_V}b${CTRL_F}`)).toEqual([{ text: "a" }, { name: "ctrl-v" }, { text: "b" }, { name: "ctrl-f" }]);
  });
});

describe("the view is on Ctrl+F", () => {
  test("with a card open, and while its send is in flight, Ctrl+F steps workspace, thread, everything", () => {
    const c = agentCard(t8, { options: [], pick: null }); // t8 is in workspace 2
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], s);
    press(s, w, K("ctrl-f"));
    expect(s.view).toEqual({ workspace: 2 });
    const sent = press(s, w, "an answer", K("enter"));
    expect(sent.filter(e => e.type === "send")).toHaveLength(1); // now in flight
    press(s, w, K("ctrl-f"));
    expect(s.view).toEqual({ thread: "pane:8" });
    press(s, w, K("ctrl-f"));
    expect(s.view).toEqual({ all: true });
  });

  test.each([
    ["a picture", () => ({ pictures: [P] }) as Clip],
    ["a refusal", () => ({ error: "the clipboard holds no picture" }) as Clip],
    ["no clipboard reader", null],
  ])("Ctrl+V never changes the view, in the list or on a card, narrowed or not (clipboard: %s)", (_n, reader) => {
    const c = agentCard(t8);
    const s = new Screen();
    const w = world([c], s, reader ? { clipboard: reader } : {});
    s.select(`card:${c.id}`);
    press(s, w, K("ctrl-v"));
    expect(s.view).toEqual({ all: true });
    press(s, w, K("ctrl-f"));
    press(s, w, K("ctrl-v"));
    expect(s.view).toEqual({ workspace: 2 });
    s.openCard(c.id);
    press(s, w, K("ctrl-v"), K("ctrl-v"));
    expect(s.view).toEqual({ workspace: 2 });
  });
});

describe("Ctrl+V in the list", () => {
  test("the picture joins the bottom line's pictures, the words stay, and the ask carries it", () => {
    const s = new Screen();
    const cb = clip({ pictures: [P] });
    const w = world([], s, { clipboard: cb.fn });
    press(s, w, "look ", K("ctrl-v"), "here");
    expect(s.bottomPictures).toEqual([P]);
    expect(s.bottom.text).toBe("look here");
    expect(s.openKey).toBeNull();
    expect(press(s, w, K("enter"))).toEqual([{ type: "ask", text: "look here", pictures: [P] }]);
  });

  test("a thread's row with no card, bottom line empty: its topic opens with the picture in its input, and its send carries it", () => {
    const s = new Screen();
    const w = world([], s, { clipboard: clip({ pictures: [P] }).fn });
    s.select("thread:pane:9");
    press(s, w, K("ctrl-v"));
    expect(s.openKey).toBe("topic:~claude:s-9");
    expect(s.ui("topic:~claude:s-9").pictures).toEqual([P]);
    expect(s.bottomPictures).toEqual([]);
    const out = press(s, w, "see this", K("enter"));
    expect(out).toEqual([expect.objectContaining({ type: "send-new", thread: "pane:9", words: "see this", pictures: [P] })]);
  });

  test("a thread's row with no card, and the clipboard refuses: no topic opens, nothing is kept, the refusal is the list's note", () => {
    const s = new Screen();
    const w = world([], s, { clipboard: clip({ error: "the clipboard holds no picture" }).fn });
    s.select("thread:pane:9");
    expect(press(s, w, K("ctrl-v"))).toEqual([]);
    expect(s.openKey).toBeNull();
    expect(s.keptTopics()).toEqual([]);
    expect(s.note).toBe("the clipboard holds no picture");
    expect(s.bottomPictures).toEqual([]);
  });

  test("a thread's row that already has a card, or a bottom line with words: the picture joins the bottom line", () => {
    const c = agentCard(t7);
    const s = new Screen();
    const w = world([c], s, { clipboard: clip({ pictures: [P] }).fn });
    s.select("thread:pane:7");
    press(s, w, K("ctrl-v"));
    expect(s.openKey).toBeNull();
    expect(s.bottomPictures).toEqual([P]);

    const s2 = new Screen();
    const w2 = world([], s2, { clipboard: clip({ pictures: [P] }).fn });
    press(s2, w2, "half typed");
    s2.select("thread:pane:9");
    press(s2, w2, K("ctrl-v"));
    expect(s2.openKey).toBeNull();
    expect(s2.keptTopics()).toEqual([]);
    expect(s2.bottomPictures).toEqual([P]);
    expect(s2.bottom.text).toBe("half typed");
  });

  test("a refusal is the note and attaches nothing; a later picture clears the note", () => {
    const s = new Screen();
    const cb = clip({ error: "could not read the clipboard: no display" });
    const w = world([], s, { clipboard: cb.fn });
    press(s, w, K("ctrl-v"));
    expect(s.note).toBe("could not read the clipboard: no display");
    expect(s.bottomPictures).toEqual([]);
    cb.next = { pictures: [P] };
    press(s, w, K("ctrl-v"));
    expect(s.bottomPictures).toEqual([P]);
    expect(s.note).toBe("");
  });
});

describe("Ctrl+V on an open card", () => {
  const agent = () => agentCard(t7, { options: [], pick: null });
  const cases: [string, () => { key: string; cards: Card[]; open: (s: Screen) => void }, (pics: string[]) => object][] = [
    [
      "an agent's card",
      () => {
        const c = agent();
        return { key: `card:${c.id}`, cards: [c], open: s => s.openCard(c.id) };
      },
      pics => ({ type: "send", words: "words and more", pictures: pics }),
    ],
    [
      "a card with the dispatcher",
      () => {
        const o = ownerCard();
        return { key: `card:${o.id}`, cards: [o], open: s => s.openCard(o.id) };
      },
      pics => ({ type: "dispatch", text: "words and more", pictures: pics }),
    ],
    [
      "an open topic's input",
      () => ({ key: "topic:~claude:s-9", cards: [], open: s => (s.select("thread:pane:9"), void s.key({ text: "w" }, world([], s)), s.ui("topic:~claude:s-9").editor.clear()) }),
      pics => ({ type: "send-new", thread: "pane:9", words: "words and more", pictures: pics }),
    ],
  ];

  test.each(cases)("%s: the picture joins its input once, after a pasted one; the words stay; the send carries both", (_n, make, effect) => {
    const { key, cards, open } = make();
    const s = new Screen();
    open(s);
    expect(s.openKey).toBe(key);
    const cb = clip({ pictures: [P] });
    const w = world(cards, s, { clipboard: cb.fn, attach: attachPaths });
    press(s, w, "words ", pastePic(Q), K("ctrl-v"), K("ctrl-v"), "and more");
    cb.next = { pictures: [Q] }; // already there by paste
    press(s, w, K("ctrl-v"));
    expect(s.ui(key).pictures).toEqual([Q, P]);
    expect(s.ui(key).editor.text).toBe("words and more");
    expect(s.bottomPictures).toEqual([]);
    const out = press(s, w, K("enter"));
    expect(out).toEqual([expect.objectContaining(effect([Q, P]))]);
  });

  test("a refusal is the card's note and attaches nothing; a later picture clears it", () => {
    const c = agent();
    const s = new Screen();
    s.openCard(c.id);
    const cb = clip({ error: "the clipboard holds no picture" });
    const w = world([c], s, { clipboard: cb.fn });
    press(s, w, "typed", K("ctrl-v"));
    const u = s.ui(`card:${c.id}`);
    expect(u.note).toBe("the clipboard holds no picture");
    expect(u.pictures).toEqual([]);
    expect(u.editor.text).toBe("typed");
    cb.next = { pictures: [P] };
    press(s, w, K("ctrl-v"));
    expect(u.pictures).toEqual([P]);
    expect(u.note).toBe("");
  });

  test("while sending, after a failed send, and at a proposal's confirm step, Ctrl+V attaches nothing", () => {
    const c = agent();
    const s = new Screen();
    s.openCard(c.id);
    const w = world([c], s, { clipboard: clip({ pictures: [P] }).fn });
    const key = `card:${c.id}`;
    press(s, w, "an answer", K("enter"));
    expect(s.ui(key).mode.kind).toBe("sending");
    press(s, w, K("ctrl-v"));
    expect(s.ui(key).pictures).toEqual([]);
    s.done(key, { ok: false, error: "refused", message: "corgi refused", mayHaveArrived: false } as any, null);
    expect(s.ui(key).mode.kind).toBe("failed");
    press(s, w, K("ctrl-v"));
    expect(s.ui(key).pictures).toEqual([]);

    const o = ownerCard({
      messages: [
        {
          at: "2026-12-08T09:10:00Z",
          from: "dispatcher",
          text: "Send it on?",
          proposals: [{ kind: "forward", thread: "pane:8", title: "Weekly check-in", text: "reworded", verbatim: false, reason: "it fits" }] as any,
        },
      ],
      turn: "dispatcher" as any,
    });
    const s2 = new Screen();
    s2.openCard(o.id);
    const w2 = world([o], s2, { clipboard: clip({ pictures: [P] }).fn });
    press(s2, w2, K("enter"));
    expect(s2.ui(`card:${o.id}`).mode.kind).toBe("confirm");
    press(s2, w2, K("ctrl-v"));
    expect(s2.ui(`card:${o.id}`).pictures).toEqual([]);
  });
});

describe("with no clipboard reader", () => {
  test("Ctrl+V does nothing at all: in the list, on a thread's row, on a card", () => {
    const c = agentCard(t7, { options: [], pick: null });
    const s = new Screen();
    const w = world([c], s);
    expect(press(s, w, K("ctrl-v"))).toEqual([]);
    s.select("thread:pane:9");
    expect(press(s, w, K("ctrl-v"))).toEqual([]);
    expect(s.openKey).toBeNull();
    expect(s.keptTopics()).toEqual([]);
    expect(s.bottomPictures).toEqual([]);
    expect(s.note).toBe("");
    s.openCard(c.id);
    press(s, w, "kept");
    expect(press(s, w, K("ctrl-v"))).toEqual([]);
    const u = s.ui(`card:${c.id}`);
    expect([u.pictures, u.note, u.editor.text, u.mode.kind]).toEqual([[], "", "kept", "edit"]);
  });
});

describe("Backspace on an empty input drops the newest picture, however it came", () => {
  test("on a card and on the bottom line, pasted then Ctrl+V and Ctrl+V then pasted", () => {
    const c = agentCard(t7, { options: [], pick: null });
    const s = new Screen();
    const cb = clip({ pictures: [P] });
    const w = world([c], s, { clipboard: cb.fn, attach: attachPaths });
    press(s, w, pastePic(Q), K("ctrl-v"), K("backspace"));
    expect(s.bottomPictures).toEqual([Q]);
    press(s, w, K("backspace"), K("ctrl-v"), pastePic(Q), K("backspace"));
    expect(s.bottomPictures).toEqual([P]);

    s.openCard(c.id);
    const u = s.ui(`card:${c.id}`);
    press(s, w, pastePic(Q), K("ctrl-v"), K("backspace"));
    expect(u.pictures).toEqual([Q]);
    press(s, w, K("backspace"), K("ctrl-v"), pastePic(Q), K("backspace"));
    expect(u.pictures).toEqual([P]);
  });
});

// ---- the running tab ----

const made: string[] = [];
afterEach(() => {
  cleanAll();
  made.splice(0).forEach(cleanup);
});
const replyLine = (id: string) => `(Reply on the card, not here: whistle reply ${id} "…")`;
const resolvedLine = (id: string) => `(Resolved, no reply needed. To come back on it: whistle reply ${id} "…")`;
const NOW = Date.parse("2026-12-09T12:00:00Z");

/** The row of `path` is directly above the input row that shows `typed`. */
function drawnAbove(h: Harness, path: string, typed: string) {
  h.app.draw();
  const r = h.sink.lines.findIndex(l => (l ?? "").includes(`picture ${path}`));
  expect(r).toBeGreaterThanOrEqual(0);
  expect(h.sink.lines[r + 1] ?? "").toContain(typed);
}

describe("in the running tab", () => {
  test("bottom line: \\x16 reads the real clipboard reader (a stand-in wl-paste), the picture is drawn above the input, goes to the dispatcher, and a forward ends with its line", async () => {
    const wl = fakeWlPaste();
    made.push(wl.dir);
    wl.offer([["image/png", "a screenshot's bytes"]]);
    const h = harness({ columns: 320, clipboard: state => clipboardPictures(state, { bin: wl.bin }) });
    h.corgi.hold = false;
    await h.ready();
    const copy = join(h.state, "pictures", `${createHash("sha256").update("a screenshot's bytes").digest("hex").slice(0, 32)}.png`);
    await h.keys(CTRL_V);
    await h.keys("what is this artefact");
    drawnAbove(h, copy, "what is this artefact");
    await h.keys(ENTER);
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    const card = h.store.open().find(c => c.origin === "owner")!;
    expect(card.pictures).toEqual([copy]);
    const { req, resolve } = h.modelCalls[0];
    expect(req.prompt).toContain(copy);
    const wording = "Please look at the artefact in the attached screenshot.";
    resolve({ say: "", proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: wording })] });
    await until("the answer", () => (h.store.get(card.id)?.messages ?? []).some(m => m.from === "dispatcher"));
    for (let i = 0; i < 3 && h.corgi.messages().length === 0; i++) await h.keys(ENTER);
    await until("the forward", () => h.corgi.messages().length === 1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    expect(m.stdin).toBe(`[whistle card ${card.id}] ${wording}\nPicture: ${copy}\n${replyLine(card.id)}`);
  });

  test("an agent's card to a live thread: the reader is given the cards' state folder; the picture is drawn above the input and its line ends the message", async () => {
    const seen: string[] = [];
    const h = harness({ columns: 320, clipboard: state => (seen.push(state), { pictures: [join(state, "pictures", "clip.png")] }) });
    const c = h.file(7, { question: "Which colour for the sky?" });
    await h.ready();
    expect(h.openId()).toBe(c.id);
    await h.keys(CTRL_V);
    await h.keys("this one");
    expect(seen).toEqual([h.store.dir]);
    const pic = join(h.state, "pictures", "clip.png");
    drawnAbove(h, pic, "> this one");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "Which colour for the sky?": this one\nPicture: ${pic}\n${resolvedLine(c.id)}`);
  });

  test("without a clipboard reader \\x16 changes nothing on screen, on a card or in the list, while \\x06 does change the view", async () => {
    const h = harness({ columns: 200, now: () => NOW });
    const c = h.file(8); // workspace 2
    h.file(7);
    await h.ready();
    for (const where of ["card", "list"]) {
      if (where === "list") {
        await h.keys(ESC);
        for (let i = 0; i < 12 && h.app.view().selected !== `card:${c.id}`; i++) await h.keys(DOWN);
        expect(h.app.view().selected).toBe(`card:${c.id}`);
      } else expect(h.openId()).not.toBeNull();
      h.app.draw();
      const before = h.sink.text();
      const label = h.app.view().viewLabel;
      await h.keys(CTRL_V);
      expect(h.sink.text()).toBe(before);
      expect(h.app.view().viewLabel).toBe(label);
      await h.keys(CTRL_F);
      expect(h.app.view().viewLabel).not.toBe(label);
      await h.keys(CTRL_F + CTRL_F); // back to everything
      expect(h.app.view().viewLabel).toBe(label);
    }
  });

  test("the hint names Ctrl+F for the view and Ctrl+V for a picture, in the list and on a card", async () => {
    const h = harness({ columns: 320, now: () => NOW, clipboard: () => ({ error: "unused" }) });
    h.file(7);
    await h.ready();
    for (const where of ["card", "list"]) {
      if (where === "list") await h.keys(ESC);
      h.app.draw();
      const hint = h.app.view().hint;
      expect(h.sink.text()).toContain(hint);
      expect(hint).toMatch(/Ctrl\+F\W+view/i);
      expect(hint).toMatch(/Ctrl\+V\W+(\w+\W+)?pictures?\b/i);
      expect(hint).not.toMatch(/Ctrl\+V\W+view/i);
    }
  });
});
