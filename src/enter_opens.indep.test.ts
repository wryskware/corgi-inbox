// Independent tests of opening a thread's card from its row (ENTER-OPENS).
// Expectations come from the requirements, not the code:
// - Enter on a row that stands for a thread, and a click on it, open a card and
//   never switch panes, send or file: a new (unfiled) card when the thread has
//   no card in view, else its most pressing one (your turn first, then priority
//   high > normal > low, then kind approval > chore > direction > look >
//   report, then the oldest), whatever the list's sort. A shipped pick is never
//   that card, stays in its fold, and Enter on its own row still objects;
// - Tab goes to the thread (`corgi focus PANE --viewer ID`) from the row and
//   from inside the opened card;
// - Esc out of an empty unfiled card leaves nothing behind; typed words keep a draft;
// - the unfiled card shows the thread's state, model, what it is about and its
//   last assistant message in full (line breaks kept, wrapped, never cut), with
//   the transcript's age except while it works; "reading" until the first read
//   ends; the summary and a plain "cannot be shown" line when it cannot be read;
//   Claude, Codex and Antigravity transcripts all work;
// - transcript text reaches neither the terminal nor the clipboard with an
//   escape sequence or control character in it;
// - a changed transcript is read again, and a read that ends after its card
//   closed never fills a later opening;
// - the reader looks only at the tail (2, 8, 32 MiB), never the whole file,
//   and a tail that starts mid-line still yields the complete message;
// - the hint for a selected thread row names Enter as opening and Tab as going to the thread.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording
// Corgi, a real CardStore and transcripts in temporary folders, a fixed clock.
// The reader itself (`lastAssistantMessage`) is checked on sparse temp files.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, click, deferred, DOWN, ENTER, ESC, harness, settle, TAB, until, UP, type Harness, type LiveThread } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import { lastAssistantMessage, type TranscriptExcerpt } from "./transcript";

afterEach(cleanAll);

const T0 = Date.parse("2026-12-09T12:00:00Z");
const MIB = 1 << 20;
const CTRL_P = "\x10",
  CTRL_R = "\x12";
const LAKE = "Lake drawdown";
const SUMMARY = { about: "Calibrate the lake gauges", inflight: "", needs: { kind: "question" as const, line: "Which gauge should I trust?" } };

const claudeAssistant = (text: string, model = "claude-opus-5-5") => JSON.stringify({ type: "assistant", message: { model, role: "assistant", content: [{ type: "text", text }] } });
const claudeUser = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: text } });
const codexAssistant = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });
const codexUser = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
const agyAssistant = (content: string) => JSON.stringify({ type: "PLANNER_RESPONSE", source: "MODEL", content });

/** Points pane `pane`'s agent in Corgi's list at `path`, as `provider`. */
function giveTranscript(h: Harness, pane: number, path: string | null, provider = "claude") {
  const list = JSON.parse(h.corgi.list);
  const p = list.result.panes.find((x: { id: number }) => x.id === pane);
  p.agent.provider = provider;
  if (path) p.agent.transcript = path;
  h.corgi.list = JSON.stringify(list);
}

/** `h.ready()`, with the providers Corgi's watch reports per pane (the harness's watch says "claude"). */
async function start(h: Harness, providers: Record<number, string> = {}) {
  const watch = () => {
    const w = h.watch();
    for (const ws of w.workspaces ?? []) for (const a of ws.agents) if (a.pane !== null && providers[a.pane]) (a as { provider: string }).provider = providers[a.pane];
    return w;
  };
  h.app.loadCards();
  h.app.onWatch(watch());
  await (h.app as any).refreshList();
  await settle();
  h.app.draw();
  return watch;
}

async function walkTo(h: Harness, key: string) {
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(DOWN);
  for (let i = 0; i < 30 && h.app.view().selected !== key; i++) await h.keys(UP);
  expect(h.app.view().selected).toBe(key);
}

