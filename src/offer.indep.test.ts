// Independent tests of a new topic an agent offers on its card (OFFER), from docs/design/PLAN-topics.md
// ("An agent offers a new topic (package 5, OFFER)", with SPAWN's confirm step) and docs/reference.md
// (the agent commands, "Topics", "Keys", "State folder"), not from the code:
// - filing: the three flags on ask and report stored exactly, refused filings that name their flag and file
//   nothing, a doc never opened, malformed stored offers read as plain cards, show and mine;
// - the mod's tools: the schemas, the arguments read back by the real command, the descriptions;
// - the screen: the offer's line, the mark, the hint, widths, no control sequence of the agent's reaching the terminal;
// - Ctrl+T and /new: nothing sent, the card untouched, one proposal; Enter starts one thread, briefed with your
//   words, then the offer, then the card; the offer marked started and nothing else; one offer, one topic;
// - /seen, and what did not change.
// Driven through `App` with raw bytes (test/indep_harness.ts): a recording Corgi, a real CardStore in a temporary
// folder, a fixed clock. Filing goes through `runCardCommand` with a fake io. Nothing real runs.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, CTRL_J, ENTER, ESC, harness, paste, PERSON_WORDS, settle, until, type Harness, type LiveThread } from "../test/indep_harness";
import { cleanup, tmpDir } from "../test/helpers";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, type Card } from "./cards";
import type { CorgiRunner } from "./corgi";
import { readLaunch, type Launch } from "./send";
import { ASK_DESCRIPTION, ASK_SCHEMA, askArgs, REPLY_SCHEMA, REPORT_DESCRIPTION, REPORT_SCHEMA, reportArgs, tools } from "../mod/hooks/whistle";

const CTRL_T = "\x14";
const CTRL_D = "\x04";

const made: { dir: string; chmod?: string }[] = [];
afterEach(() => {
  cleanAll();
  while (made.length) {
    const m = made.pop()!;
    if (m.chmod) try { chmodSync(m.chmod, 0o700); } catch {}
    cleanup(m.dir);
  }
});
const dir = () => {
  const d = tmpDir();
  made.push({ dir: d });
  return d;
};
/** Changes a path's mode and restores it (to 0700) when the test ends, before its folder is removed. */
const chmodFor = (d: string, path: string, mode: number) => {
  chmodSync(path, mode);
  made.push({ dir: d, chmod: path });
};

const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (minAgo: number) => new Date(T0 - minAgo * 60_000);
const iso = (minAgo: number) => at(minAgo).toISOString();

/** Control characters other than a new line and a tab. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

// ---- filing through the real command, with a fake io ----

type Run = { code: number; out: string; err: string };
function cardCli(store: CardStore, pane = "7", corgi: CorgiRunner | null = null) {
  return async (cmd: string, argv: string[], stdin?: string): Promise<Run> => {
    let out = "", err = "";
    const io: CliIO = {
      env: { CORGI_PANE: pane }, cwd: "/w/main", corgi, store, now: () => at(5),
      out: s => (out += s), err: s => (err += s),
      ...(stdin !== undefined && { stdin: async () => stdin }),
    };
    const code = await runCardCommand(cmd, argv, io);
    return { code, out, err };
  };
}
const openFiles = (state: string) => (existsSync(join(state, "open")) ? readdirSync(join(state, "open")).filter(f => f.endsWith(".json")) : []);
const rawCard = (state: string, id: string) => JSON.parse(readFileSync(join(state, "open", id + ".json"), "utf8"));
const ASK = ["--kind", "direction", "--question", "Which gauge should the survey trust?", "--option", "A: north", "--option", "B: south", "--pick", "B", "--why", "it held steady"];

// ---- the tab ----

/** Pane 8 is in the second workspace, so a start in the source's workspace shows. */
const THREADS: LiveThread[] = [
  { pane: 7, title: "Lake drawdown", section: "ready" },
  { pane: 8, title: "Weekly check-in", workspace: 2, section: "ready" },
];
const tabNews = (h: Harness) => h.corgi.writes().filter(w => w.args[0] === "tab");
const ownerCards = (h: Harness) => [...h.store.open(), ...h.store.archived()].filter(c => c.origin === "owner");
const cardBytes = (h: Harness, id: string) => readFileSync(join(h.state, "open", id + ".json"));
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const lineWith = (h: Harness, s: string) => h.sink.lines.filter(l => (l ?? "").includes(s));

const OFFER = {
  title: "East gauge study",
  doc: "/w/second/docs/east-gauge.md",
  brief: "Read the doc first.\n\n  Then compare the winter logs.\nKeep the north gauge out of it.",
};
const QUESTION = "The gauge survey is done.\nThe east gauge drifted in a way that is not mine to chase now.";

