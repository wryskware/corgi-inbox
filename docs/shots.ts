#!/usr/bin/env bun
// Draws the README's pictures: the real tab on a made-up project, with a fake
// Corgi and no model, drawn to SVG and (with rsvg-convert) to PNG.
//   usage: bun docs/shots.ts [OUTDIR]        default: docs/img; SHOTS_TEXT=1 also writes each screen as text
// Nothing here reads or writes a real state folder: the cards live in a
// temporary folder that is removed at the end.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { App } from "../src/app";
import { CardStore, type Asker, type NewCard } from "../src/cards";
import type { CorgiRunner, RunResult, WatchSummary } from "../src/corgi";
import { writePins } from "../src/pins";
import { BUILTIN } from "../src/presets";
import { cardBrief } from "../src/spawn";
import { TopicStore } from "../src/topics";
import type { Summary } from "../src/summaries";
import { palette, render, width, type Frame } from "../src/tui/render";

type Rgb = readonly [number, number, number];
const out = resolve(process.argv[2] ?? join(import.meta.dir, "img"));
mkdirSync(out, { recursive: true });

// ---- the made-up project ----

const WORKSPACES = [
  { id: 1, name: "storefront", cwd: "/work/storefront" },
  { id: 2, name: "mobile", cwd: "/work/mobile" },
];
interface Demo {
  pane: number;
  ws: number;
  title: string;
  status: string;
  section: string;
  needs?: boolean;
  dormant?: boolean;
  /** [model, effort] the thread was started on. */
  on: [string, string];
  summary: Summary;
}
const sum = (about: string, inflight: string, kind: Summary["needs"]["kind"] = "none", line = ""): Summary => ({ about, inflight, needs: { kind, line } });
const THREADS: Demo[] = [
  { pane: 11, ws: 1, title: "Checkout redesign", status: "working", section: "working", on: ["claude-opus-5-5", "high"], summary: sum("The new checkout", "Address form and order review are done; payment is next.") },
  { pane: 12, ws: 1, title: "Search relevance", status: "idle", section: "ready", needs: true, on: ["claude-fable-5-2", "high"], summary: sum("Ranking for the shop's search", "Synonyms list written.", "question", "Want me to rerun the ranking test with the new synonyms list?") },
  { pane: 13, ws: 1, title: "Nightly test flakes", status: "idle", section: "ready", on: ["claude-opus-5-5", "high"], summary: sum("Flaky tests", "Two of three fixed.", "question", "The third flake is a real race in the stock counter. Fix it here or hand it to Checkout?") },
  { pane: 14, ws: 1, title: "Image pipeline", status: "working", section: "working", on: ["claude-opus-5-5", "xhigh"], summary: sum("Product photo resizing", "Converting the catalogue to AVIF.") },
  { pane: 21, ws: 2, title: "Offline cart sync", status: "idle", section: "idle", on: ["claude-opus-5-5", "xhigh"], summary: sum("Carts edited without a connection", "Merge rules drafted.") },
  { pane: 22, ws: 2, title: "Push notification copy", status: "idle", section: "idle", on: ["claude-opus-5-5", "high"], summary: sum("Wording of the app's notifications", "Three drafts ready.") },
  { pane: 23, ws: 2, title: "Tablet layout", status: "idle", section: "idle", dormant: true, on: ["claude-opus-5-5", "high"], summary: sum("The app on tablets", "Paused.") },
];

