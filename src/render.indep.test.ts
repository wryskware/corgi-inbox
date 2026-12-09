// Independent tests of what the tab draws (docs/design/PLAN-redesign.md: "The open card
// shows everything, wrapped and never cut"; build contract "The screen":
// "Every text wraps and is never cut: the question, options, messages, picture
// paths. An input grows with its text. A card taller than the screen scrolls
// inside itself, newest part showing"; and "Generic wording": the person is
// "you" on the screen and "the user" to an agent). Drawn through `App` into a
// sink that rebuilds the terminal's rows, at 120 and at 60 columns. Fixture
// texts are plain ASCII, so one character is one cell.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { wrap } from "./tui/text";
import { ALT_ENTER, CTRL_J, ENTER, PERSON_WORDS, cleanAll, harness, idFor, paste, proposal, settle, until, type Harness } from "../test/indep_harness";

afterEach(cleanAll);

const flat = (s: string) => s.replace(/[│┌┐└┘─▸›‹\s]+/g, " ");

const QUESTION =
  "Should the drawdown stop at the old shoreline, or keep going until the inlet runs dry? The second gives a longer event but leaves the east marsh without water for a season, and the players who come back next spring will find the reed beds brown unless somebody opens the north sluice first.";
const LONG_OPTION = "Run to the inlet: a long event in which the marsh dries out for one whole season and the reed colours change twice before the rains";
const WHY = "the dry marsh is what makes next season's regrowth visible from the path along the dam";
const MINE = "Two, but does the marsh come back by itself or does it need a nudge from the player at the north sluice before the rains arrive?";
const THEIRS =
  "By itself after one wet season. The player can speed it up by reopening the north sluice, which is already in the level as a prop. Should that be hinted at with a sign, or left to find?";

function pathOf(h: Harness) {
  const dir = join(h.state, "pictures", "lake-drawdown-reference-shots-for-the-december-build", "east-marsh");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "marsh-dry-season-from-the-dam-path-at-dusk.png");
  writeFileSync(p, "png");
  return p;
}

/** A card with every kind of long text on it, waiting on you, open at start. */
async function fullCard(columns: number, rows = 120) {
  const h = harness({ columns, rows });
  const picture = pathOf(h);
  const c = h.file(7, {
    question: QUESTION,
    options: [
      { label: "1", line: "Stop at the old shoreline: short event, marsh stays wet" },
      { label: "2", line: LONG_OPTION },
    ],
    pick: { label: "1", why: WHY },
    pictures: [picture],
  });
  expect(h.store.say(c.id, MINE, { wantsReply: true, reached: true }).ok).toBe(true);
  expect(h.store.reply(c.id, { text: THEIRS }, h.asker(7)).ok).toBe(true);
  await h.ready();
  expect(h.openId()).toBe(c.id);
  return { h, c, picture };
}

/** Whether `path` is drawn whole: its start on one row, the rest continuing on the rows below. */
function drawnWhole(lines: string[], path: string): boolean {
  for (let start = 0; start < lines.length; start++) {
    const at = (lines[start] ?? "").indexOf(path.slice(0, 16));
    if (at < 0) continue;
    let seen = lines[start].slice(at).replace(/[│\s]+$/, "");
    for (let r = start + 1; r < lines.length && seen.length < path.length; r++) {
      const piece = (lines[r] ?? "").replace(/^[│\s]+|[│\s]+$/g, "");
      if (!piece || !path.startsWith(seen + piece)) break;
      seen += piece;
    }
    if (seen === path) return true;
  }
  return false;
}