function offering(h: Harness, pane = 8, over: Record<string, unknown> = {}): Card {
  return h.file(pane, { created: iso(20), kind: "report", question: QUESTION, options: [], pick: null, offer: { ...OFFER }, ...over } as any);
}

async function openCard(h: Harness, id: string) {
  await h.ready();
  h.app.screen.openCard(id);
  h.app.draw();
}

/** Enter on the open proposal, and what it launched (the n-th start in this test). */
async function start(h: Harness, n = 1): Promise<{ launch: Launch; args: string[] }> {
  await h.keys(ENTER);
  await until("the start", () => tabNews(h).length === n && h.outboxFiles().length === n);
  await settle(8);
  const file = h.outboxFiles().find(f => argAfter(tabNews(h)[n - 1].args, "--command").includes(f))!;
  return { launch: readLaunch(readFileSync(file, "utf8")), args: tabNews(h)[n - 1].args };
}

const proposalCount = (c: Card) => c.messages.flatMap(m => m.proposals ?? []).length;

describe("filing an offer", () => {
  test("ask and report store exactly what was given (title alone, with a doc, with a brief, all three); a card with none has no offer field and the same fields as before", async () => {
    const state = dir();
    const doc = join(state, "east gauge 'notes'.md");
    writeFileSync(doc, "notes\n");
    const run = cardCli(new CardStore(state));
    const given: [string[], Record<string, string>][] = [
      [["--offer-topic", "East gauge"], { title: "East gauge" }],
      [["--offer-topic", "East gauge", "--offer-doc", doc], { title: "East gauge", doc }],
      [["--offer-topic", "East gauge", "--offer-brief", "Start  from\n\n\tthe logs."], { title: "East gauge", brief: "Start  from\n\n\tthe logs." }],
      [["--offer-topic", "East gauge", "--offer-doc", doc, "--offer-brief", "Read it."], { title: "East gauge", doc, brief: "Read it." }],
    ];
    for (const [flags, offer] of given) {
      const a = await run("ask", [...ASK, ...flags]);
      expect([flags, a.code, a.err]).toEqual([flags, 0, ""]);
      expect(rawCard(state, a.out.trim()).offer).toEqual(offer);
      const r = await run("report", ["The survey is done.", ...flags]);
      expect([flags, r.code, r.err]).toEqual([flags, 0, ""]);
      expect(rawCard(state, r.out.trim()).offer).toEqual(offer);
    }
    // The fields of a card as cards.ts had them before this package (and SPAWN), as in spawn.indep.test.ts.
    const OLD_CARD = ["id", "topic", "created", "origin", "party", "from", "kind", "priority", "priority_by", "question", "options", "pick", "blocks", "pictures", "ships_unless", "objected_at", "messages", "turn", "resolved_at", "reopened_at", "withdrawn_at", "answer", "answered_at", "reached", "sent_to"];
    const withOffer = await run("ask", [...ASK, "--offer-topic", "East gauge"]);
    for (const [cmd, argv] of [["ask", ASK], ["report", ["The survey is done."]]] as const) {
      const plain = await run(cmd, [...argv]);
      expect(plain.code).toBe(0);
      const raw = rawCard(state, plain.out.trim());
      expect("offer" in raw).toBe(false);
      expect(Object.keys(raw).filter(k => !OLD_CARD.includes(k))).toEqual([]);
    }
    const plainAsk = rawCard(state, (await run("ask", ASK)).out.trim());
    expect(Object.keys(rawCard(state, withOffer.out.trim())).filter(k => k !== "offer").sort()).toEqual(Object.keys(plainAsk).sort());
  });

  test("each bad offer exits non-zero, names its flag on the error's first line, and files no card; 80 characters of title and 2000 of brief are taken", async () => {
    const state = dir();
    const doc = join(state, "doc.md");
    writeFileSync(doc, "x");
    const run = cardCli(new CardStore(state));
    const bad: [string[], string][] = [
      [["--offer-doc", doc], "--offer-topic"],
      [["--offer-brief", "some words"], "--offer-topic"],
      [["--offer-doc", doc, "--offer-brief", "some words"], "--offer-topic"],
      [["--offer-topic", ""], "--offer-topic"],
      [["--offer-topic", "    "], "--offer-topic"],
      [["--offer-topic", "t".repeat(81)], "--offer-topic"],
      [["--offer-topic", "East gauge", "--offer-doc", "docs/east.md"], "--offer-doc"],
      [["--offer-topic", "East gauge", "--offer-doc", join(state, "no-such-doc.md")], "--offer-doc"],
      [["--offer-topic", "East gauge", "--offer-brief", "b".repeat(2001)], "--offer-brief"],
    ];
    for (const [flags, named] of bad) {
      for (const [cmd, argv] of [["ask", ASK], ["report", ["The survey is done."]]] as const) {
        const r = await run(cmd, [...argv, ...flags]);
        const firstLine = r.err.split("\n")[0];
        expect([cmd, flags.map(f => f.slice(0, 20)), r.code !== 0, firstLine.includes(named)]).toEqual([cmd, flags.map(f => f.slice(0, 20)), true, true]);
        expect(openFiles(state)).toEqual([]);
      }
    }
    const title80 = "t".repeat(80), brief2000 = "b".repeat(2000);
    const ok = await run("ask", [...ASK, "--offer-topic", title80, "--offer-brief", brief2000]);
    expect([ok.code, ok.err]).toEqual([0, ""]);
    expect(rawCard(state, ok.out.trim()).offer).toEqual({ title: title80, brief: brief2000 });
  });

  // "kept as written" (docs/reference.md), against the title's "one clean line": the brief's own outer spaces and line
  // breaks are part of what was written.
  test("the brief is kept as written, its leading indentation and trailing line break included", async () => {
    const state = dir();
    const run = cardCli(new CardStore(state));
    const brief = "  - read the logs first\n  - then the doc\n";
    const r = await run("report", ["The survey is done.", "--offer-topic", "East gauge", "--offer-brief", brief]);
    expect(r.code).toBe(0);
    expect(rawCard(state, r.out.trim()).offer.brief).toBe(brief);
  });

  test("whistle reply takes none of the offer flags: refused, and the card is unchanged", async () => {
    const state = dir();
    const run = cardCli(new CardStore(state));
    const id = (await run("ask", ASK)).out.trim();
    const before = readFileSync(join(state, "open", id + ".json"));
    for (const flags of [["--offer-topic", "East gauge"], ["--offer-brief", "words"]]) {
      const r = await run("reply", [id, "More notes.", ...flags]);
      expect([flags, r.code !== 0]).toEqual([flags, true]);
      expect(readFileSync(join(state, "open", id + ".json")).equals(before)).toBe(true);
    }
  });

  test("a title with line breaks and terminal sequences is stored as one clean line", async () => {
    const state = dir();
    const run = cardCli(new CardStore(state));
    const r = await run("report", ["Done.", "--offer-topic", "  East\ngauge \x1b[31mstudy\x1b[0m\x1b]0;x\x07\r\n "]);
    expect(r.code).toBe(0);
    const title: string = rawCard(state, r.out.trim()).offer.title;
    expect(title).not.toMatch(/[\n\r\t]/);
    expect(title).not.toMatch(CONTROL);
    expect(title).not.toContain("[31m");
    expect(title).not.toContain("]0;");
    expect(title).toMatch(/^East\s+gauge\s+study$/);
  });

  test("a filing with an offer succeeds, with its offer, when the topics folder cannot be written", async () => {
    const state = dir();
    mkdirSync(join(state, "topics"), { recursive: true });
    chmodFor(state, join(state, "topics"), 0o500);
    const run = cardCli(new CardStore(state));
    const r = await run("report", ["The survey is done.", "--offer-topic", "East gauge", "--offer-brief", "Read the logs."]);
    expect(r.code).toBe(0);
    expect(rawCard(state, r.out.trim()).offer).toEqual({ title: "East gauge", brief: "Read the logs." });
  });
});

