// Independent tests of pasted pictures in the tab, driven through `App` with
// raw terminal bytes (test/indep_harness.ts: a recording Corgi, a hand-answered
// model, a real CardStore in a temporary folder). The terminal delivers an
// image as one bracketed paste of the absolute path of a file it saved.
// Expectations come from the feature's requirements: a picture belongs to the
// input it was pasted into and is drawn directly above it; Backspace in an
// empty input drops the newest; Ctrl+C clears them with the words; a thread
// receives the words exactly as before, then one `Picture: PATH` line per
// picture (the kept copy under STATE/pictures), before the reply line, on
// every route; the dispatcher is told the paths and may read their folder.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readLaunch } from "./send";
import { cleanup, tmpDir } from "../test/helpers";
import {
  ALT_ENTER,
  BACKSPACE,
  DOWN,
  ENTER,
  ESC,
  PERSON_WORDS,
  WORKSPACES,
  cleanAll,
  harness,
  idFor,
  paste,
  proposal,
  until,
  type Harness,
} from "../test/indep_harness";

const made: string[] = [];
afterEach(() => {
  cleanAll();
  made.splice(0).forEach(cleanup);
});

const CTRL_C = "\x03";
const resolvedLine = (id: string) => `(Resolved, no reply needed. To come back on it: whistle reply ${id} "…")`;
const replyLine = (id: string) => `(Reply on the card, not here: whistle reply ${id} "…")`;
const flat = (s: string) => s.replace(/[│┌┐└┘─\s]+/g, " ");

/** A small "picture" outside the state folder, as the terminal saves one. */
function shot(bytes: string, name = "clip.png") {
  const d = tmpDir();
  made.push(d);
  const p = join(d, name);
  writeFileSync(p, bytes);
  return p;
}
/** Where the requirement says the tab keeps a copy of `bytes`. */
const copyIn = (h: Harness, bytes: string, ext = "png") => join(h.state, "pictures", `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext}`);
const count = (s: string, needle: string) => s.split(needle).length - 1;
const pictureLines = (s: string) => s.split("\n").filter(l => l.startsWith("Picture: "));
/** The screen with the state folder's path replaced: a path is data, not the program's words. */
const words = (h: Harness) => h.sink.text().replaceAll(h.state, "STATE");

/** The row of `path` is directly above the input row that shows `typed`. */
function drawnAbove(h: Harness, path: string, typed: string) {
  h.app.draw();
  const r = h.sink.lines.findIndex(l => (l ?? "").includes(`picture ${path}`));
  expect(r).toBeGreaterThanOrEqual(0);
  expect(h.sink.lines[r + 1] ?? "").toContain(typed);
}

async function openCard(h: Harness, id: string) {
  if (h.openId() === id) return;
  if (h.openId()) await h.keys(ESC);
  for (let i = 0; i < 12 && h.app.view().selected !== `card:${id}`; i++) await h.keys(DOWN);
  expect(h.app.view().selected).toBe(`card:${id}`);
  await h.keys(ENTER);
  expect(h.openId()).toBe(id);
}

/** Enter on the open card until the proposal goes (a dispatcher's own wording is shown first, then sent). */
async function carry(h: Harness, gone: () => boolean) {
  for (let i = 0; i < 3 && !gone(); i++) await h.keys(ENTER);
  await until("the proposal to be carried out", gone);
}

/** From the bottom line: paste, type, Enter; the card filed and the dispatcher's call. */
async function askWith(h: Harness, pastes: string[], typed: string) {
  for (const p of pastes) await h.keys(paste(p));
  if (typed) await h.keys(typed);
  const before = h.modelCalls.length;
  await h.keys(ENTER);
  await until("the dispatcher call", () => h.modelCalls.length === before + 1);
  const card = h.store.open().filter(c => c.origin === "owner").sort((a, b) => a.created.localeCompare(b.created)).at(-1)!;
  return { card, req: h.modelCalls.at(-1)!.req, call: h.modelCalls.at(-1)! };
}
const answered = (h: Harness, id: string, n = 1) => () => (h.store.get(id)?.messages ?? []).filter(m => m.from === "dispatcher").length >= n;

