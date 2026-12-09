//! OFFER: an agent offers a new topic on its card, and Ctrl+T (or `/new` in that card) takes it through SPAWN's confirm
//! step. Filing goes through `runCardCommand`; the screen through the harness. Nothing real runs.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENTER, ESC, cleanAll, harness, PERSON_WORDS, settle, until, type Harness } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, normalize, type Card, type Offer } from "./cards";
import { askArgs, reportArgs } from "../mod/hooks/whistle";
import { readLaunch, type Launch } from "./send";

const CTRL_T = "\x14";
const CTRL_D = "\x04";

afterEach(cleanAll);

// ---- filing ----

function cli() {
  const dir = tmpDir();
  const store = new CardStore(dir);
  const doc = join(dir, "design.md");
  writeFileSync(doc, "# the parser\n");
  const run = async (cmd: string, argv: string[]) => {
    let out = "", err = "";
    const io: CliIO = { env: { CORGI_PANE: "7" }, cwd: "/w", corgi: null, store, out: s => (out += s), err: s => (err += s) };
    const code = await runCardCommand(cmd, argv, io);
    return { code, out, err };
  };
  const raw = (id: string) => JSON.parse(readFileSync(join(dir, "open", id + ".json"), "utf8"));
  return { dir, store, doc, run, raw, done: () => cleanup(dir) };
}

const ASK = ["--kind", "look", "--question", "Which sky?", "--option", "A: dark", "--option", "B: violet", "--pick", "B", "--why", "logo"];

test("ask and report store the offer: a clean title, the doc's path and the brief as written", async () => {
  const c = cli();
  try {
    const a = await c.run("ask", [...ASK, "--offer-topic", "  Parser\nredesign\t", "--offer-doc", c.doc, "--offer-brief", "Read the doc.\n\n  Then the tests."]);
    expect(a).toMatchObject({ code: 0, err: "" });
    expect(c.raw(a.out.trim()).offer).toEqual({ title: "Parser redesign", doc: c.doc, brief: "Read the doc.\n\n  Then the tests." });
    const r = await c.run("report", ["Done; the parser needs a redesign.", "--offer-topic", "Parser redesign"]);
    expect(r.code).toBe(0);
    expect(c.raw(r.out.trim()).offer).toEqual({ title: "Parser redesign" });
    // A card with no offer has no `offer` field at all.
    const plain = await c.run("ask", ASK);
    expect("offer" in c.raw(plain.out.trim())).toBe(false);
    const keys = Object.keys(c.raw(a.out.trim())).filter(k => k !== "offer");
    expect(keys).toEqual(Object.keys(c.raw(plain.out.trim())));
  } finally {
    c.done();
  }
});

test("a bad offer is refused with what is wrong, and nothing is filed", async () => {
  const c = cli();
  try {
    const cases: [string[], RegExp][] = [
      [["--offer-doc", "/x/doc.md"], /--offer-doc goes with --offer-topic TITLE, which is missing/],
      [["--offer-brief", "words"], /--offer-brief goes with --offer-topic TITLE, which is missing/],
      [["--offer-doc", "/x", "--offer-brief", "w"], /--offer-doc and --offer-brief go with --offer-topic/],
      [["--offer-topic", " \n\t "], /--offer-topic is empty/],
      [["--offer-topic", "x".repeat(81)], /81 characters, over 80/],
      [["--offer-topic", "T", "--offer-doc", "docs/design.md"], /--offer-doc must be an absolute path: docs\/design.md/],
      [["--offer-topic", "T", "--offer-doc", "/no/such/doc.md"], /--offer-doc does not exist: \/no\/such\/doc.md/],
      [["--offer-topic", "T", "--offer-brief", "w".repeat(2001)], /over 2000: put it in a doc and give its path with --offer-doc/],
    ];
    for (const [flags, why] of cases) {
      for (const cmd of ["ask", "report"]) {
        const r = await c.run(cmd, cmd === "ask" ? [...ASK, ...flags] : ["Done.", ...flags]);
        expect(r.code).toBe(2);
        expect(r.err).toMatch(why);
      }
    }
    // Exactly 80 and 2000 are taken; wide characters count as one each.
    const ok = await c.run("ask", [...ASK, "--offer-topic", "界".repeat(80), "--offer-brief", "w".repeat(2000)]);
    expect(ok.code).toBe(0);
    expect(c.store.open()).toHaveLength(1);
    // Not on reply.
    const reply = await c.run("reply", [ok.out.trim(), "words", "--offer-topic", "T"]);
    expect(reply.code).toBe(2);
  } finally {
    c.done();
  }
});