describe("reading an offer back", () => {
  test("show prints the offer's title, doc and every line of its brief, and whether it was started; mine marks a card that carries one", async () => {
    const state = dir();
    const doc = join(state, "east.md");
    writeFileSync(doc, "x");
    const store = new CardStore(state);
    const run = cardCli(store);
    const id = (await run("report", ["The survey is done.", "--offer-topic", "East gauge", "--offer-doc", doc, "--offer-brief", "First line.\nSecond line."])).out.trim();
    const plain = (await run("report", ["Another plain report."])).out.trim();
    const shown = await run("show", [id]);
    expect(shown.code).toBe(0);
    for (const s of ["East gauge", doc, "First line.", "Second line."]) expect([s, shown.out.includes(s)]).toEqual([s, true]);
    expect((await run("show", [plain])).out).not.toMatch(/offer/i);

    const mine = await run("mine", []);
    const lineOf = (first: string) => mine.out.split("\n").find(l => l.includes(first)) ?? "";
    expect(lineOf("The survey is done.")).toMatch(/offer/i);
    expect(lineOf("Another plain report.")).not.toBe("");
    expect(lineOf("Another plain report.")).not.toMatch(/offer/i);

    // Marked started (as a tab would), under a title distinct from the offer's.
    const raw = rawCard(state, id);
    raw.offer.started = { at: iso(1), title: "Gauge drift study" };
    writeFileSync(join(state, "open", id + ".json"), JSON.stringify(raw, null, 1));
    const after = await run("show", [id]);
    expect(after.code).toBe(0);
    expect(after.out).toContain("Gauge drift study");
    expect(after.out).toMatch(/started/i);
    expect(shown.out).not.toContain("Gauge drift study");
  });

  test("a stored offer that is malformed leaves a card that lists, opens, shows and can be answered, with no offer anywhere", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const malformed: unknown[] = [5, "East gauge", { doc: "/w/a.md" }, { title: 7 }, { title: "East gauge", doc: 5 }];
    const cards = malformed.map((offer, i) => {
      const c = h.file(7, { created: iso(30 - i), question: `Malformed offer ${i}?` });
      const raw = h.readJson("open", c.id);
      raw.offer = offer;
      writeFileSync(join(h.state, "open", c.id + ".json"), JSON.stringify(raw, null, 1));
      return c;
    });
    await h.ready();
    await h.keys(ESC);
    for (const [i, c] of cards.entries()) {
      const row = lineWith(h, `Malformed offer ${i}?`);
      expect([i, row.length]).toEqual([i, 1]);
      expect(row[0]).not.toContain("+topic");
    }
    const run = cardCli(h.store);
    for (const [i, c] of cards.entries()) {
      const shown = await run("show", [c.id]);
      expect([i, shown.code, shown.out.includes(`Malformed offer ${i}?`), /offer/i.test(shown.out.replace(`Malformed offer ${i}?`, ""))]).toEqual([i, 0, true, false]);
      h.app.screen.openCard(c.id);
      h.app.draw();
      expect(h.openId()).toBe(c.id);
      expect(h.sink.text()).toContain(`Malformed offer ${i}?`);
      expect(h.sink.lines.filter(l => /offers a new topic/i.test(l ?? ""))).toEqual([]);
      expect(h.sink.text()).not.toContain("Ctrl+T");
      await h.keys("1" + ENTER);
      await until(`the answer to ${i}`, () => h.where(c.id) === "resolved");
      expect(h.corgi.messages()).toHaveLength(i + 1);
    }
    expect(tabNews(h)).toEqual([]);
  });

  test("a doc that exists but cannot be read files as any other, and its content is in neither the card nor the brief", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const secret = "SECRET-CONTENT-OF-THE-DOC-31337";
    const docDir = dir();
    const doc = join(docDir, "locked.md");
    writeFileSync(doc, secret + "\n");
    chmodFor(docDir, doc, 0o000);
    const run = cardCli(h.store, "8", h.corgi);
    const r = await run("report", ["The gauge survey is done.", "--offer-topic", "East gauge", "--offer-doc", doc]);
    expect([r.code, r.err]).toEqual([0, ""]);
    const id = r.out.trim();
    expect(rawCard(h.state, id).offer).toEqual({ title: "East gauge", doc });
    expect(readFileSync(join(h.state, "open", id + ".json"), "utf8")).not.toContain(secret);
    await openCard(h, id);
    expect(h.sink.text()).not.toContain(secret);
    await h.keys(CTRL_T);
    expect(h.openId()).not.toBe(id);
    const { launch } = await start(h);
    expect(launch.prompt).toContain(doc);
    expect(launch.prompt).not.toContain(secret);
    expect(h.sink.text()).not.toContain(secret);
  });
});