describe("an agent's card: the picture goes with the words", () => {
  test("Enter: the words exactly, then the kept copy's line, then the reply line; the original can be gone by then; drawn above the input first", async () => {
    const h = harness({ columns: 320 });
    const c = h.file(7, { question: "Which colour for the sky?" });
    await h.ready();
    expect(h.openId()).toBe(c.id);
    const src = shot("sky bytes");
    const copy = copyIn(h, "sky bytes");
    await h.keys(paste(src));
    await h.keys("this one");
    drawnAbove(h, copy, "> this one");
    expect(words(h)).not.toMatch(PERSON_WORDS);
    rmSync(src); // the terminal's file is gone before the send
    expect(h.corgi.messages()).toHaveLength(0);
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    expect(m.stdin).toBe(`[whistle card ${c.id}] Answer to your question "Which colour for the sky?": this one\nPicture: ${copy}\n${resolvedLine(c.id)}`);
    expect(m.stdin).not.toContain(src);
    expect(readFileSync(copy, "utf8")).toBe("sky bytes");
  });

  test("Alt+Enter: same lines with the reply wanted; the owner's message in the card's file keeps the picture", async () => {
    const h = harness({ columns: 320 });
    h.corgi.hold = false;
    const c = h.file(7);
    await h.ready();
    const copy = copyIn(h, "alt bytes");
    await h.keys(paste(shot("alt bytes")));
    await h.keys("see attached");
    await h.keys(ALT_ENTER);
    await until("the send", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": see attached\nPicture: ${copy}\n${replyLine(c.id)}`);
    await until("the message to be stored", () => (h.store.get(c.id)?.messages ?? []).some(m => m.from === "owner"));
    const json = h.readJson("open", c.id);
    const mine = json.messages.filter((m: any) => m.from === "owner");
    expect(mine).toHaveLength(1);
    expect(mine[0].text).toBe("see attached");
    expect(mine[0].pictures).toEqual([copy]);
  });

  test("a picture with no words is sent: its line right before the reply line, once", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    const copy = copyIn(h, "alone");
    await h.keys(paste(shot("alone")));
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(1);
    const lines = h.corgi.messages()[0].stdin!.split("\n");
    expect(lines[0].startsWith(`[whistle card ${c.id}]`)).toBe(true);
    expect(lines.at(-1)).toBe(resolvedLine(c.id));
    expect(lines.at(-2)).toBe(`Picture: ${copy}`);
    expect(pictureLines(h.corgi.messages()[0].stdin!)).toEqual([`Picture: ${copy}`]);
    expect(h.corgi.messages()[0].stdin).not.toMatch(PERSON_WORDS);
  });

  test("the same picture pasted twice is one attachment and one line", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    const src = shot("twice");
    await h.keys(paste(src));
    await h.keys(paste(src));
    await h.keys("ok" + ENTER);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": ok\nPicture: ${copyIn(h, "twice")}\n${resolvedLine(c.id)}`);
  });
});