/** The open card's rows, border included. */
function box(h: Harness): string[] {
  const top = h.sink.lines.findIndex(l => (l ?? "").includes("┌"));
  const bottom = h.sink.lines.findIndex((l, i) => i > top && (l ?? "").includes("└"));
  return top < 0 || bottom < 0 ? [] : h.sink.lines.slice(top, bottom + 1).map(l => l ?? "");
}
const boxText = (h: Harness) => box(h).join("\n");
/** The card's words with the border and wrapping undone: one space between words. */
const boxWords = (h: Harness) =>
  box(h)
    .map(l => l.replace(/[│┌┐└┘─]/g, " "))
    .join(" ")
    .replace(/\s+/g, " ");

const drafts = (h: Harness) => h.app.view().entries.filter(e => e.t === "draft");
/** Nothing went to Corgi but `list` (no focus, no message), and nothing was filed. */
function nothingDone(h: Harness, filedBefore = 0) {
  expect(h.corgi.writes()).toEqual([]);
  expect(h.store.open()).toHaveLength(filedBefore);
  expect(h.outboxFiles()).toEqual([]);
}

describe("a thread's row opens a card and never switches panes", () => {
  test("Enter on a waiting thread, a working fold row, an idle fold row and a pinned row, and a click on a row, each open an unfiled card to that thread; Esc leaves no draft", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: LAKE, status: "working" },
      { pane: 8, title: "Weekly check-in" },
      { pane: 9, title: "Survey worker" },
      { pane: 10, title: "Gauge reader", section: "ready" },
    ];
    const h = harness({ now: () => T0, threads });
    await h.ready();

    const opensDraft = async (pane: number, how: "enter" | "click") => {
      if (how === "enter") await h.keys(ENTER);
      else {
        const y = h.sink.lines.findIndex((l, i) => i > 0 && (l ?? "").includes(threads.find(t => t.pane === pane)!.title));
        expect(y).toBeGreaterThan(0);
        await h.keys(click(6, y + 1));
      }
      expect(h.app.screen.openKey).toBe(`draft:pane:${pane}`);
      expect(h.app.view().open?.card ?? null).toBeNull();
      await h.keys(ESC);
      expect(h.app.view().open).toBeNull();
      expect(drafts(h)).toEqual([]);
      nothingDone(h);
    };

    // A waiting thread that filed no card.
    await walkTo(h, "thread:pane:10");
    await opensDraft(10, "enter");
    // The working fold's row.
    await walkTo(h, "fold:working");
    await h.keys(ENTER);
    await walkTo(h, "thread:pane:7");
    await opensDraft(7, "enter");
    // The idle fold's rows, by Enter and by a click.
    await walkTo(h, "fold:quiet");
    await h.keys(ENTER);
    await walkTo(h, "thread:pane:8");
    await opensDraft(8, "enter");
    await opensDraft(8, "click");
    // A pinned thread's row (Ctrl+P on its idle row pins it into the block above the folds).
    await walkTo(h, "thread:pane:9");
    await h.keys(CTRL_P);
    expect(h.sink.text()).toMatch(/\bpinned\b/);
    await walkTo(h, "thread:pane:9");
    await opensDraft(9, "enter");
  });

  const older = (min: number) => new Date(T0 - min * 60_000).toISOString();
  const cases: { name: string; cards: Record<string, unknown>[]; want: number }[] = [
    { name: "a card that waits on you comes before a higher one that waits on the agent", cards: [{ kind: "approval", priority: "high", turn: "agent" }, { kind: "report", priority: "low", options: [], pick: null }], want: 1 },
    { name: "priority comes before kind", cards: [{ kind: "chore", priority: "normal", created: older(30) }, { kind: "look", priority: "high", blocks: "the release", created: older(10) }], want: 1 },
    { name: "kind comes before age", cards: [{ kind: "look", created: older(30) }, { kind: "chore", created: older(10) }], want: 1 },
    { name: "the oldest of equals", cards: [{ kind: "direction", created: older(10) }, { kind: "direction", created: older(30) }], want: 1 },
    { name: "a shipped pick is never the thread's card", cards: [{ kind: "look", ships_unless: true, created: older(30) }, { kind: "report", priority: "low", options: [], pick: null, created: older(10) }], want: 1 },
  ];
  for (const c of cases) {
    test(`Enter and a click on a thread's header open its most pressing card: ${c.name}`, async () => {
      const h = harness({ now: () => T0 });
      const filed = c.cards.map(over => h.file(7, over as any));
      h.file(8, { kind: "approval", priority: "high", blocks: "the deploy" } as any); // another thread's card that outranks them all
      await h.ready();
      await h.keys(ESC);
      const want = filed[c.want].id;

      await walkTo(h, "thread:pane:7");
      await h.keys(ENTER);
      expect(h.openId()).toBe(want);
      await h.keys(ESC);
      expect(h.app.view().open).toBeNull();

      const y = h.sink.lines.findIndex((l, i) => i > 0 && (l ?? "").includes(LAKE));
      await h.keys(click(6, y + 1));
      expect(h.openId()).toBe(want);
      nothingDone(h, c.cards.length + 1);
    });
  }

  test("under every sort, the sent trace's row opens the thread's most pressing card, not the sort's first", async () => {
    const h = harness({ now: () => T0 });
    h.corgi.hold = false;
    const answered = h.file(7, { kind: "direction", question: "Which gauge for the drawdown?" });
    const highLook = h.file(7, { kind: "look", priority: "high", blocks: "the release" } as any);
    h.file(7, { kind: "chore", options: [], pick: null } as any); // first under the kind sort
    h.file(7, { kind: "approval", priority: "high", blocks: "the deploy", turn: "agent" } as any); // first if turn were ignored
    await h.ready();
    await h.keys(ESC);
    await walkTo(h, `card:${answered.id}`);
    await h.keys(ENTER);
    await h.keys("Use the north gauge");
    await h.keys(ENTER);
    await until("the answer sent", () => h.corgi.messages().length === 1);
    expect(h.where(answered.id)).toBe("resolved");
    if (h.app.view().open) await h.keys(ESC);

    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      seen.add(h.app.screen.sort);
      await walkTo(h, "thread:pane:7");
      expect(h.sink.text()).toContain("Use the north gauge"); // the trace is still there
      await h.keys(ENTER);
      expect([h.app.screen.sort, h.openId()]).toEqual([h.app.screen.sort, highLook.id]);
      await h.keys(ESC);
      await h.keys(CTRL_R);
    }
    expect(seen.has("kind")).toBe(true);
    expect(h.corgi.writes()).toHaveLength(1); // only the answer: Enter on the row sent nothing and focused nothing
  });

  test("a thread whose only card is a shipped pick gets an unfiled card; the pick stays in its fold unobjected, and Enter on its own row objects", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, section: "ready" }, { pane: 8, title: "Weekly check-in" }] });
    const pick = h.file(7, { kind: "look", ships_unless: true });
    await h.ready();
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toBe("draft:pane:7");
    await h.keys(ESC);
    expect(h.store.find(pick.id)?.card.ships_unless).toBe(true);
    expect(h.store.find(pick.id)?.card.objected_at).toBeUndefined();
    nothingDone(h, 1);

    await walkTo(h, "fold:shipped");
    await h.keys(ENTER);
    await walkTo(h, `shipped:${pick.id}`);
    await h.keys(ENTER);
    await settle();
    expect(h.store.find(pick.id)?.card.ships_unless).toBe(false);
    expect(h.openId()).toBe(pick.id);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("Tab goes to the thread from its row and from inside its opened card, and sends nothing", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE }, { pane: 10, title: "Gauge reader", needs_input: true }] });
    await h.ready();
    await walkTo(h, "thread:pane:10");
    await h.keys(TAB);
    await until("the focus from the row", () => h.corgi.writes().length === 1);
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toBe("draft:pane:10");
    await h.keys(TAB);
    await until("the focus from the card", () => h.corgi.writes().length === 2);
    expect(h.corgi.writes().map(w => w.args)).toEqual([
      ["focus", "10", "--viewer", "42"],
      ["focus", "10", "--viewer", "42"],
    ]);
    expect(h.corgi.messages()).toEqual([]);
    expect(h.store.open()).toEqual([]);
  });

  test("Esc out of an unfiled card with words typed keeps them as a draft that opens again; nothing is sent or filed", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, section: "ready" }] });
    await h.ready();
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    await h.keys("half a thought about gauges");
    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    expect(drafts(h).map(e => (e as { key: string }).key)).toEqual(["draft:pane:7"]);
    await walkTo(h, "draft:pane:7");
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toBe("draft:pane:7");
    expect(boxText(h)).toContain("half a thought about gauges");
    nothingDone(h);
  });

  test("the hint for a selected thread row names Enter as opening and Tab as going to the thread", async () => {
    const h = harness({ now: () => T0, columns: 180, threads: [{ pane: 7, title: LAKE, section: "ready" }] });
    await h.ready();
    await walkTo(h, "thread:pane:7");
    const text = h.sink.text();
    expect(text).toMatch(/Enter open/);
    expect(text).toMatch(/Tab go(es)? to (the|its) thread/);
    expect(text).not.toMatch(/Enter go(es)? to the thread/);
  });
});