describe("the mod's tools", () => {
  test("whistle_ask and whistle_report take offer_topic, offer_doc and offer_brief; whistle_reply does not", () => {
    for (const schema of [ASK_SCHEMA, REPORT_SCHEMA]) for (const f of ["offer_topic", "offer_doc", "offer_brief"]) expect([f, f in schema.properties]).toEqual([f, true]);
    for (const f of ["offer_topic", "offer_doc", "offer_brief"]) expect([f, f in REPLY_SCHEMA.properties]).toEqual([f, false]);
    const reply = tools.find(t => t.name === "whistle_reply")!;
    expect(Object.keys(reply.inputSchema.properties).filter(k => k.startsWith("offer"))).toEqual([]);
  });

  test("the arguments they make are read by the real command as the three flags, with dashes, spaces, quotes and line breaks kept", async () => {
    const state = dir();
    const doc = join(state, "east gauge \"draft\" 'v2'.md");
    writeFileSync(doc, "x");
    const run = cardCli(new CardStore(state));
    const title = "-n --offer-doc 'quoted' \"double\" title";
    const brief = "--offer-topic not this one\n  -x keep 'single' and \"double\"\n\nlast line";
    const fields = { offer_topic: title, offer_doc: doc, offer_brief: brief };

    const a = askArgs({ kind: "direction", question: "Which gauge?", options: ["A: north", "B: south"], pick: "B", why: "steady", ...fields });
    const asked = await run(a[0], a.slice(1));
    expect([asked.code, asked.err]).toEqual([0, ""]);
    expect(rawCard(state, asked.out.trim()).offer).toEqual({ title, doc, brief });

    const r = reportArgs({ text: "The survey is done.", ...fields });
    const reported = await run(r[0], r.slice(1), "The survey is done.");
    expect([reported.code, reported.err]).toEqual([0, ""]);
    const card = rawCard(state, reported.out.trim());
    expect(card.offer).toEqual({ title, doc, brief });
    expect(card.question).toBe("The survey is done.");

    // A title alone passes on alone.
    const alone = reportArgs({ text: "x", offer_topic: "-East gauge" });
    const filed = await run(alone[0], alone.slice(1), "x");
    expect(rawCard(state, filed.out.trim()).offer).toEqual({ title: "-East gauge" });
  });

  test("their descriptions say when to offer and never to start it yourself, speak of the user, and name no person", () => {
    for (const d of [ASK_DESCRIPTION, REPORT_DESCRIPTION]) {
      expect(d).toMatch(/offer/i);
      expect(d).toMatch(/when[^.]*\boffer|\boffer[^.]*\bwhen/i);
      expect(d).toMatch(/never start/i);
      expect(d).toMatch(/\bthe user\b/);
      expect(d).not.toMatch(PERSON_WORDS);
    }
    for (const schema of [ASK_SCHEMA, REPORT_SCHEMA])
      for (const f of ["offer_topic", "offer_doc", "offer_brief"] as const) expect((schema.properties as any)[f].description ?? "").not.toMatch(PERSON_WORDS);
  });
});

