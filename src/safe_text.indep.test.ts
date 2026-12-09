// Independent tests of SAFE (E1 to E6): text from agents and models never acts
// on the terminal. Expectations come from the requirements, not the code:
// - of everything the tab writes, an injected sequence never appears (OSC 52,
//   a clear, blink, a window title, a C1 CSI, a reset, mouse mode off), and no
//   BEL and no C1 character appears at all; this for every source the tab
//   draws from agents and models that the harness reaches: a card's question,
//   its options and pick, an agent's reply, a report, a thread's title, a
//   thread's summary, the dispatcher's answer, a proposal's text and reason,
//   the activity's `what`, and the dispatcher's failure;
// - the words around a removed sequence are still shown (`a<ESC>[2J b` reads
//   `a b`); a line break or a tab in one drawn run shows as a space;
// - words you type or paste go to a thread byte for byte; a proposal in the
//   dispatcher's own words carries no control character but line breaks and
//   tabs, stored and sent; one that repeats your words sends your exact words;
// - a copied selection holds the visible words only.
// Driven through `App` with raw bytes (test/indep_harness.ts); the raw output
// is read by wrapping the output's `write`.
import { afterEach, describe, expect, test } from "bun:test";
import { ENTER, ESC, cleanAll, harness, idFor, paste, proposal, settle, until, type Harness, type LiveThread } from "../test/indep_harness";

afterEach(cleanAll);

const OSC52 = "\x1b]52;c;SU5KRUNU\x07";
const CLEAR = "\x1b[2J";
const BLINK = "\x1b[5m";
const TITLE = "\x1b]0;pwned\x1b\\";
const C1CSI = "\x9b31m";
const RESET = "\x1bc";
const MOUSE_OFF = "\x1b[?1000l";
const BEL = "\x07";
const INJECTED = [OSC52, CLEAR, BLINK, TITLE, C1CSI, RESET, MOUSE_OFF];

/** Text with a sequence after each word: `tg1<OSC52> tg2<CLEAR> … tg8`. */
const dirty = (tag: string) => [OSC52, CLEAR, BLINK, TITLE, C1CSI, RESET, BEL].map((s, i) => `${tag}${i + 1}${s}`).join(" ") + ` ${tag}8`;
/** What `dirty(tag)` reads on screen: the words, as they were spaced. */
const clean = (tag: string) => Array.from({ length: 8 }, (_, i) => `${tag}${i + 1}`).join(" ");
/** A control character other than a line break or a tab. */
const CONTROL_BUT_BREAKS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

/** Records every string the tab writes. Install before `ready()`. */
function rawOut(h: Harness): () => string {
  const raw: string[] = [];
  const out = h.app.d.stdout as unknown as { write: (s: string) => boolean };
  const inner = out.write;
  out.write = (s: string) => (raw.push(s), inner(s));
  return () => raw.join("");
}

function expectNothingInjected(all: string) {
  expect(all.length).toBeGreaterThan(0);
  for (const s of INJECTED) expect(all.includes(s)).toBe(false);
  expect(all.includes(BEL)).toBe(false);
  expect(/[\x80-\x9f]/.test(all)).toBe(false);
}

const press = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const move = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const release = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;
const clickRow = (h: Harness, needle: string) => h.keys(press(10, h.sink.row(needle)) + release(10, h.sink.row(needle)));

describe("text from agents (E1, E2)", () => {
  test("a card's question, options and pick, a reply, a report, a thread's title and a summary: no sequence reaches the terminal, the words stay", async () => {
    const threads: LiveThread[] = [
      { pane: 7, title: dirty("ti") },
      { pane: 8, title: "Weekly check-in" },
      { pane: 9, title: "Survey worker", section: "needs_input", needs_input: true },
    ];
    const h = harness({ columns: 300, threads });
    h.corgi.hold = false;
    const all = rawOut(h);
    h.app.d.summaries.get = (() => ({ about: dirty("ab"), inflight: "", needs: { kind: "question", line: dirty("su") } })) as any;
    const c = h.file(7, {
      question: dirty("qu"),
      options: [
        { label: "A", line: dirty("oa") },
        { label: "B", line: dirty("ob") },
      ],
      pick: { label: "B", why: dirty("wy") },
    });
    h.file(8, { kind: "report", question: dirty("rp"), options: [], pick: null } as any);
    expect(h.store.reply(c.id, { text: dirty("re") }, h.asker(7)).ok).toBe(true);
    await h.ready();
    if (h.openId()) await h.keys(ESC);
    expect(h.openId()).toBeNull();
    // The list: the title, the report, the summary, the question's headline.
    for (const tag of ["ti", "rp", "su"]) expect(h.sink.text()).toContain(clean(tag));
    // The card open: its question, its options and the reply.
    await clickRow(h, clean("qu").slice(0, 7));
    expect(h.openId()).toBe(c.id);
    for (const tag of ["qu", "oa", "ob", "re"]) expect(h.sink.text()).toContain(clean(tag));
    expectNothingInjected(all());
  });

  test("a line break or a tab inside a title shows as a space; a sequence between two words leaves them as they were spaced", async () => {
    const h = harness({ columns: 200, threads: [{ pane: 7, title: "Lake\tdraw\ndown" }] });
    const all = rawOut(h);
    h.file(7, { question: `Shoreline${CLEAR} or inlet?` });
    await h.ready();
    expect(h.sink.text()).toContain("Lake draw down");
    expect(h.sink.text()).toContain("Shoreline or inlet?");
    expectNothingInjected(all());
  });
});