test("a filing with an offer succeeds when the topics folder cannot be written", async () => {
  const c = cli();
  try {
    writeFileSync(join(c.dir, "topics"), "not a folder");
    const r = await c.run("report", ["Done.", "--offer-topic", "Next step", "--offer-doc", c.doc]);
    expect(r.code).toBe(0);
    expect(c.raw(r.out.trim()).offer).toEqual({ title: "Next step", doc: c.doc });
  } finally {
    c.done();
  }
});

test("show prints the offer and whether it started; mine marks the card", async () => {
  const c = cli();
  try {
    const id = (await c.run("report", ["Done.", "--offer-topic", "Parser redesign", "--offer-doc", c.doc, "--offer-brief", "two\nlines"])).out.trim();
    const shown = (await c.run("show", [id])).out;
    expect(shown).toContain("offers a new topic: Parser redesign");
    expect(shown).toContain(`doc: ${c.doc}`);
    expect(shown).toContain("brief: two\n    lines");
    expect(shown).toContain("not started yet");
    expect((await c.run("mine", [])).out).toContain("(offers a new topic)");
    expect(c.store.startOffer(id, "Parser redesign", new Date("2026-12-09T10:00:00Z")).ok).toBe(true);
    expect((await c.run("show", [id])).out).toContain('started as "Parser redesign" (2026-12-09T10:00:00.000Z)');
    expect((await c.run("mine", [])).out).toContain("(its offered topic was started)");
    expect(JSON.parse((await c.run("show", [id, "--json"])).out).card.offer.started).toEqual({ at: "2026-12-09T10:00:00.000Z", title: "Parser redesign" });
    // A second start of the same offer is refused.
    expect(c.store.startOffer(id, "again").ok).toBe(false);
  } finally {
    c.done();
  }
});

test("the reader keeps a well-formed offer and drops a malformed one; the card stays a card", () => {
  const base = { id: "20261209-abcde", question: "Done.", created: "2026-12-09T10:00:00Z", options: [], kind: "report", from: { pane: 7 }, messages: [] };
  const good: Offer = { title: "T", doc: "/d.md", brief: "b", started: { at: "2026-12-09T11:00:00Z", title: "T" } };
  expect(normalize({ ...base, offer: good })?.offer).toEqual(good);
  expect(normalize({ ...base, offer: { title: "T" } })?.offer).toEqual({ title: "T" });
  for (const bad of [5, "T", null, [], { title: "" }, { title: 3 }, { title: "T", doc: 1 }, { title: "T", brief: {} }, { title: "T", started: "yes" }, { title: "T", started: { at: 1, title: "x" } }]) {
    const card = normalize({ ...base, offer: bad });
    expect(card).not.toBeNull();
    expect(card!.question).toBe("Done.");
    expect("offer" in card!).toBe(false);
  }
});

test("the tools pass the offer on as flags; an empty field is not given", () => {
  const offer = { offer_topic: "Parser redesign", offer_doc: "/w/docs/parser.md", offer_brief: "-starts with a dash\nand two lines" };
  expect(askArgs({ kind: "chore", question: "Q?", ...offer })).toEqual([
    "ask", "--kind=chore", "--question=Q?", "--offer-topic=Parser redesign", "--offer-doc=/w/docs/parser.md", "--offer-brief=-starts with a dash\nand two lines",
  ]);
  expect(reportArgs({ text: "x", ...offer })).toEqual([
    "report", "--stdin", "--offer-topic=Parser redesign", "--offer-doc=/w/docs/parser.md", "--offer-brief=-starts with a dash\nand two lines",
  ]);
  expect(reportArgs({ text: "x", offer_topic: "T", offer_doc: "", offer_brief: "  " })).toEqual(["report", "--stdin", "--offer-topic=T"]);
  expect(askArgs({ kind: "chore", question: "Q?" })).toEqual(["ask", "--kind=chore", "--question=Q?"]);
});

// ---- on screen, and taking it ----

const DOC = "/w/main/docs/parser-design.md";

/** A report from pane 7 offering a new topic, with a back-and-forth. */
function offering(h: Harness, offer: Offer = { title: "Parser redesign", doc: DOC, brief: "Start from the grammar.\nIgnore the lexer." }): Card {
  const c = h.file(7, { kind: "report", question: "The parser notes are done\nIt needs its own topic.", options: [], pick: null, offer } as any);
  h.store.say(c.id, "thanks", { reached: true, wantsReply: true });
  h.store.reply(c.id, { text: "Noted." }, h.asker(7));
  return h.store.get(c.id)!;
}