describe("the unfiled card shows the thread", () => {
  test("a Claude thread: model, what it is about, and its whole last message with line breaks kept, wrapped, uncut, with the transcript's age", async () => {
    const h = harness({ now: () => T0, columns: 90, threads: [{ pane: 7, title: LAKE, section: "ready" }] });
    const path = join(h.state, "claude.jsonl");
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ") + " FINAL-WORD";
    const message = `First line of the answer.\nSecond line, after a break.\n${long}`;
    writeFileSync(path, [claudeUser("check the gauges"), claudeAssistant("an older answer"), claudeAssistant(message), claudeUser("a later prompt with no answer yet")].join("\n") + "\n");
    utimesSync(path, (T0 - 3 * 3_600_000) / 1000, (T0 - 3 * 3_600_000) / 1000);
    giveTranscript(h, 7, path);
    h.app.d.summaries.get = (() => SUMMARY) as any;
    await h.ready();
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    await until("the last message on the card", () => boxText(h).includes("FINAL-WORD"));

    const rows = box(h);
    const first = rows.findIndex(l => l.includes("First line of the answer."));
    const second = rows.findIndex(l => l.includes("Second line, after a break."));
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first); // the line break is kept
    expect(boxWords(h)).toContain(long); // every word, in order, none cut
    expect(rows.every(l => l.length <= 90)).toBe(true);
    expect(boxText(h)).not.toContain("an older answer");
    expect(boxText(h)).toContain(SUMMARY.about);
    expect(boxText(h)).toMatch(/Opus/);
    expect(boxText(h)).toMatch(/its last message · 3h ago/);
    expect(boxText(h)).not.toMatch(/reading/);
    nothingDone(h);
  });

  test("a working Codex thread, opened from the working fold: its state and last message, with no age", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, status: "working" }] });
    const path = join(h.state, "rollout.jsonl");
    writeFileSync(path, [codexUser("port the parser"), codexAssistant("Ported the parser; tests next."), codexUser("go on")].join("\n") + "\n");
    utimesSync(path, (T0 - 3 * 3_600_000) / 1000, (T0 - 3 * 3_600_000) / 1000);
    giveTranscript(h, 7, path, "codex");
    h.app.d.summaries.get = (() => ({ ...SUMMARY, about: "Port the transcript parser" })) as any;
    await start(h, { 7: "codex" });
    await walkTo(h, "fold:working");
    await h.keys(ENTER);
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    expect(h.app.screen.openKey).toBe("draft:pane:7");
    await until("the last message on the card", () => boxText(h).includes("Ported the parser; tests next."));
    const label = box(h).find(l => l.includes("its last message")) ?? "";
    expect(label).not.toBe("");
    expect(label).not.toMatch(/\bago\b/);
    expect(boxText(h)).toMatch(/\bworking\b/);
    expect(boxText(h)).toContain("Port the transcript parser");
    nothingDone(h);
  });

  const unreadable: { name: string; make: (dir: string) => { path: string | null; provider: string }; summary: boolean }[] = [
    { name: "no transcript path", make: () => ({ path: null, provider: "claude" }), summary: true },
    { name: "a provider with no parser", make: d => (writeFileSync(join(d, "t.jsonl"), claudeAssistant("hidden words") + "\n"), { path: join(d, "t.jsonl"), provider: "mystery" }), summary: true },
    { name: "a missing file", make: d => ({ path: join(d, "gone.jsonl"), provider: "claude" }), summary: true },
    { name: "no assistant message", make: d => (writeFileSync(join(d, "t.jsonl"), claudeUser("only a prompt") + "\n"), { path: join(d, "t.jsonl"), provider: "claude" }), summary: true },
    { name: "no transcript path and no summary", make: () => ({ path: null, provider: "claude" }), summary: false },
  ];
  for (const u of unreadable) {
    test(`when the last message cannot be read (${u.name}) the card says so plainly${u.summary ? " and shows the summary" : ""}, and stops reading`, async () => {
      const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, section: "ready" }] });
      const { path, provider } = u.make(h.state);
      giveTranscript(h, 7, path, provider);
      if (u.summary) h.app.d.summaries.get = (() => SUMMARY) as any;
      await start(h, { 7: provider });
      await walkTo(h, "thread:pane:7");
      await h.keys(ENTER);
      await until("the cannot-be-shown line", () => /cannot be shown/.test(boxText(h)));
      await settle();
      h.app.draw();
      expect(boxText(h)).not.toMatch(/reading/);
      expect(boxText(h)).not.toContain("hidden words");
      if (u.summary) expect(boxText(h)).toContain(SUMMARY.needs.line);
      nothingDone(h);
    });
  }

  test("an Antigravity message's escape sequences and control characters reach neither the terminal nor the copied text", async () => {
    const copied: string[] = [];
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, section: "ready" }], copy: s => copied.push(s) });
    const path = join(h.state, "steps.jsonl");
    const evil = "Gauge north\x1b]0;PWNED\x07 then\x9b2J south\x08\x08 and\r over\x1bPq here\x1b\\ end";
    writeFileSync(path, agyAssistant(evil) + "\n");
    giveTranscript(h, 7, path, "antigravity");
    await start(h, { 7: "antigravity" });
    const raw: string[] = [];
    const write = h.app.d.stdout.write.bind(h.app.d.stdout);
    h.app.d.stdout.write = ((s: string) => (raw.push(s), write(s))) as typeof h.app.d.stdout.write;
    await walkTo(h, "thread:pane:7");
    await h.keys(ENTER);
    await until("the message on the card", () => h.sink.row("Gauge north") >= 0);
    const out = raw.join("");
    expect(out).toContain("Gauge north"); // the capture saw the card drawn
    for (const bad of ["\x1b]0;", "\x07", "\x9b", "\x08", "\r", "\x1bP"]) expect(out.includes(bad)).toBe(false);

    const y = h.sink.row("Gauge north") + 1;
    const x = h.sink.lines[y - 1].indexOf("Gauge north") + 1;
    const end = h.sink.lines[y - 1].trimEnd().length - 1;
    await h.keys(`\x1b[<0;${x};${y}M\x1b[<32;${end};${y}M\x1b[<0;${end};${y}m`);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("Gauge north");
    expect(copied[0]).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  });
});