describe("the offer on screen", () => {
  test("an open card with an offer shows one line with the title and the doc's path, the hint names Ctrl+T, and its row carries a mark; a card with none shows neither", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const c = offering(h, 8);
    const plain = h.file(7, { created: iso(25), kind: "report", question: "A plain report.", options: [], pick: null });
    await openCard(h, c.id);
    const offerLines = lineWith(h, OFFER.title);
    expect(offerLines).toHaveLength(1);
    expect(offerLines[0]).toMatch(/offers? a new topic/i);
    expect(offerLines[0]).toContain(OFFER.doc);
    expect(h.sink.text()).toContain("Ctrl+T");

    h.app.screen.openCard(plain.id);
    h.app.draw();
    expect(h.sink.lines.filter(l => /offers? a new topic/i.test(l ?? ""))).toEqual([]);
    expect(h.sink.text()).not.toContain("Ctrl+T");

    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    const rowOffer = lineWith(h, "The gauge survey is done.");
    const rowPlain = lineWith(h, "A plain report.");
    expect([rowOffer.length, rowPlain.length]).toEqual([1, 1]);
    expect(rowOffer[0]).toContain("+topic");
    expect(rowPlain[0]).not.toContain("+topic");
  });

  test("with no doc, the line shows the first words of the brief", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const c = offering(h, 8, { offer: { title: OFFER.title, brief: "Compare the winter logs before anything else.\nMore below." } });
    await openCard(h, c.id);
    const line = lineWith(h, OFFER.title);
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("Compare the winter");
  });

  for (const columns of [40, 120]) {
    test(`at ${columns} columns no drawn line is wider than the screen, with a CJK and emoji title and a very long doc path, in the list, the card and the proposal`, async () => {
      const h = harness({ now: () => T0, threads: THREADS, columns, rows: 30 });
      const title = "東の水位計の漂流を調べる新しい話題🌊🙂".repeat(3).slice(0, 60);
      const doc = "/w/second/" + "非常に長いフォルダ名🌊-very-long-folder-name/".repeat(12) + "設計メモ🙂.md";
      const c = offering(h, 8, { offer: { title, doc, brief: "水位計🌊 ".repeat(200) } });
      offering(h, 7, { question: "別の報告🙂".repeat(30), offer: { title, brief: "言葉🌊".repeat(300) } });
      const tooWide = () => h.sink.lines.filter(l => Bun.stringWidth(l ?? "") > columns);
      await h.ready();
      await h.keys(ESC);
      expect(tooWide()).toEqual([]);
      h.app.screen.openCard(c.id);
      h.app.draw();
      expect(h.sink.lines.some(l => /offers? a new topic/i.test(l ?? ""))).toBe(true);
      expect(tooWide()).toEqual([]);
      await h.keys(CTRL_T);
      expect(h.openId()).not.toBe(c.id);
      expect(tooWide()).toEqual([]);
    });
  }

  test("control sequences in a hand-edited offer's title, doc and brief never reach the terminal, in the card, the list or the proposal, nor the new session's brief", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const raw: string[] = [];
    const write = h.app.d.stdout.write.bind(h.app.d.stdout);
    h.app.d.stdout.write = ((s: string) => (raw.push(s), write(s))) as typeof h.app.d.stdout.write;
    const bad = ["\x1b[31m", "\x1b]0;", "\x1b]52;c;", "\x07", "\x9b"];
    const withDoc = offering(h, 8, { offer: { title: "East \x1b]0;pwned\x07gauge", doc: "/w/second/\x1b[31mred\x1b[0m.md", brief: "Read \x1b]52;c;Zm9v\x07it.\x9b2J" } });
    const withBrief = offering(h, 8, { question: "Second report.", offer: { title: "West\x1b[31m gauge", brief: "Compare \x1b]0;t\x07the logs." } });
    await h.ready();
    await h.keys(ESC);
    for (const c of [withBrief, withDoc]) {
      h.app.screen.openCard(c.id);
      h.app.draw();
      expect(h.sink.lines.some(l => /offers? a new topic/i.test(l ?? ""))).toBe(true);
    }
    expect(lineWith(h, "gauge").some(l => l.includes("East") && l.includes("red"))).toBe(true);
    await h.keys(CTRL_T);
    expect(h.openId()).not.toBe(withDoc.id);
    for (const b of bad) expect([JSON.stringify(b), raw.join("").includes(b)]).toEqual([JSON.stringify(b), false]);
    const { launch } = await start(h);
    expect(launch.prompt).toContain("Read ");
    expect(launch.prompt).not.toMatch(CONTROL);
    for (const b of bad) expect([JSON.stringify(b), raw.join("").includes(b)]).toEqual([JSON.stringify(b), false]);
  });
});