describe("every text on the open card is whole", () => {
  for (const columns of [120, 60])
    test(`at ${columns} columns: the question, a long option, the why, both messages and the picture's path, none cut; no row wider than the screen`, async () => {
      const { h, picture } = await fullCard(columns);
      const lines = h.sink.lines.map(l => l ?? "");
      for (const l of lines) expect([...l].length).toBeLessThanOrEqual(columns);
      const screen = flat(h.sink.text());
      for (const text of [QUESTION, LONG_OPTION, WHY, MINE, THEIRS]) {
        expect(text.length).toBeGreaterThan(60); // each one has to wrap at 60
        expect(screen).toContain(flat(text));
      }
      expect(drawnWhole(lines, picture)).toBe(true);
    });

  test("at 60 columns the question takes as many rows as wrapping it needs, at least", async () => {
    const { h } = await fullCard(60);
    // The card's inside is narrower than 60; the question needs at least the rows it takes at 60.
    const need = wrap(QUESTION, 60).length;
    const firstWords = QUESTION.slice(0, 20);
    const lastWords = QUESTION.slice(-20);
    const top = h.sink.row(firstWords),
      bottom = h.sink.lines.findIndex(l => (l ?? "").includes(lastWords));
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom - top + 1).toBeGreaterThanOrEqual(need);
  });

  test("a card taller than the screen shows its newest part: the reply and your draft", async () => {
    const { h } = await fullCard(60, 30);
    await h.keys("my draft at the bottom");
    const screen = flat(h.sink.text());
    expect(screen).not.toContain(flat(QUESTION.slice(0, 40))); // it is taller than the screen: the top is out of view
    expect(screen).toContain("my draft at the bottom");
    expect(screen).toContain("or left to find?");
  });
});

describe("the input grows with its text", () => {
  test("a long draft at 60 columns is shown whole across rows; Ctrl+J and a paste give new lines and send nothing", async () => {
    const h = harness({ columns: 60, rows: 60 });
    h.file(7, { options: [], pick: null, kind: "chore" });
    await h.ready();
    const long = "left to find, but put a dry sluice wheel in view from the path so it reads as something to try, and keep the sign off";
    await h.keys(long);
    expect(flat(h.sink.text())).toContain(long);
    const top = h.sink.row("left to find");
    const bottom = h.sink.row("keep the sign off");
    expect(bottom).toBeGreaterThan(top); // more than one row

    await h.keys(CTRL_J + "second line");
    await h.keys(paste("pasted one\rpasted two\n"));
    await settle(6);
    expect(h.corgi.messages()).toHaveLength(0);
    const rowOf = (s: string) => h.sink.row(s);
    expect(rowOf("second line")).toBeGreaterThan(bottom);
    expect(rowOf("pasted two")).toBeGreaterThan(rowOf("pasted one"));
  });
});

describe("nothing names a person: you on screen, the user to an agent", () => {
  test("an agent's card with your message shows it as yours, and no person's name or pronoun is drawn", async () => {
    const { h } = await fullCard(120);
    // The picture's path is data, not the program's words: the home folder in it is not counted.
    const screen = h.sink.text().replaceAll(homedir(), "~");
    expect(screen).not.toMatch(PERSON_WORDS);
    expect(screen).toMatch(/\byou\b/);
  });

  test("your card with the dispatcher's answer and a new-thread proposal: no person named", async () => {
    const h = harness({ columns: 120 });
    await h.ready();
    await h.keys("we need a proper save system: slots plus autosave");
    await h.keys(ENTER);
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    const p = h.modelCalls[0].req.prompt;
    h.modelCalls[0].resolve({
      say: "No running thread covers saving. I would start a thread for it.",
      proposals: [
        proposal({ kind: "new_thread", workspace: idFor(p, "W", '"main"'), folder: idFor(p, "F", "/w/main"), preset: idFor(p, "P", "Beta high"), text: "we need a proper save system: slots plus autosave", reason: "planning a new system" }),
        proposal({ target: idFor(p, "T", "Weekly check-in"), text: "we need a proper save system: slots plus autosave", reason: "it holds the unplanned list" }),
      ],
    });
    await until("the answer", () => h.store.open().some(c => c.messages.some(m => m.from === "dispatcher")));
    h.app.draw();
    const screen = h.sink.text();
    expect(flat(screen)).toContain("No running thread covers saving. I would start a thread for it.");
    expect(screen).toContain("Beta high");
    expect(screen).not.toMatch(PERSON_WORDS);
  });

  test("what a card sends a thread names no person", async () => {
    const h = harness();
    h.corgi.hold = false;
    const a = h.file(7);
    const b = h.file(8);
    await h.ready();
    await h.keys("first answer" + ENTER);
    await until("the first send", () => h.where(a.id) === "resolved");
    h.app.draw();
    expect(h.openId()).toBe(b.id);
    await h.keys("second answer" + ALT_ENTER);
    await until("the second send", () => h.corgi.messages().length === 2);
    for (const m of h.corgi.messages()) expect(m.stdin).not.toMatch(PERSON_WORDS);
  });
});