describe("reading the last message again", () => {
  test("reading until the first read ends; a changed transcript is read again on the next opening; a read that ends after its card closed never fills a later opening", async () => {
    const h = harness({ now: () => T0, threads: [{ pane: 7, title: LAKE, section: "ready" }] });
    const path = join(h.state, "claude.jsonl");
    writeFileSync(path, claudeAssistant("on disk") + "\n");
    giveTranscript(h, 7, path);
    const reads: ((text: string) => void)[] = [];
    h.app.d.readLastMessage = (_provider, _path, stamp) => {
      const d = deferred<TranscriptExcerpt | null>();
      reads.push(text => d.resolve({ text, size: stamp!.size, mtimeMs: stamp!.mtimeMs }));
      return d.promise;
    };
    const open = async () => {
      await walkTo(h, "thread:pane:7");
      await h.keys(ENTER);
      expect(h.app.screen.openKey).toBe("draft:pane:7");
    };
    await h.ready();

    await open();
    expect(reads).toHaveLength(1);
    expect(boxText(h)).toMatch(/reading/);
    reads[0]("first words");
    await settle();
    expect(boxText(h)).toContain("first words");
    await h.keys(ESC);

    // The transcript grows while the card is closed: opening it again reads it again.
    appendFileSync(path, claudeUser("more") + "\n");
    await open();
    expect(reads).toHaveLength(2);
    reads[1]("second words");
    await settle();
    expect(boxText(h)).toContain("second words");
    expect(boxText(h)).not.toContain("first words");
    await h.keys(ESC);

    // It grows again; the card is opened and closed before the read ends, and the read ends while it is closed.
    appendFileSync(path, claudeUser("even more") + "\n");
    await open();
    expect(reads).toHaveLength(3);
    await h.keys(ESC);
    reads[2]("stale words");
    await settle();
    // Opened again on the unchanged file: the stale read is not what fills it.
    await open();
    await settle();
    h.app.draw();
    expect(boxText(h)).not.toContain("stale words");
    expect(reads).toHaveLength(4);
    reads[3]("fresh words");
    await settle();
    expect(boxText(h)).toContain("fresh words");
    nothingDone(h);
  });
});