describe("taking the offer", () => {
  test("Ctrl+T sends nothing, leaves the card's file byte for byte and opens one proposal of yours, starting nothing; Enter starts one thread in the source's place, titled by the offer, linked to the card, briefed with your words, then the offer, then the card", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const c = offering(h, 8);
    h.store.reply(c.id, { text: "One more note on the east gauge." }, h.asker(8), at(15));
    await openCard(h, c.id);
    const before = cardBytes(h, c.id);
    await h.keys("start with  the east one" + CTRL_J + paste("then\tthe rest  "));
    await h.keys(CTRL_T);

    const pid = h.openId();
    expect(pid).not.toBeNull();
    expect(pid).not.toBe(c.id);
    const proposal = h.store.find(pid!)!.card;
    expect(proposal.origin).toBe("owner");
    expect(proposalCount(proposal)).toBe(1);
    expect(ownerCards(h)).toHaveLength(1);
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(cardBytes(h, c.id).equals(before)).toBe(true);

    const { launch, args } = await start(h);
    expect(tabNews(h)).toHaveLength(1);
    expect(argAfter(args, "--workspace")).toBe("2");
    expect(argAfter(args, "--cwd")).toBe("/w/second");
    expect(launch.topic?.title).toBe(OFFER.title);
    expect(launch.topic?.from.card).toBe(c.id);
    expect(h.corgi.messages()).toEqual([]);

    const p = launch.prompt;
    const words = "start with  the east one\nthen\tthe rest  ";
    expect(p).toContain(words);
    expect(p).toContain(OFFER.title);
    expect(p).toContain(OFFER.doc);
    for (const line of OFFER.brief.split("\n").filter(l => l.trim())) expect([line, p.includes(line)]).toEqual([line, true]);
    const cardText = "The east gauge drifted in a way that is not mine to chase now.";
    expect(p).toContain(cardText);
    expect(p).toContain("One more note on the east gauge.");
    const wordsAt = p.indexOf(words), docAt = p.indexOf(OFFER.doc), briefAt = p.indexOf("Then compare the winter logs."), cardAt = p.indexOf(cardText);
    expect(wordsAt).toBeLessThan(docAt);
    expect(wordsAt).toBeLessThan(briefAt);
    expect(Math.max(docAt, briefAt)).toBeLessThan(cardAt);
    expect(p).not.toMatch(PERSON_WORDS);
  });

  test("/new and Enter in that card takes the offer as Ctrl+T does; /new PRESET WORDS takes it on that preset, with the offer's title", async () => {
    for (const [typed, model, words] of [["/new", "model-alpha", ""], ["/new Beta high look at the east gauge", "model-beta", "look at the east gauge"]] as const) {
      const h = harness({ now: () => T0, threads: THREADS });
      const c = offering(h, 8);
      await openCard(h, c.id);
      const before = cardBytes(h, c.id);
      await h.keys(typed + ENTER);
      expect([typed, h.openId() !== c.id, h.corgi.writes().length]).toEqual([typed, true, 0]);
      expect(cardBytes(h, c.id).equals(before)).toBe(true);
      const { launch } = await start(h);
      expect([typed, launch.topic?.title, launch.args.includes(model)]).toEqual([typed, OFFER.title, true]);
      expect(launch.topic?.from.card).toBe(c.id);
      expect(launch.prompt).toContain(OFFER.doc);
      if (words) expect(launch.prompt).toContain(words);
      expect(h.store.get(c.id)?.offer?.started?.title).toBe(OFFER.title);
      expect(h.corgi.messages()).toEqual([]);
      cleanAll();
    }
  });

  test("after the start, the card's file differs only by offer.started; it says it was started, the hint and the mark are gone, Ctrl+T starts nothing, and /new is a plain new topic from the card", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const c = offering(h, 8);
    await openCard(h, c.id);
    const before = JSON.parse(cardBytes(h, c.id).toString());
    await h.keys(CTRL_T);
    await start(h);

    expect(h.where(c.id)).toBe("open");
    expect(h.openId()).toBe(c.id);
    expect(h.corgi.messages()).toEqual([]);
    const after = JSON.parse(cardBytes(h, c.id).toString());
    const started = after.offer?.started;
    expect(started?.title).toBe(OFFER.title);
    expect(Number.isFinite(Date.parse(started?.at))).toBe(true);
    delete after.offer.started;
    expect(after).toEqual(before);

    h.app.draw();
    expect(h.sink.lines.filter(l => /offers? a new topic/i.test(l ?? ""))).toEqual([]);
    expect(lineWith(h, OFFER.title).some(l => /started/i.test(l))).toBe(true);
    expect(h.sink.text()).not.toContain("Ctrl+T");

    const bytes = cardBytes(h, c.id);
    await h.keys(CTRL_T);
    expect(h.openId()).toBe(c.id);
    expect(ownerCards(h)).toHaveLength(1);
    expect(tabNews(h)).toHaveLength(1);
    expect(h.sink.text()).toMatch(/already/i);
    expect(cardBytes(h, c.id).equals(bytes)).toBe(true);

    await h.keys(ESC);
    expect(h.app.view().open).toBeNull();
    const row = lineWith(h, "The gauge survey is done.");
    expect(row).toHaveLength(1);
    expect(row[0]).not.toContain("+topic");

    h.app.screen.openCard(c.id);
    h.app.draw();
    await h.keys("/new chart the drift" + ENTER);
    expect(h.openId()).not.toBe(c.id);
    const { launch } = await start(h, 2);
    expect(launch.topic?.title).toBe("chart the drift");
    expect(launch.prompt).toContain("chart the drift");
    expect(launch.prompt).not.toContain(OFFER.doc);
    expect(launch.prompt).not.toContain("Then compare the winter logs.");
    expect(cardBytes(h, c.id).equals(bytes)).toBe(true);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("/new with no words on a card whose offer was started is titled by the card's first line", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const c = offering(h, 8, { offer: { ...OFFER, started: { at: iso(10), title: OFFER.title } } });
    await openCard(h, c.id);
    await h.keys("/new" + ENTER);
    const { launch } = await start(h);
    expect(launch.topic?.title).toBe("The gauge survey is done.");
    expect(launch.prompt).not.toContain(OFFER.doc);
  });
});