describe("text from the dispatcher (E1, E2, E5)", () => {
  test("its activity, answer and proposal never put a sequence on the terminal; its own words are stored and sent with line breaks and tabs only", async () => {
    const h = harness({ columns: 300 });
    h.corgi.hold = false;
    const all = rawOut(h);
    await h.ready();
    await h.keys("where is the north gauge log");
    await h.keys(ENTER);
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    const { req, resolve } = h.modelCalls[0];
    req.onActivity!({ kind: "reading", what: dirty("ac") });
    await settle();
    h.app.draw();
    expect(h.sink.text()).toContain(`reading ${clean("ac")}…`);

    const own = `${dirty("pt")}\nsecond line\tafter a tab`;
    resolve({ say: dirty("sa"), proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: own, reason: dirty("pr") })] });
    await until("the answer", () => h.store.open().some(c => c.messages.some(m => m.from === "dispatcher")));
    h.app.draw();
    for (const tag of ["sa", "pr", "pt"]) expect(h.sink.text()).toContain(clean(tag));
    expectNothingInjected(all());

    // Stored on the card: the dispatcher's own words, cleaned, breaks and tabs kept.
    const card = h.store.open().find(c => c.origin === "owner")!;
    const said = card.messages.find(m => m.from === "dispatcher") as any;
    const stored: string = said.proposals[0].text;
    expect(CONTROL_BUT_BREAKS.test(stored)).toBe(false);
    expect(stored).toBe(`${clean("pt")}\nsecond line\tafter a tab`);

    // Taken: what goes to the thread is the same.
    for (let i = 0; i < 3 && h.corgi.messages().length === 0; i++) await h.keys(ENTER);
    await until("the forward", () => h.corgi.messages().length === 1);
    const sent = h.corgi.messages()[0].stdin ?? "";
    expect(h.corgi.messages()[0].args).toEqual(["message", "7", "--stdin"]);
    expect(sent).toContain(`${clean("pt")}\nsecond line\tafter a tab`);
    expect(CONTROL_BUT_BREAKS.test(sent)).toBe(false);
    expectNothingInjected(all());
  });

  test("a failure's text from the model call is drawn without its sequences", async () => {
    const h = harness({ columns: 300 });
    h.corgi.hold = false;
    const all = rawOut(h);
    await h.ready();
    await h.keys("where is the north gauge log");
    await h.keys(ENTER);
    await until("the dispatcher call", () => h.modelCalls.length === 1);
    h.modelCalls[0].reject(Error(`ModelFailed: exit 1: ${dirty("fa")}`));
    await until("the failure note", () => h.store.open().some(c => c.messages.some(m => m.from === "note")));
    h.app.draw();
    expect(h.sink.text()).toContain(clean("fa"));
    expectNothingInjected(all());
  });
});

describe("your words go as typed (E4, E5)", () => {
  const WORDS = "north\tgauge\x1b[1m log\x03 now\x07";

  test("pasted words with a tab, an escape and control characters reach the thread byte for byte", async () => {
    const h = harness({ columns: 200 });
    h.corgi.hold = false;
    const all = rawOut(h);
    const c = h.file(7, { question: "Which gauge for the drawdown?" });
    await h.ready();
    expect(h.openId()).toBe(c.id);
    await h.keys(paste(WORDS));
    await h.keys(ENTER);
    await until("the answer sent", () => h.corgi.messages().length === 1);
    expect(h.corgi.messages()[0].stdin).toContain(`: ${WORDS}\n`);
    // Drawn in the input, they never acted on the terminal.
    expectNothingInjected(all());
  });

  // "Repeats" as the dispatcher defines it: the same apart from spacing (here the tab is a space).
  test("a proposal that repeats your words (or leaves them empty) sends your exact words", async () => {
    for (const repeat of [WORDS.replace("\t", " "), ""]) {
      const h = harness({ columns: 200 });
      h.corgi.hold = false;
      await h.ready();
      await h.keys(paste(WORDS));
      await h.keys(ENTER);
      await until("the dispatcher call", () => h.modelCalls.length === 1);
      const { req, resolve } = h.modelCalls[0];
      resolve({ say: "", proposals: [proposal({ target: idFor(req.prompt, "T", "Lake drawdown"), text: repeat })] });
      await until("the answer", () => h.store.open().some(c => c.messages.some(m => m.from === "dispatcher")));
      for (let i = 0; i < 3 && h.corgi.messages().length === 0; i++) await h.keys(ENTER);
      await until("the forward", () => h.corgi.messages().length === 1);
      expect({ repeat, sent: h.corgi.messages()[0].stdin?.includes(WORDS) }).toEqual({ repeat, sent: true });
    }
  });
});

describe("a copied selection (E6)", () => {
  test("holds the visible words only", async () => {
    const copied: string[] = [];
    const h = harness({ columns: 100, copy: t => copied.push(t) });
    h.file(7, { question: `Shore${BLINK}line or${OSC52} inlet${TITLE}?` });
    await h.ready();
    if (h.openId()) await h.keys(ESC);
    const y = h.sink.row("Shoreline or inlet?");
    expect(y).toBeGreaterThanOrEqual(0);
    await h.keys(press(0, y));
    await h.keys(move(99, y));
    await h.keys(release(99, y));
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("Shoreline or inlet?");
    expect(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(copied[0])).toBe(false);
  });
});