describe("the reader reads only the transcript's tail", () => {
  // Sparse files: the filler is NUL bytes on one long line, which no parser takes for a message.
  function sparse(dir: string, head: string, filler: number, tail: string) {
    const path = join(dir, "big.jsonl");
    writeFileSync(path, head);
    truncateSync(path, head.length + filler);
    appendFileSync(path, "\n" + tail);
    return path;
  }

  test("an assistant message about 10 MiB before the end is found (past the 2 and 8 MiB tails), and a tail that starts mid-line still yields it whole", async () => {
    const dir = tmpDir();
    try {
      // 30 MiB of filler before it, so the 32 MiB tail starts in the middle of that line.
      const path = sparse(dir, claudeAssistant("too old to matter") + "\n", 30 * MIB, claudeAssistant("the newest answer\nin two lines") + "\n");
      truncateSync(path, Bun.file(path).size + 10 * MIB);
      appendFileSync(path, "\n" + claudeUser("a prompt after it") + "\n");
      const got = await lastAssistantMessage("claude", path);
      expect(got?.text).toBe("the newest answer\nin two lines");
    } finally {
      cleanup(dir);
    }
  });

  test("an assistant message more than 32 MiB before the end is not read: the whole file never is", async () => {
    const dir = tmpDir();
    try {
      const path = sparse(dir, claudeAssistant("beyond the last tail") + "\n", 40 * MIB, claudeUser("a prompt") + "\n");
      expect(await lastAssistantMessage("claude", path)).toBeNull();
    } finally {
      cleanup(dir);
    }
  });

  test("a last message longer than the 2 MiB tail comes back complete, not the piece inside the tail", async () => {
    const dir = tmpDir();
    try {
      const path = join(dir, "t.jsonl");
      const text = "BEGIN " + "lorem ipsum ".repeat(Math.ceil((2.5 * MIB) / 12)) + "END";
      writeFileSync(path, [claudeAssistant("an earlier answer"), claudeAssistant(text)].join("\n") + "\n");
      const got = await lastAssistantMessage("claude", path);
      expect(got?.text.length).toBe(text.length);
      expect(got?.text === text).toBe(true);
    } finally {
      cleanup(dir);
    }
  });
});