describe("one offer, one topic", () => {
  test("two proposals made for the offer before any start: Enter on one starts it, Enter on the other starts nothing and says why", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const c = offering(h, 8);
    await openCard(h, c.id);
    await h.keys(CTRL_T);
    const first = h.openId()!;
    await h.keys(ESC);
    expect(h.openId()).toBe(c.id);
    await h.keys(CTRL_T);
    const second = h.openId()!;
    expect(second).not.toBe(first);
    expect(second).not.toBe(c.id);
    expect(h.corgi.writes()).toEqual([]);

    await start(h);
    h.app.screen.openCard(first);
    h.app.draw();
    expect(h.openId()).toBe(first);
    await h.keys(ENTER);
    await settle(8);
    expect(tabNews(h)).toHaveLength(1);
    expect(h.outboxFiles()).toHaveLength(1);
    expect(h.sink.text()).toMatch(/already/i);
    expect(h.store.get(c.id)?.offer?.started?.title).toBe(OFFER.title);
    expect(h.corgi.messages()).toEqual([]);
  });

  test("Esc on a proposal, or closing it, leaves the offer untaken and the card's file as it was; Ctrl+T then works again", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    const c = offering(h, 8);
    await openCard(h, c.id);
    const before = cardBytes(h, c.id);
    await h.keys(CTRL_T);
    const first = h.openId()!;
    await h.keys(ESC);
    expect(h.openId()).toBe(c.id);
    expect(cardBytes(h, c.id).equals(before)).toBe(true);

    h.app.screen.openCard(first);
    h.app.draw();
    await h.keys(CTRL_D);
    await settle();
    expect(h.where(first)).not.toBe("open");
    expect(cardBytes(h, c.id).equals(before)).toBe(true);
    expect(h.corgi.writes()).toEqual([]);

    h.app.screen.openCard(c.id);
    h.app.draw();
    await h.keys(CTRL_T);
    const again = h.openId()!;
    expect(again).not.toBe(c.id);
    expect(again).not.toBe(first);
    const { launch } = await start(h);
    expect(launch.topic?.title).toBe(OFFER.title);
  });

  test("a card answered and resolved between the proposal and the start: Enter still starts it, and the offer is marked started on the card where it now lies", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const c = offering(h, 8, { kind: "direction", question: "Which gauge next?", options: [{ label: "A", line: "the east" }, { label: "B", line: "the west" }], pick: { label: "A", why: "it drifts" } });
    await openCard(h, c.id);
    await h.keys(CTRL_T);
    const pid = h.openId()!;
    await h.keys(ESC);
    expect(h.openId()).toBe(c.id);
    await h.keys("1" + ENTER);
    await until("the answer", () => h.where(c.id) === "resolved");
    expect(h.corgi.messages()).toHaveLength(1);

    h.app.screen.openCard(pid);
    h.app.draw();
    const { launch } = await start(h);
    expect(launch.topic?.title).toBe(OFFER.title);
    expect(h.where(c.id)).toBe("resolved");
    const archived = h.store.archived().find(x => x.id === c.id);
    expect(archived?.offer?.started?.title).toBe(OFFER.title);
    expect(h.store.open().some(x => x.id === c.id)).toBe(false);
    expect(h.corgi.messages()).toHaveLength(1);
  });
});