describe("what is not a picture stays text", () => {
  test("a picture's path TYPED, not pasted, is words: sent as typed, no Picture line, nothing kept", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    const src = shot("typed");
    await h.keys(src);
    await h.keys(ENTER);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": ${src}\n${resolvedLine(c.id)}`);
    expect(existsSync(join(h.state, "pictures"))).toBe(false);
  });

  test("a paste of a picture's path and a line of words is all text, nothing half-attached", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    const pasted = `${shot("mixed")}\nand some words`;
    await h.keys(paste(pasted));
    await h.keys(ENTER);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": ${pasted}\n${resolvedLine(c.id)}`);
    expect(existsSync(join(h.state, "pictures")) ? readdirSync(join(h.state, "pictures")) : []).toEqual([]);
  });

  test("a picture over 20 MB: a one-line note on screen, nothing attached, nothing kept", async () => {
    const h = harness({ columns: 200 });
    const c = h.file(7);
    await h.ready();
    const big = shot("");
    truncateSync(big, 21 * 1024 * 1024); // sparse
    h.app.draw();
    const before = new Set(h.sink.lines);
    await h.keys(paste(big));
    const fresh = h.sink.lines.filter(l => !before.has(l) && /\S/.test(l ?? ""));
    expect(fresh.some(l => /\bMB\b|too (big|large)|over/i.test(l))).toBe(true);
    expect(words(h)).not.toMatch(PERSON_WORDS);
    await h.keys("plain");
    await h.keys(ENTER);
    const sent = h.corgi.messages()[0].stdin!;
    expect(pictureLines(sent)).toEqual([]);
    expect(sent.split("\n").at(-1)).toBe(resolvedLine(c.id));
    expect(existsSync(join(h.state, "pictures")) ? readdirSync(join(h.state, "pictures")) : []).toEqual([]);
  });
});

describe("attachments belong to their input", () => {
  test("a picture on one card's input does not reach another card or the bottom line; Esc and back keeps it", async () => {
    const h = harness({ columns: 320 });
    h.corgi.hold = false;
    const a = h.file(7, { question: "Card A?" });
    const b = h.file(8, { question: "Card B?" });
    await h.ready();
    await openCard(h, a.id);
    const copy = copyIn(h, "for A");
    await h.keys(paste(shot("for A")));
    await h.keys("words for A");
    await h.keys(ESC);
    h.app.draw();
    expect(h.openId()).toBeNull();
    expect(h.sink.text()).not.toContain(copy); // not on the bottom line

    await openCard(h, b.id);
    expect(h.sink.text()).not.toContain(copy);
    await h.keys("words for B" + ENTER);
    await until("B's send", () => h.corgi.messages().length === 1);
    // With no pictures the message is what it always was.
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${b.id}] Answer to your question "Card B?": words for B\n${resolvedLine(b.id)}`);

    await openCard(h, a.id);
    drawnAbove(h, copy, "> words for A");
    await h.keys(ENTER);
    await until("A's send", () => h.corgi.messages().length === 2);
    expect(h.corgi.messages()[1].stdin).toBe(`[whistle card ${a.id}] Answer to your question "Card A?": words for A\nPicture: ${copy}\n${resolvedLine(a.id)}`);

    // Nothing leaked onto the bottom line either.
    await h.keys(ESC);
    const { card } = await askWith(h, [], "a plain question");
    expect(card.pictures).toEqual([]);
  });

  test("Backspace in an empty input drops the newest picture, one per press, and never while words remain", async () => {
    const h = harness();
    const c = h.file(7);
    await h.ready();
    await h.keys(paste(shot("one")));
    await h.keys(paste(shot("two")));
    await h.keys("ab");
    await h.keys(BACKSPACE + BACKSPACE); // the words
    await h.keys(BACKSPACE); // the newest picture
    await h.keys("x" + ENTER);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": x\nPicture: ${copyIn(h, "one")}\n${resolvedLine(c.id)}`);
  });

  test("Backspace on the bottom line works the same way", async () => {
    const h = harness();
    await h.ready();
    await h.keys(paste(shot("b-one")));
    await h.keys(paste(shot("b-two")));
    await h.keys("hi");
    await h.keys(BACKSPACE + BACKSPACE + BACKSPACE);
    const { card } = await askWith(h, [], "q");
    expect(card.pictures).toEqual([copyIn(h, "b-one")]);
  });

  test("Ctrl+C clears the pictures with the words, on a card and on the bottom line", async () => {
    const h = harness();
    let quit = 0;
    h.app.quit = () => void quit++; // a wrongly empty input would quit the test run
    const c = h.file(7);
    await h.ready();
    await h.keys(paste(shot("cleared")));
    await h.keys("draft");
    await h.keys(CTRL_C);
    await h.keys("fresh" + ENTER);
    expect(h.corgi.messages()[0].stdin).toBe(`[whistle card ${c.id}] Answer to your question "${c.question}": fresh\n${resolvedLine(c.id)}`);

    await h.keys(ESC);
    await h.keys(paste(shot("cleared too")));
    await h.keys(CTRL_C); // pictures only: clears, does not quit
    expect(quit).toBe(0);
    const { card } = await askWith(h, [], "afterwards");
    expect(card.pictures).toEqual([]);
    expect(quit).toBe(0);
  });
});