async function openCard(h: Harness, id: string) {
  await h.ready();
  h.app.screen.openCard(id);
  h.app.draw();
}

/** Enter on the open proposal, and the launch file it wrote. */
async function startIt(h: Harness, n = 1): Promise<Launch> {
  const had = h.outboxFiles();
  await h.keys(ENTER);
  await until("the launch", () => h.outboxFiles().length === n && h.corgi.writes().length === n);
  return readLaunch(readFileSync(h.outboxFiles().find(f => !had.includes(f))!, "utf8"));
}

/** The tab with no card open. */
async function list(h: Harness) {
  await h.ready();
  h.app.screen.select(null);
  h.app.draw();
}

const file = (h: Harness, id: string) => h.readJson("open", id);

test("the open card shows the offer's line under its text, the hint names Ctrl+T, and the list row carries a mark", async () => {
  const h = harness();
  const c = offering(h);
  const plain = h.file(8, { kind: "report", question: "Nothing to offer", options: [], pick: null });
  await list(h);
  const rowOf = (s: string) => h.sink.lines[h.sink.row(s)] ?? "";
  expect(rowOf("The parser notes are done")).toContain("+topic");
  expect(rowOf("Nothing to offer")).not.toContain("+topic");
  h.app.screen.openCard(c.id);
  h.app.draw();
  const text = h.sink.text();
  expect(text).toContain(`offers a new topic: Parser redesign  doc ${DOC}`);
  expect(text).toContain("Ctrl+T start it as a new topic");
  // Under the card's text, before the back-and-forth.
  expect(h.sink.row("offers a new topic")).toBeGreaterThan(h.sink.row("It needs its own topic."));
  expect(h.sink.row("offers a new topic")).toBeLessThan(h.sink.row("Noted."));
  // A card with no offer: no line, no Ctrl+T.
  h.app.screen.openCard(plain.id);
  h.app.draw();
  expect(h.sink.text()).not.toContain("offers a new topic");
  expect(h.sink.text()).not.toContain("Ctrl+T");
});

test("an offer with only words shows their first words; wide text never makes a row wider than the screen", async () => {
  const h = harness({ columns: 50 });
  const c = offering(h, { title: "解析器の再設計 🚀 ".repeat(8), brief: "語".repeat(300) });
  await openCard(h, c.id);
  expect(h.sink.text()).toContain("offers a new topic: 解析器");
  for (const l of h.sink.lines) expect(Bun.stringWidth(l ?? "")).toBeLessThanOrEqual(50);
  await h.keys(ESC);
  for (const l of h.sink.lines) expect(Bun.stringWidth(l ?? "")).toBeLessThanOrEqual(50);
});

test("Ctrl+T takes the offer: its title, your words, the offer in the brief; started once, the card otherwise unchanged", async () => {
  const h = harness();
  const c = offering(h);
  await openCard(h, c.id);
  const before = file(h, c.id);
  await h.keys("check it against the tests" + CTRL_T);
  const proposal = h.openId()!;
  expect(proposal).not.toBe(c.id);
  expect(h.sink.text()).toContain("titled Parser redesign");
  expect(h.corgi.writes()).toEqual([]);
  expect(file(h, c.id)).toEqual(before);
  const launch = await startIt(h);
  expect(launch.topic).toMatchObject({ title: "Parser redesign", from: { card: c.id } });
  const p = launch.prompt;
  const order = ["The user's words:", "check it against the tests", "The session that filed the card offered this as a new topic",
    '- its title: "Parser redesign"', `- the doc to read first, which that session wrote for whoever picks this up: ${DOC}`,
    "- its words, as written:\nStart from the grammar.\nIgnore the lexer.", "The card, in full, as it stands:", "The report:"];
  const at = order.map(s => p.indexOf(s));
  expect(at.every((x, i) => x >= 0 && (!i || x > at[i - 1]))).toBe(true);
  expect(p).not.toMatch(PERSON_WORDS);
  // Back on the card: open, nothing sent, its offer marked started and nothing else changed.
  expect(h.openId()).toBe(c.id);
  expect(h.corgi.messages()).toEqual([]);
  const after = file(h, c.id);
  expect(after.offer.started.title).toBe("Parser redesign");
  const { started, ...offer } = after.offer;
  expect({ ...after, offer }).toEqual(before);
  // Shown as started, with no key and no mark; Ctrl+T says so and makes nothing.
  expect(h.sink.text()).toContain("started as a new topic: Parser redesign");
  expect(h.sink.text()).not.toContain("Ctrl+T start it");
  const open = h.store.open().length;
  await h.keys(CTRL_T);
  expect(h.app.screen.ui("card:" + c.id).note).toContain('started already, as "Parser redesign"');
  expect(h.store.open()).toHaveLength(open);
  await h.keys(ESC);
  expect(h.sink.lines[h.sink.row("The parser notes are done")]).not.toContain("+topic");
  // `/new` on it now is a plain new topic from the card.
  h.app.screen.openCard(c.id);
  await h.keys("/new" + ENTER);
  const again = await startIt(h, 2);
  expect(again.topic?.title).toBe("The parser notes are done");
  expect(again.prompt).not.toContain("offered this as a new topic");
});