describe("nothing to take", () => {
  test("Ctrl+T on an agent's card with no offer, and on a card of yours, sends, files and starts nothing, and says there is no offer", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const agents = h.file(7, { created: iso(20), question: "Which gauge?" });
    const yours = h.file(7, { created: iso(19), origin: "owner", party: "dispatcher", from: null, kind: null, question: "a note of mine", options: [], pick: null, turn: "dispatcher" } as any);
    await h.ready();
    for (const c of [agents, yours]) {
      h.app.screen.openCard(c.id);
      h.app.draw();
      const before = cardBytes(h, c.id);
      const openBefore = h.store.open().map(x => x.id).sort();
      await h.keys(CTRL_T);
      await settle();
      expect([c.question, h.openId()]).toEqual([c.question, c.id]);
      expect(h.sink.text()).toMatch(/no offer|offers no|no new topic/i);
      expect(cardBytes(h, c.id).equals(before)).toBe(true);
      expect(h.store.open().map(x => x.id).sort()).toEqual(openBefore);
    }
    expect(h.corgi.writes()).toEqual([]);
    expect(h.outboxFiles()).toEqual([]);
    expect(h.modelCalls).toEqual([]);
  });
});

describe("/seen and what did not change", () => {
  test("/seen closes the reports in view but one whose offer is not taken, says one was left, and closes a started one; Enter on the one left still closes it as seen", async () => {
    const h = harness({ now: () => T0, threads: THREADS, columns: 120 });
    const plain = h.file(7, { created: iso(30), kind: "report", question: "A plain report.", options: [], pick: null });
    const untaken = offering(h, 8);
    const taken = offering(h, 8, { question: "A taken report.", offer: { ...OFFER, started: { at: iso(10), title: OFFER.title } } });
    await h.ready();
    await h.keys(ESC);
    await h.keys("/seen" + ENTER);
    await settle();
    expect(h.where(plain.id)).toBe("resolved");
    expect(h.where(taken.id)).toBe("resolved");
    expect(h.where(untaken.id)).toBe("open");
    expect(h.sink.lines.some(l => /\bleft\b/i.test(l ?? "") && /\b1\b|\bone\b/i.test(l ?? ""))).toBe(true);
    expect(h.corgi.messages()).toEqual([]);

    h.app.screen.openCard(untaken.id);
    h.app.draw();
    await h.keys(ENTER);
    await settle();
    expect(h.where(untaken.id)).toBe("resolved");
    expect(h.corgi.messages()).toEqual([]);
    expect(tabNews(h)).toEqual([]);
  });

  test("a digit and Enter on a question that carries an offer sends the answer once and resolves it, the offer untouched", async () => {
    const h = harness({ now: () => T0, threads: THREADS });
    h.corgi.hold = false;
    const c = offering(h, 7, { kind: "direction", question: "Which gauge next?", options: [{ label: "A", line: "the east" }, { label: "B", line: "the west" }], pick: { label: "A", why: "it drifts" } });
    await openCard(h, c.id);
    await h.keys("1" + ENTER);
    await until("the answer", () => h.where(c.id) === "resolved");
    await settle();
    expect(h.corgi.messages()).toHaveLength(1);
    expect(h.corgi.messages()[0].stdin).toContain("the east");
    expect(h.store.archived().find(x => x.id === c.id)?.offer).toEqual(OFFER);
    expect(tabNews(h)).toEqual([]);
  });
});