describe("a card to a thread from the bottom line (@name)", () => {
  test("the bottom line's picture moves to the unfiled card, is drawn above its input, is sent, and is on the card's file", async () => {
    const h = harness({ columns: 320 });
    h.corgi.hold = false;
    await h.ready();
    const copy = copyIn(h, "to weekly");
    await h.keys(paste(shot("to weekly")));
    await h.keys("@weekly look at this");
    drawnAbove(h, copy, "@weekly look at this");
    await h.keys(ENTER);
    expect(h.corgi.messages()).toHaveLength(0);
    drawnAbove(h, copy, "> look at this");
    await h.keys(ENTER);
    await until("the message", () => h.corgi.messages().length === 1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "8", "--stdin"]);
    const lines = m.stdin!.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\[whistle card \S+\] look at this$/);
    expect(lines[1]).toBe(`Picture: ${copy}`);
    const id = /^\[whistle card (\S+)\]/.exec(lines[0])![1];
    await until("the card to be stored", () => h.store.find(id) !== null);
    const json = h.readJson(h.store.find(id)!.where, id);
    const all = [...(json.pictures ?? []), ...json.messages.flatMap((x: any) => (x.from === "owner" ? (x.pictures ?? []) : []))];
    expect(json.pictures).toEqual([copy]);
    expect(all).toEqual([copy]); // stored once
  });
});