test("/new in a card with an offer takes it, with the preset and your words", async () => {
  const h = harness();
  const c = offering(h, { title: "Lexer cleanup" });
  await openCard(h, c.id);
  await h.keys("/new Beta high only the tokens");
  expect(h.sink.text()).toContain("Enter proposes the new topic this card offers, on Beta high");
  await h.keys(ENTER);
  const launch = await startIt(h);
  expect(launch.args).toContain("model-beta");
  expect(launch.topic?.title).toBe("Lexer cleanup");
  expect(launch.prompt).toContain("The user's words:\nonly the tokens");
  expect(launch.prompt).toContain('- its title: "Lexer cleanup"');
  expect(launch.prompt).not.toContain("the doc to read first");
  expect(file(h, c.id).offer.started.title).toBe("Lexer cleanup");
});

test("Ctrl+T on a card with no offer says so and does nothing", async () => {
  const h = harness();
  const c = h.file(7);
  await openCard(h, c.id);
  const open = h.store.open().length;
  await h.keys("my words" + CTRL_T);
  expect(h.openId()).toBe(c.id);
  expect(h.app.screen.ui("card:" + c.id).note).toContain("offers no new topic");
  expect(h.app.screen.ui("card:" + c.id).editor.text).toBe("my words");
  expect(h.store.open()).toHaveLength(open);
  expect(h.corgi.calls.filter(x => x.args[0] !== "list")).toEqual([]);
});

test("one offer, one topic: a second proposal made before the start starts nothing; dropping one leaves the offer untaken", async () => {
  const h = harness();
  const c = offering(h);
  await openCard(h, c.id);
  await h.keys(CTRL_T);
  const first = h.openId()!;
  // Closing the proposal leaves the offer as it was.
  await h.keys(CTRL_D);
  await settle();
  expect(h.where(first)).toBe("resolved");
  expect(file(h, c.id).offer.started).toBeUndefined();
  h.app.screen.openCard(c.id);
  await h.keys(CTRL_T);
  const second = h.openId()!;
  await h.keys(ESC);
  expect(h.openId()).toBe(c.id);
  await h.keys(CTRL_T);
  const third = h.openId()!;
  await startIt(h);
  expect(file(h, c.id).offer.started).toBeDefined();
  // The proposal left from before: Enter starts nothing and says why.
  h.app.screen.openCard(second);
  await h.keys(ENTER);
  await settle();
  expect(h.corgi.writes()).toHaveLength(1);
  expect(h.sink.text()).toContain("that offer was started already");
  expect(third).not.toBe(second);
});

test("the offer is marked started even when the card was closed before Enter", async () => {
  const h = harness();
  const c = offering(h);
  await openCard(h, c.id);
  await h.keys(CTRL_T);
  h.store.resolve(c.id);
  h.app.loadCards();
  await startIt(h);
  expect(h.readJson("resolved", c.id).offer.started.title).toBe("Parser redesign");
});

test("/seen leaves a report whose offer you have not taken, and says how many and why", async () => {
  const h = harness();
  const offered = offering(h);
  const plain = h.file(8, { kind: "report", question: "Plain report", options: [], pick: null });
  await list(h);
  await h.keys("/seen" + ENTER);
  expect(h.where(plain.id)).toBe("resolved");
  expect(h.where(offered.id)).toBe("open");
  expect(h.sink.text()).toContain("marked 1 report as seen · left 1 that offers a new topic you have not taken");
  // Opened, Enter on its empty input closes it as seen, taken or not.
  h.app.screen.openCard(offered.id);
  await h.keys(ENTER);
  await settle();
  expect(h.where(offered.id)).toBe("resolved");
  expect(h.readJson("resolved", offered.id).offer.started).toBeUndefined();
});