const NOW = Date.parse("2026-12-09T10:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const wsOf = (t: Demo) => WORKSPACES.find(w => w.id === t.ws)!;
const asker = (pane: number): Asker => {
  const t = THREADS.find(x => x.pane === pane)!;
  return { pane, headless: null, provider: "claude", session: `s-${pane}`, workspace: { id: t.ws, name: wsOf(t).name }, cwd: wsOf(t).cwd, title: t.title };
};
const base = (over: Partial<NewCard>): NewCard => ({ created: ago(10), from: null, kind: null, question: "", options: [], pick: null, blocks: "", pictures: [], ships_unless: false, ...over });

function seed(store: CardStore) {
  const id: Record<string, string> = {};
  id.look = store.file(
    base({
      created: ago(12),
      from: asker(11),
      kind: "look",
      blocks: "the empty-cart page",
      question: "Which illustration should the empty cart show? Both are drawn and sit behind a switch.",
      options: [
        { label: "A", line: "a line drawing of an empty basket" },
        { label: "B", line: "the shop's corgi asleep in a shipping box" },
      ],
      pick: { label: "B", why: "it matches the mascot on the home page, and all five testers smiled at it" },
      pictures: ["/work/storefront/mockups/empty-cart-basket.png", "/work/storefront/mockups/empty-cart-corgi.png"],
    }),
  ).id;
  id.approval = store.file(
    base({
      created: ago(48),
      from: asker(11),
      kind: "approval",
      priority: "high",
      blocks: "the coupon migration",
      question: "Drop the legacy coupons table on staging? The new table has every row, checked by count and by checksum.",
      options: [
        { label: "go", line: "drop it now" },
        { label: "wait", line: "keep both for another week" },
      ],
      pick: { label: "go", why: "nothing has read the old table since Tuesday" },
    }),
  ).id;
  id.talk = store.file(
    base({
      created: ago(95),
      from: asker(21),
      kind: "direction",
      priority: "high",
      blocks: "the sync rules",
      question: "When a cart was edited offline, should the phone's copy win over the server's, or should the two be merged line by line?",
      options: [
        { label: "Phone", line: "the phone's copy wins: simple, but loses edits made on the web" },
        { label: "Merge", line: "merge line by line: keeps both, needs a rule for conflicts" },
      ],
      pick: { label: "Merge", why: "people do start a cart on the web and finish it on the phone" },
      messages: [
        { at: ago(80), from: "owner", text: "Merge. What happens when an item was removed on one side and its quantity changed on the other?", wants_reply: true, reached: true, sent_to: "mobile · Offline cart sync (pane:21)" },
        {
          at: ago(71),
          from: "agent",
          text: "Then the removal wins, and the cart shows one line: \"Removed on your other device\". Should that line offer an undo?",
          options: [
            { label: "Undo", line: "an undo link, kept until the next screen" },
            { label: "Note", line: "the note alone" },
          ],
          pick: { label: "Undo", why: "a removal the person did not just make will feel like a bug without it" },
        },
      ],
    }),
  ).id;
  id.chore = store.file(base({ created: ago(150), from: asker(14), kind: "chore", question: "Sign in to the image host's dashboard and raise the upload limit to 50 MB (it needs your login)" })).id;
  id.report = store.file(
    base({
      created: ago(31),
      from: asker(14),
      kind: "report",
      question: "The catalogue is converted: 4,812 photos, and product pages load 38% lighter.\nThree photos failed to convert; they are listed in convert-failures.txt.",
      pictures: ["/work/storefront/reports/page-weight.png"],
      offer: { title: "Three photos that will not convert", doc: "/work/storefront/docs/convert-failures.md", brief: "All three are CMYK scans from 2019. Start with the colour profile." },
    }),
  ).id;
  id.low = store.file(base({ created: ago(200), from: asker(22), kind: "look", priority: "low", question: "Should the order-shipped notification say \"On its way!\" or \"Your order has shipped\"?", options: [{ label: "A", line: "On its way!" }, { label: "B", line: "Your order has shipped" }], pick: { label: "A", why: "it fits on one line of a lock screen" } })).id;
  store.file(base({ created: ago(260), from: asker(14), kind: "look", question: "Product thumbnails now have 8 px corners, to match the cards", options: [{ label: "8", line: "8 px corners" }, { label: "4", line: "the old 4 px" }], pick: { label: "8", why: "matches the cards" }, ships_unless: true }));
  store.file(base({ created: ago(320), from: asker(11), kind: "look", question: "The pay button reads \"Pay now\" and not \"Complete purchase\"", options: [{ label: "Pay now", line: "" }, { label: "Complete purchase", line: "" }], pick: { label: "Pay now", why: "shorter, and it tested the same" }, ships_unless: true }));
  const say = "ok. apple pay should be part of the payment step. start that";
  id.asked = store.file(
    base({
      created: ago(4),
      origin: "owner",
      party: "dispatcher",
      turn: "owner",
      question: "is anything in checkout waiting on me, and how far along is it?",
      messages: [
        { at: ago(4), from: "dispatcher", model: "claude-sonnet-5-5", effort: "medium", text: "Two cards from Checkout redesign wait on you: the empty-cart illustration, and an approval to drop the legacy coupons table on staging. Its summary says the address form and the order review are done, and payment is next. Nothing else there is blocked." },
        { at: ago(2), from: "owner", text: say },
        {
          at: ago(2),
          from: "dispatcher",
          model: "claude-sonnet-5-5",
          effort: "medium",
          text: "No live thread owns Apple Pay. Checkout redesign is about to start on payment, so I would start a separate thread in storefront and have it fit into that work. Sending it to Checkout redesign is the other choice, if you want one thread to hold all of payment.",
          proposals: [
            {
              kind: "new_thread",
              workspace: 1,
              workspace_name: "storefront",
              cwd: "/work/storefront",
              preset: BUILTIN.presets[0],
              text: "Add Apple Pay to the checkout's payment step. The Checkout redesign thread is building that step now (address form and order review are done): read its work first and fit into it, with the button above the card form. Use the sandbox merchant id. Ask only real questions.",
              verbatim: false,
              reason: "new payment method, no live thread owns it",
            },
            { kind: "forward", thread: "pane:11", title: "Checkout redesign", text: say, verbatim: true, reason: "it owns the payment step" },
          ],
        },
      ],
    }),
  ).id;
  // What the Checkout redesign topic has behind it: closed cards, oldest first.
  const at = (minutes: number) => new Date(NOW - minutes * 60_000);
  const past = (minutes: number, over: Partial<NewCard>) => store.file(base({ created: ago(minutes), from: asker(11), ...over })).id;
  const answered = (minutes: number, over: Partial<NewCard>, answer: string) => {
    const c = past(minutes, over);
    store.say(c, answer, { reached: true, resolve: true }, at(minutes - 6));
  };
  answered(2900, { kind: "direction", question: "Should the checkout be one page, or three steps with a progress bar?" }, "three steps");
  store.resolve(past(2600, { kind: "report", question: "The address form is done.\nIt validates as you type, and postcode lookups are cached for the session." }), at(2590));
  answered(1500, { kind: "look", question: "Should the order summary sit to the right of the form or below it?" }, "to the right; below it on phones");
  answered(1300, { kind: "direction", question: "Should guests be able to check out without an account?" }, "yes, and offer the account after the order");
  store.resolve(past(420, { kind: "report", question: "The order review step is done and its tests pass.\nPayment is next." }), at(410));
  const sent = past(190, { origin: "owner", party: "thread", question: "keep the old order summary behind the switch until the new one is reviewed" });
  store.say(sent, "keep the old order summary behind the switch until the new one is reviewed", { reached: true, wantsReply: true }, at(190));
  store.reply(sent, { text: "Done: the old summary stays behind `checkout.summary_v1`." }, asker(11), at(184));
  store.resolve(sent, at(184));
  return id;
}

/** The last thing the Checkout redesign thread said, as its transcript holds it. */
const LAST_MESSAGE = [
  "The address form and the order review are done, and their tests pass.",
  "",
  "Payment is next. Two things wait on you before I can finish it:",
  "",
  "- the **empty-cart illustration**: both versions sit behind `cart.empty_art`",
  "- dropping the **legacy coupons table** on staging",
].join("\n");

// ---- the tab, with a fake Corgi ----

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
/** A topic whose one session is gone: its file, one open question and one answered card. Only the pictures that
 * are about it seed it, so the others stay as they were. */
function seedGone(state: string, store: CardStore): string {
  const gone: Asker = { pane: 31, headless: null, provider: "claude", session: "s-31", workspace: { id: 1, name: "storefront" }, cwd: "/work/storefront", title: "Returns label printing" };
  const topics = new TopicStore(state);
  const topic = topics.join(topics.ensureFor(gone, "Returns label printing", new Date(NOW - 26 * 3_600_000)).id, gone, BUILTIN.presets.find(p => p.name === "Opus high"), new Date(NOW - 26 * 3_600_000));
  const done = store.file(base({ created: ago(25 * 60), from: gone, topic: topic.id, kind: "direction", question: "Print the returns label at checkout, or send it by email when a return is asked for?",
    options: [{ label: "A", line: "at checkout, in the parcel" }, { label: "B", line: "by email, on request" }], pick: { label: "B", why: "most parcels are never returned" } }));
  store.answer(done.id, { answer: "B, by email. Keep a printable page for the shops.", reached: true, sent_to: "Returns label printing" }, new Date(NOW - 24 * 3_600_000));
  store.file(base({ created: ago(22 * 60), from: gone, topic: topic.id, kind: "report",
    question: "The email with the label is built; the carrier's test account refuses our sender address.\nSomeone with the carrier account has to add it to their allow list, then the sandbox run can go on." }));
  return topic.id;
}

/** Your words about the report that offers a topic (Ctrl+O in it), and the dispatcher's answer: a new topic from
 * that card, with the brief Whistle writes. Only its own picture seeds it. */
function seedAbout(_state: string, store: CardStore, ids: Record<string, string>): string {
  const report = store.get(ids.report)!;
  const words = "start that as a new topic, and keep the originals untouched";
  const brief = cardBrief(report, { topic: { title: "Image pipeline" }, session: asker(14), words }, report.offer);
  return store.file(
    base({
      created: ago(1),
      origin: "owner",
      party: "dispatcher",
      question: words,
      about: report.id,
      messages: [
        {
          at: ago(1),
          from: "dispatcher",
          model: "claude-sonnet-5-5",
          effort: "medium",
          text: "The three failed photos are their own piece of work, and the report already offers it. I would start it as a topic of its own from this report.",
          proposals: [
            { kind: "new_thread", workspace: 1, workspace_name: "storefront", cwd: "/work/storefront", preset: BUILTIN.presets[0], text: brief, verbatim: true, reason: "the report offers it",
              topic: { title: "Three photos that will not convert", from: { card: report.id }, offer: true } },
            { kind: "forward", thread: "pane:14", title: "Image pipeline", text: words, verbatim: true, reason: "its own thread could take it" },
          ],
        },
      ],
    } as Partial<NewCard>),
  ).id;
}

function tab(columns: number, rows: number, seedMore?: (state: string, store: CardStore, ids: Record<string, string>) => string) {
  const state = mkdtempSync(join(tmpdir(), "whistle-shots-"));
  const store = new CardStore(state);
  const ids = seed(store);
  const extra = seedMore ? seedMore(state, store, ids) : "";
  mkdirSync(join(state, "launched"), { recursive: true });
  for (const t of THREADS) writeFileSync(join(state, "launched", `pane-${t.pane}.json`), JSON.stringify({ pane: t.pane, agent: "claude", model: t.on[0], effort: t.on[1], at: ago(600) }));
  // One pinned thread: asleep, with no card, and still one key away.
  const pinned = THREADS.find(t => t.title === "Tablet layout")!;
  writePins(state, [{ session: `claude:s-${pinned.pane}`, key: `pane:${pinned.pane}`, title: pinned.title, seen: NOW }]);
  const transcript = join(state, "checkout.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: LAST_MESSAGE }] } }) + "\n");
  const list = JSON.stringify({
    ok: true,
    result: {
      panes: THREADS.map(t => ({ id: t.pane, tab: t.pane, workspace: t.ws, cwd: wsOf(t).cwd, dormant: t.dormant ?? false, agent: { provider: "claude", session: `s-${t.pane}`, name: t.title, state: t.status, ...(t.pane === 11 ? { transcript } : {}) } })),
      workspaces: WORKSPACES,
      headless_sessions: [],
    },
    viewers: [{ id: 42, workspace: 1, pane: 1, active: 5 }],
  });
  const corgi: CorgiRunner = { run: async args => (args[0] === "list" ? ok(list) : ok("ok\n")) };
  const watch: WatchSummary = {
    running: true,
    workspaces: WORKSPACES.map(w => ({
      id: w.id,
      name: w.name,
      agents: THREADS.filter(t => t.ws === w.id).map(t => ({ pane: t.pane, headless: null, title: t.title, provider: "claude", section: t.section, needs_input: t.needs ?? false, unread: false, status: t.status, detail: "" })),
    })),
  };
  // The threads are first seen a while before the picture, so their waits read as minutes. (Set before the tab
  // is built: it reads the clock as it starts.)
  let clock = NOW - 23 * 60_000;
  const app = new App({
    corgi,
    corgiBin: "/nonexistent/corgi",
    model: () => new Promise(() => {}),
    summaries: { get: (k: string) => THREADS.find(t => `claude:s-${t.pane}` === k)?.summary ?? null, busy: 0, refresh: async () => {} } as any,
    ownPane: 1,
    exe: "/opt/whistle",
    outbox: join(state, "outbox"),
    stdin: {} as any,
    stdout: { columns, rows, write: () => true, on: () => {} } as any,
    cards: store,
    presets: BUILTIN,
    state,
    now: () => clock,
    // A picture is of what its script opened: no card opens by itself under it.
    popIdleMs: null,
  });
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise<void>(r => setImmediate(r));
  };
  const ready = async () => {
    app.loadCards();
    app.onWatch(watch);
    await (app as any).refreshList();
    await settle();
    clock = NOW;
    app.onWatch(watch);
    await settle();
  };
  const keys = async (...ks: string[]) => {
    for (const k of ks) {
      app.onInput(k);
      await settle();
    }
  };
  /** Moves the list's selection down until `pred` holds for the view (bounded). */
  const until = async (pred: () => boolean, key = DOWN) => {
    for (let i = 0; i < 60 && !pred(); i++) await keys(key);
    if (!pred()) throw Error("the wanted row was not reached");
  };
  const frame = (): Frame => render(app.view(), columns, rows);
  const done = () => rmSync(state, { recursive: true, force: true });
  return { app, ids, ready, keys, until, frame, done, store, extra };
}

const CTRL_T = "\x14";
const ENTER = "\r",
  ESC = "\x1b",
  UP = "\x1b[A",
  DOWN = "\x1b[B",
  CTRL_R = "\x12",
  CTRL_V = "\x16";

// ---- a frame as SVG ----

interface Cell {
  ch: string;
  fg: Rgb;
  bg: Rgb;
  bold: boolean;
}
function cells(line: string): Cell[] {
  let fg: Rgb = palette.fg,
    bg: Rgb = palette.bg,
    bold = false;
  const row: Cell[] = [];
  const re = /\x1b\[([0-9;]*)m|([^\x1b])/gu;
  for (let m; (m = re.exec(line)); ) {
    if (m[2] !== undefined) {
      row.push({ ch: m[2], fg, bg, bold });
      if (width(m[2]) === 2) row.push({ ch: "", fg, bg, bold });
      continue;
    }
    const p = m[1].split(";").map(Number);
    if (p[0] === 38) fg = [p[2], p[3], p[4]];
    else if (p[0] === 48) bg = [p[2], p[3], p[4]];
    else if (p[0] === 1) bold = true;
    else if (p[0] === 22) bold = false;
    else if (p[0] === 0 || m[1] === "") (fg = palette.fg), (bg = palette.bg), (bold = false);
  }
  return row;
}

const FONT = "FantasqueSansM Nerd Font Mono, Fantasque Sans Mono, DejaVu Sans Mono, monospace";
const SIZE = 18,
  CW = SIZE * (1060 / 2048), // the font's advance: 1060 units of 2048
  CH = 25,
  PAD = 22;
/** Characters drawn in runs: the ones the font has, all one advance wide. */
const inFont = (ch: string) => ch === "" || /^[\x20-\x7e·–…‹›←↑→↓’‘“”]$/.test(ch);
const rgb = (c: Rgb) => `rgb(${c[0]},${c[1]},${c[2]})`;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n = (v: number) => String(Math.round(v * 100) / 100);

/** Box-drawing cells as strokes, so borders join whatever the font does. `[left, right, up, down]` arms. */
const BOX: Record<string, [number, number, number, number]> = { "─": [1, 1, 0, 0], "│": [0, 0, 1, 1], "┌": [0, 1, 0, 1], "┐": [1, 0, 0, 1], "└": [0, 1, 1, 0], "┘": [1, 0, 1, 0] };

function svg(f: Frame, rows: number): string {
  const grid = f.lines.slice(0, rows).map(cells);
  const cols = Math.max(...grid.map(r => r.length));
  const W = cols * CW + PAD * 2,
    H = rows * CH + PAD * 2;
  const o: string[] = [];
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${n(W)}" height="${n(H)}" viewBox="0 0 ${n(W)} ${n(H)}" font-family="${FONT}" font-size="${SIZE}" xml:space="preserve">`);
  o.push(`<rect width="100%" height="100%" rx="12" fill="${rgb(palette.bg)}"/>`);
  o.push(`<rect x="0.5" y="0.5" width="${n(W - 1)}" height="${n(H - 1)}" rx="12" fill="none" stroke="${rgb(palette.selBg)}"/>`);
  grid.forEach((row, y) => {
    const top = PAD + y * CH;
    // Backgrounds that differ from the ground, in runs.
    for (let x = 0; x < row.length; ) {
      const bg = row[x].bg;
      let e = x;
      while (e < row.length && row[e].bg[0] === bg[0] && row[e].bg[1] === bg[1] && row[e].bg[2] === bg[2]) e++;
      if (rgb(bg) !== rgb(palette.bg)) o.push(`<rect x="${n(PAD + x * CW)}" y="${top}" width="${n((e - x) * CW + 0.5)}" height="${CH}" fill="${rgb(bg)}"/>`);
      x = e;
    }
    // The cursor: a block, with its character in the ground colour.
    const cur = f.cursor && f.cursor.y === y ? f.cursor.x : -1;
    if (cur >= 0) {
      o.push(`<rect x="${n(PAD + cur * CW)}" y="${top + 2}" width="${n(CW)}" height="${CH - 4}" fill="${rgb(palette.fg)}"/>`);
      if (row[cur]) row[cur] = { ...row[cur], fg: palette.bg };
    }
    // Text, in runs of one style, each character at its own column.
    for (let x = 0; x < row.length; ) {
      const c = row[x];
      const cx = PAD + x * CW,
        mid = top + CH / 2;
      if (BOX[c.ch]) {
        const [l, r, u, d] = BOX[c.ch];
        const s = `stroke="${rgb(c.fg)}" stroke-width="1.2"`;
        if (l || r) o.push(`<line x1="${n(l ? cx : cx + CW / 2)}" y1="${mid}" x2="${n(r ? cx + CW : cx + CW / 2)}" y2="${mid}" ${s}/>`);
        if (u || d) o.push(`<line x1="${n(cx + CW / 2)}" y1="${u ? top : mid}" x2="${n(cx + CW / 2)}" y2="${d ? top + CH : mid}" ${s}/>`);
        x++;
        continue;
      }
      if (c.ch === "▌") {
        o.push(`<rect x="${n(cx)}" y="${top}" width="${n(CW / 2)}" height="${CH}" fill="${rgb(c.fg)}"/>`);
        x++;
        continue;
      }
      // A character the font lacks comes from another font with its own width: it is centred in its cell.
      if (!inFont(c.ch) && c.ch.trim()) {
        o.push(`<text x="${n(cx + CW / 2)}" y="${n(top + CH * 0.7)}" text-anchor="middle" fill="${rgb(c.fg)}">${esc(c.ch)}</text>`);
        x++;
        continue;
      }
      // The rest in runs of one style. The cell is the font's own advance, so a run keeps its columns.
      let e = x,
        text = "";
      while (e < row.length && inFont(row[e].ch) && row[e].bold === c.bold && rgb(row[e].fg) === rgb(c.fg)) text += row[e++].ch || " ";
      const lead = text.length - text.trimStart().length;
      if (text.trim()) o.push(`<text x="${n(cx + lead * CW)}" y="${n(top + CH * 0.7)}" fill="${rgb(c.fg)}"${c.bold ? ' font-weight="bold"' : ""}>${esc(text.trim())}</text>`);
      x = e;
    }
  });
  o.push("</svg>");
  return o.join("\n");
}

/** The rows a frame needs: everything down to its last row that is not blank. */
function used(f: Frame): number {
  let last = 0;
  f.lines.forEach((l, i) => {
    if (cells(l).some(c => c.ch.trim())) last = i;
  });
  return last + 1;
}

async function shot(name: string, columns: number, rows: number, drive: (t: ReturnType<typeof tab>) => Promise<void>, seedMore?: Parameters<typeof tab>[2]) {
  const t = tab(columns, rows, seedMore);
  try {
    await t.ready();
    await drive(t);
    const f = t.frame();
    const file = join(out, `${name}.svg`);
    writeFileSync(file, svg(f, used(f)));
    if (process.env.SHOTS_TEXT) writeFileSync(join(out, `${name}.txt`), f.lines.map(l => cells(l).map(c => c.ch || "").join("").trimEnd()).join("\n") + "\n");
    const png = Bun.spawnSync(["rsvg-convert", "-z", "2", file, "-o", join(out, `${name}.png`)]);
    console.log(`${name}: ${columns}x${rows}, ${used(f)} rows used${png.exitCode === 0 ? "" : " (no PNG: rsvg-convert failed)"}`);
  } finally {
    t.done();
  }
}

/** Opens one card: back to the list, up to its top, then down to the card. */
const openOn = async (t: ReturnType<typeof tab>, id: string) => {
  if (t.app.view().open) await t.keys(ESC);
  for (let i = 0; i < 40; i++) await t.keys(UP);
  await t.until(() => t.app.view().selected === `card:${id}`);
  await t.keys(ENTER);
};

await shot("queue", 112, 50, async t => {
  await openOn(t, t.ids.look);
});
await shot("conversation", 112, 34, async t => {
  await openOn(t, t.ids.talk);
});
await shot("dispatcher", 112, 34, async t => {
  await openOn(t, t.ids.asked);
});
await shot("topic", 112, 30, async t => {
  if (t.app.view().open) await t.keys(ESC);
  for (let i = 0; i < 40; i++) await t.keys(UP);
  await t.until(() => t.app.view().selected === "thread:pane:11");
  await t.keys(ENTER);
  for (let i = 0; i < 20 && !t.app.view().open?.lastMessage; i++) await t.keys("");
});
await shot("offer", 112, 22, async t => {
  await openOn(t, t.ids.report);
});
await shot("new-topic", 112, 46, async t => {
  await openOn(t, t.ids.report);
  await t.keys("keep the originals untouched", CTRL_T);
  await t.until(() => !!t.app.view().open?.proposals.length);
});
await shot("continue", 112, 44, async t => {
  // A topic no agent is on: your words in its input, then Enter proposes a new thread on it.
  if (t.app.view().open) await t.keys(ESC);
  t.app.screen.select("topic:" + t.extra);
  await t.keys(ENTER, "the sender address is on their list now, go on with the sandbox run", ENTER);
  await t.until(() => !!t.app.view().open?.proposals.length, "");
}, seedGone);
await shot("merge", 112, 30, async t => {
  // A thread started by hand for work an older topic already holds: /merge on its row, and the first Enter
  // says what will happen.
  if (t.app.view().open) await t.keys(ESC);
  t.app.screen.select("thread:pane:13");
  await t.keys("/merge returns", ENTER);
}, seedGone);
await shot("ask-about", 112, 44, async t => {
  // Ctrl+O in a report, in plain words: your card about it, and the dispatcher's proposals.
  await openOn(t, t.extra);
}, seedAbout);
await shot("list", 112, 27, async t => {
  if (t.app.view().open) await t.keys(ESC);
  await t.keys(CTRL_R); // the next sort
});
await shot("commands", 100, 24, async t => {
  if (t.app.view().open) await t.keys(ESC);
  await t.keys("/", DOWN);
});