describe("the dispatcher sees the pictures; a carried proposal sends them", () => {
  test("the prompt lists the copy and dirs gain its folder; a later card without pictures has neither", async () => {
    const h = harness();
    await h.ready();
    const copy = copyIn(h, "glitch");
    const first = await askWith(h, [shot("glitch")], "why is the water black?");
    expect(first.card.pictures).toEqual([copy]);
    expect(h.readJson("open", first.card.id).pictures).toEqual([copy]);
    expect(first.req.prompt).toContain(copy);
    expect(first.req.dirs ?? []).toContain(dirname(copy));
    expect(first.req.system).toMatch(/picture/i);
    first.call.resolve({ say: "Looking.", proposals: [] });
    await until("the answer", answered(h, first.card.id));

    await h.keys(ESC);
    const second = await askWith(h, [], "a question with nothing attached");
    expect(second.card.pictures).toEqual([]); // the bottom line's pictures went with the first card
    expect(second.req.prompt).not.toMatch(/picture/i);
    expect(second.req.dirs ?? []).not.toContain(dirname(copy));
    // Everything else the dispatcher may read is unchanged.
    expect(new Set(first.req.dirs ?? [])).toEqual(new Set([...(second.req.dirs ?? []), dirname(copy)]));
  });

  test("forward in the dispatcher's words: the picture goes once, the copy's path, before the reply line", async () => {
    const h = harness({ columns: 200 });
    h.corgi.hold = false;
    await h.ready();
    const copy = copyIn(h, "fwd");
    const { card, req, call } = await askWith(h, [shot("fwd")], "what is this artefact");
    const wording = "Please look at the rendering artefact in the attached screenshot.";
    call.resolve({ say: "The lake thread renders water.", proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: wording })] });
    await until("the answer", answered(h, card.id));
    h.app.draw();
    expect(words(h)).not.toMatch(PERSON_WORDS);
    await carry(h, () => h.corgi.messages().length === 1);
    const m = h.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    expect(m.stdin).toBe(`[whistle card ${card.id}] ${wording}\nPicture: ${copy}\n${replyLine(card.id)}`);
  });

  test("a picture-only card from the bottom line: the dispatcher is asked, and the forward carries the picture", async () => {
    const h = harness();
    h.corgi.hold = false;
    await h.ready();
    const copy = copyIn(h, "only a picture");
    const { card, req, call } = await askWith(h, [shot("only a picture")], "");
    expect(card.pictures).toEqual([copy]);
    expect(req.prompt).toContain(copy);
    call.resolve({ say: "", proposals: [proposal({ target: idFor(req.prompt, "T", "Weekly check-in"), text: "Here is a screenshot to look at." })] });
    await until("the answer", answered(h, card.id));
    await carry(h, () => h.corgi.messages().length === 1);
    const s = h.corgi.messages()[0].stdin!;
    expect(pictureLines(s)).toEqual([`Picture: ${copy}`]);
    expect(s.split("\n").at(-2)).toBe(`Picture: ${copy}`);
  });

  test("a new thread's first prompt: the owner's words exactly, then the picture line", async () => {
    const h = harness();
    h.corgi.hold = false;
    await h.ready();
    const copy = copyIn(h, "new thread", "jpg");
    const said = "start a thread for this layout bug";
    const { card, req, call } = await askWith(h, [shot("new thread", "layout.JPG")], said);
    call.resolve({
      say: "",
      proposals: [proposal({ kind: "new_thread", workspace: idFor(req.prompt, "W", '"main"'), folder: idFor(req.prompt, "F", WORKSPACES[0].cwd), preset: idFor(req.prompt, "P", "Alpha low"), text: said })],
    });
    await until("the answer", answered(h, card.id));
    await carry(h, () => h.outboxFiles().length === 1);
    expect(h.corgi.messages()).toHaveLength(0);
    const launch = readLaunch(readFileSync(h.outboxFiles()[0], "utf8"));
    expect(launch.prompt).toBe(`${said}\nPicture: ${copy}`);
  });

  test("reopening a resolved card in the dispatcher's words sends the picture once and stores it there", async () => {
    const h = harness();
    h.corgi.hold = false;
    const old = h.file(7, { question: "Where do the reeds go?" });
    expect(h.store.say(old.id, "south bank", { resolve: true, reached: true }).ok).toBe(true);
    await h.ready();
    const copy = copyIn(h, "reeds");
    const { card, req, call } = await askWith(h, [shot("reeds")], "the reeds look wrong here");
    const wording = "The reeds in the attached picture look wrong; please revisit their placement.";
    call.resolve({ say: "", proposals: [proposal({ kind: "reopen", target: idFor(req.prompt, "C", "Where do the reeds go?"), text: wording })] });
    await until("the answer", answered(h, card.id));
    await carry(h, () => h.corgi.messages().length === 1);
    const s = h.corgi.messages()[0].stdin!;
    expect(s).toBe(`[whistle card ${old.id}] ${wording}\nPicture: ${copy}\n${replyLine(old.id)}`);
    await until("the old card to reopen", () => h.where(old.id) === "open");
    const back = h.readJson("open", old.id);
    expect(back.messages.filter((m: any) => m.from === "owner" && (m.pictures ?? []).includes(copy))).toHaveLength(1);
  });

  test("pictures from two messages on a card: the second call lists both, and the forward sends each exactly once", async () => {
    const h = harness();
    h.corgi.hold = false;
    await h.ready();
    const a = copyIn(h, "pic A"),
      b = copyIn(h, "pic B");
    const first = await askWith(h, [shot("pic A")], "first look");
    first.call.resolve({ say: "Which part?", proposals: [] });
    await until("the first answer", answered(h, first.card.id));
    // The follow-up on the card, with B only: A is on the earlier message.
    await h.keys(paste(shot("pic B")));
    await h.keys("the corner, and this one too");
    await h.keys(ENTER);
    await until("the second call", () => h.modelCalls.length === 2);
    const req = h.modelCalls[1].req;
    expect(req.prompt).toContain(a);
    expect(req.prompt).toContain(b);
    expect(req.dirs ?? []).toContain(dirname(a));
    h.modelCalls[1].resolve({ say: "", proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: "Please check both corners in these screenshots." })] });
    await until("the second answer", answered(h, first.card.id, 2));
    await carry(h, () => h.corgi.messages().length === 1);
    const s = h.corgi.messages()[0].stdin!;
    expect(count(s, `Picture: ${a}`)).toBe(1);
    expect(count(s, `Picture: ${b}`)).toBe(1);
    expect(pictureLines(s)).toHaveLength(2);
    expect(s.split("\n").at(-1)).toBe(replyLine(first.card.id));
  });

  test("after a restart, a stored proposal still carries the card's picture", async () => {
    const h = harness();
    await h.ready();
    const copy = copyIn(h, "restart");
    const { card, req, call } = await askWith(h, [shot("restart")], "keep this for later");
    call.resolve({ say: "", proposals: [proposal({ target: idFor(req.prompt, "T", "Weekly check-in"), text: "Please keep the attached picture for later." })] });
    await until("the answer", answered(h, card.id));

    const again = harness({ state: h.state });
    again.corgi.hold = false;
    await again.ready();
    await openCard(again, card.id);
    await carry(again, () => again.corgi.messages().length === 1);
    expect(again.modelCalls).toHaveLength(0);
    const s = again.corgi.messages()[0].stdin!;
    expect(pictureLines(s)).toEqual([`Picture: ${copy}`]);
    expect(s.split("\n").at(-2)).toBe(`Picture: ${copy}`);
  });

  test("an agent's card whose thread is gone: the answer's picture reaches the dispatcher and, after a restart, goes with the forward", async () => {
    const live = [{ pane: 7, title: "Lake drawdown" }];
    const h = harness({ threads: live });
    const c = h.file(9, { question: "Which sky colour?" });
    await h.ready();
    await openCard(h, c.id);
    const copy = copyIn(h, "violet sky");
    await h.keys(paste(shot("violet sky")));
    // No agent is on its topic: Enter proposes a new thread on it; Ctrl+O there asks the dispatcher, the picture going with the answer.
    await h.keys("violet" + ENTER + "\x0f");
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    expect(h.corgi.messages()).toHaveLength(0);
    const req = h.modelCalls[0].req;
    expect(req.prompt).toContain(copy);
    expect(req.dirs ?? []).toContain(dirname(copy));
    h.modelCalls[0].resolve({ say: "", proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: "violet" })] });
    await until("the answer", answered(h, c.id));

    const again = harness({ state: h.state, threads: live });
    again.corgi.hold = false;
    await again.ready();
    await openCard(again, c.id);
    await carry(again, () => again.corgi.messages().length === 1);
    const m = again.corgi.messages()[0];
    expect(m.args).toEqual(["message", "7", "--stdin"]);
    expect(pictureLines(m.stdin!)).toEqual([`Picture: ${copy}`]);
    expect(m.stdin!.split("\n").at(-2)).toBe(`Picture: ${copy}`);
    expect(m.stdin).toContain("violet");
  });
});

describe("the screen while a proposal has pictures", () => {
  test("no person named, and the copy (not the original) is what is drawn", async () => {
    const h = harness({ columns: 320 });
    await h.ready();
    const src = shot("screen");
    const copy = copyIn(h, "screen");
    const { card, req, call } = await askWith(h, [src], "check this");
    call.resolve({ say: "Lake thread.", proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: "check this" })] });
    await until("the answer", answered(h, card.id));
    h.app.draw();
    expect(flat(h.sink.text())).toContain(copy);
    expect(h.sink.text()).not.toContain(src);
    expect(words(h)).not.toMatch(PERSON_WORDS);
  });
});
