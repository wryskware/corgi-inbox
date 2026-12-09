//! The terminal program: follows `corgi watch`, keeps summaries fresh, draws the
//! inbox, and runs the router box's effects.
import { statSync, watch as watchDir } from "node:fs";
import { list as listCorgi, watch, type CorgiRunner, type ListSnapshot, type WatchSummary } from "./corgi";
import { Summaries, type Summary, type SummaryJob } from "./summaries";
import type { ModelFn } from "./model";
import { choicesFor, initialChoice, route, type WorkspaceInfo } from "./router";
import { RouterBox, type Effect } from "./router_box";
import { deliver, goTo, openImage, startNewThread, type Outcome } from "./send";
import {
  ago,
  summaryKey,
  isActive,
  isWaiting,
  mergeThreads,
  otherThreads,
  tagFor,
  updateSince,
  waitingThreads,
  type Thread,
} from "./threads";
import { parserFor, transcriptExcerpt } from "./transcript";
import { DecisionBox, type DecisionEffect } from "./decision_box";
import {
  askerPlace,
  decisionOrder,
  messageFor,
  shippedCards,
  threadFor,
  type DailyCount,
  type Card,
  type CardStore,
} from "./cards";
import { InputParser, type Event } from "./tui/input";
import { diff, listOrder, QUIET_KEY, render, type Frame, type View } from "./tui/render";

export interface AppDeps {
  corgi: CorgiRunner;
  corgiBin: string;
  model: ModelFn;
  summaries: Summaries;
  ownPane: number | null;
  exe: string;
  outbox: string;
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  /** The declared decisions; without it the tab shows no Decisions section. */
  cards?: CardStore | null;
}

export class App {
  private watchSummary: WatchSummary | null = null;
  private list: ListSnapshot | null = null;
  threads: Thread[] = [];
  private since = new Map<string, number>();
  private prev = new Map<string, { ready: boolean; needs: boolean }>();
  private firstSummary = true;
  private wantSummary = new Set<string>();
  box = new RouterBox();
  private selected: string | null = null;
  private scroll = 0;
  private status = "starting…";
  private connected = false;
  private frame: Frame | null = null;
  private shown: string[] = [];
  private input = new InputParser();
  private stopWatch: (() => void) | null = null;
  private listTimer: ReturnType<typeof setTimeout> | null = null;
  private listBusy = false;
  private listAgain = false;
  private routeId = 0;
  private tick: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  // ---- decisions ----
  /** Every open card, ships-unless ones included. */
  cards: Card[] = [];
  /** Cards put to the back, in the order they were put there. */
  private later: string[] = [];
  /** The card on screen. It stays until it is answered, closed or put back,
   * so a new card never takes a key meant for the one being read. */
  private shownId: string | null = null;
  /** Which part takes typing. */
  focus: "decision" | "router" = "router";
  /** The owner left the Decisions section with Esc; it is not taken back by itself. */
  private left = false;
  /** Whether the quiet threads (idle, done, asleep) are listed under their fold line. */
  private quietOpen = false;
  decision = new DecisionBox();
  /** A gone thread's answer handed to the router box: closed when that send succeeds. */
  private routed: { id: string; answer: string } | null = null;
  private count: DailyCount | null = null;
  private stopCardsWatch: (() => void) | null = null;
  private cardsTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly d: AppDeps) {}

  start() {
    const out = this.d.stdout;
    if (this.d.stdin.isTTY) this.d.stdin.setRawMode(true);
    out.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[2J");
    this.d.stdin.on("data", (b: Buffer) => this.onInput(b.toString("utf8")));
    out.on("resize", () => {
      this.shown = [];
      out.write("\x1b[2J");
      this.draw();
    });
    this.stopWatch = watch(
      this.d.corgiBin,
      s => this.onWatch(s),
      why => {
        this.connected = false;
        this.status = why;
        this.draw();
      },
    );
    this.watchCards();
    this.tick = setInterval(() => {
      this.loadCards();
      this.draw();
    }, 15_000);
    this.draw();
  }

  quit(code = 0) {
    if (this.closed) return;
    this.closed = true;
    this.stopWatch?.();
    this.stopCardsWatch?.();
    if (this.tick) clearInterval(this.tick);
    this.d.stdout.write("\x1b[?2004l\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l");
    if (this.d.stdin.isTTY) this.d.stdin.setRawMode(false);
    if (code === 0) process.exit(0);
    process.exitCode = code;
    setTimeout(() => process.exit(code), 10);
  }

  // ---- Corgi state ----

  onWatch(s: WatchSummary) {
    this.watchSummary = s;
    this.connected = s.running;
    if (!s.running) this.status = "Corgi is not running";
    this.rebuild();
    for (const t of this.threads) {
      const was = this.prev.get(t.key);
      const ready = t.section === "ready",
        needs = t.needsInput;
      const entered = was ? (ready && !was.ready) || (needs && !was.needs) : this.firstSummary && isWaiting(t);
      if (entered) this.wantSummary.add(t.key);
    }
    this.prev = new Map(this.threads.map(t => [t.key, { ready: t.section === "ready", needs: t.needsInput }]));
    this.firstSummary = false;
    this.scheduleList();
    this.draw();
  }

  private rebuild() {
    if (!this.watchSummary) return;
    this.threads = mergeThreads(this.watchSummary, this.list);
    this.since = updateSince(this.since, this.threads, Date.now());
  }

  private scheduleList() {
    if (this.listTimer) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      void this.refreshList();
    }, 250);
  }

  private async refreshList() {
    if (this.listBusy) {
      this.listAgain = true;
      return;
    }
    this.listBusy = true;
    try {
      const first = this.list === null;
      this.list = await listCorgi(this.d.corgi);
      this.rebuild();
      if (first)
        for (const t of this.threads) {
          const k = summaryKey(t);
          if (k && !this.d.summaries.get(k)) this.wantSummary.add(t.key);
        }
      this.runSummaries();
      if (this.status === "starting…") this.status = "";
    } catch (e) {
      this.status = `corgi list failed: ${(e as Error).message}`;
    } finally {
      this.listBusy = false;
      this.draw();
      if (this.listAgain) {
        this.listAgain = false;
        this.scheduleList();
      }
    }
  }

  private runSummaries() {
    for (const key of [...this.wantSummary]) {
      const t = this.threads.find(x => x.key === key);
      if (!t) {
        this.wantSummary.delete(key);
        continue;
      }
      const job = this.jobFor(t);
      if (!job) continue; // the list may not know its session yet
      this.wantSummary.delete(key);
      void this.d.summaries.refresh(job);
    }
  }

  jobFor(t: Thread): SummaryJob | null {
    const key = summaryKey(t);
    if (!key) return null;
    const path = t.transcript;
    if (path && parserFor(t.provider))
      return {
        key,
        stat: () => {
          try {
            const s = statSync(path);
            return { size: s.size, mtimeMs: s.mtimeMs };
          } catch {
            return null;
          }
        },
        source: () => transcriptExcerpt(t.provider, path),
      };
    if (t.pane === null) return null;
    const pane = t.pane;
    return {
      key,
      stat: () => null,
      source: async () => {
        const r = await this.d.corgi.run(["pane", "read", String(pane), "--lines", "120"]);
        if (r.code !== 0 || !r.stdout.trim()) return null;
        const text = r.stdout.length > 6000 ? r.stdout.slice(-6000) : r.stdout;
        return { text: `<terminal_screen>\n${text}\n</terminal_screen>`, size: null, mtimeMs: null };
      },
    };
  }

  private summary(t: Thread): Summary | null {
    const k = summaryKey(t);
    return k ? this.d.summaries.get(k) : null;
  }

  private workspaces(): WorkspaceInfo[] {
    return this.list?.workspaces ?? [];
  }

  // ---- decisions ----

  /** Re-reads the cards when the folder changes (and on the tick, in case a change was missed). */
  private watchCards() {
    const store = this.d.cards;
    if (!store) return;
    try {
      store.ensure();
      const w = watchDir(store.openDir, () => {
        if (this.cardsTimer) return;
        this.cardsTimer = setTimeout(() => {
          this.cardsTimer = null;
          this.loadCards();
          this.draw();
        }, 100);
      });
      this.stopCardsWatch = () => w.close();
    } catch (e) {
      this.status = `cannot watch the cards folder: ${(e as Error).message}`;
    }
    this.loadCards();
  }

  loadCards() {
    const store = this.d.cards;
    if (!store) return;
    try {
      store.expireShipped();
    } catch {}
    this.cards = store.open();
    try {
      this.count = store.count();
    } catch {}
    const ids = new Set(this.cards.map(i => i.id));
    this.later = this.later.filter(id => ids.has(id));
    this.decision.keepOnly(ids);
    const cur = this.current();
    this.decision.showing(cur?.id ?? null);
    if (!cur && this.focus === "decision") this.focus = "router";
    if (cur && this.focus === "router" && !this.left && this.box.mode.kind === "edit" && !this.box.text && this.selected === null)
      this.focus = "decision";
  }

  /** The normal open cards, in the order the tab brings them. */
  private ordered(): Card[] {
    return decisionOrder(this.cards, this.later);
  }

  /** The card on screen: the one already shown while it is open and still
   * waits on the owner, else the first in order. */
  current(): Card | null {
    const shown = this.shownId ? this.cards.find(i => i.id === this.shownId && !i.ships_unless) : undefined;
    if (shown) return shown;
    const next = this.ordered()[0] ?? null;
    this.shownId = next?.id ?? null;
    return next;
  }

  private applyDecision(e: DecisionEffect) {
    switch (e.type) {
      case "send":
        void this.answer(e.id, e.answer);
        return;
      case "later":
        this.later = [...this.later.filter(x => x !== e.id), e.id];
        if (this.shownId === e.id) this.shownId = null;
        this.decision.clear(e.id);
        this.decision.showing(this.current()?.id ?? null);
        this.decision.note = this.current()?.id === e.id ? "it is the only one" : "put to the back of the list";
        return;
      case "leave":
        this.focus = "router";
        this.left = true;
        return;
    }
  }

  /** Sends the owner's answer to the asking thread, once. A gone thread's
   * answer goes to the router box instead, to be sent elsewhere. */
  private async answer(id: string, answer: string) {
    const card = this.cards.find(i => i.id === id) ?? this.d.cards?.get(id) ?? null;
    const fail = (error: string, message: string): Outcome => ({ ok: false, error, message, mayHaveArrived: false });
    if (!card || !this.d.cards) {
      this.decision.sent(id, fail("NotOpen", "that card is no longer open"));
      this.draw();
      return;
    }
    if (!this.list) {
      this.decision.sent(id, fail("NotReady", "the threads are not known yet; nothing was sent"));
      this.draw();
      return;
    }
    const t = threadFor(card, this.threads);
    if (!t) {
      this.handOff(card, answer);
      this.draw();
      return;
    }
    let outcome: Outcome;
    try {
      outcome = await deliver(this.d.corgi, t, messageFor(card, answer));
    } catch (err) {
      outcome = { ok: false, error: "SendFailed", message: String((err as Error).message), mayHaveArrived: true };
    }
    if (outcome.ok) {
      const r = this.d.cards.answer(id, { answer, reached: true, sent_to: threadLabel(t) });
      outcome = {
        ok: true,
        reply: r.ok ? `answered · ${outcome.reply}` : `${outcome.reply} · the card had already been ${r.why === "withdrawn" ? "withdrawn" : "closed"}`,
      };
      this.later = this.later.filter(x => x !== id);
      if (this.shownId === id) this.shownId = null;
    }
    this.decision.sent(id, outcome);
    this.loadCards();
    this.draw();
  }

  /** The asking thread is gone: the answer goes into the router box, which
   * proposes threads and sends only on the owner's Enter. */
  private handOff(card: Card, answer: string) {
    if (this.box.mode.kind !== "edit" || this.box.text) {
      this.decision.handedOff(card.id, "the thread is gone and the router box holds a message: send or clear it first");
      return;
    }
    this.decision.handedOff(card.id, "the thread is gone: the router box has the answer");
    this.routed = { id: card.id, answer };
    this.box.text = messageFor(card, answer);
    this.box.cursor = this.box.text.length;
    this.focus = "router";
    this.left = true;
    this.apply(this.box.key({ name: "enter" }));
  }

  /** The owner objects to a shipped pick: the card becomes a normal one and
   * comes on screen, for the objection to be written and sent. */
  private object(id: string) {
    const it = this.d.cards?.update(id, x => ({ ...x, ships_unless: false, objected_at: new Date().toISOString() }));
    this.selected = null;
    if (!it) {
      this.status = "that card is no longer open";
      this.loadCards();
      return;
    }
    if (this.shownId) this.decision.clear(this.shownId);
    this.loadCards();
    this.shownId = id;
    this.decision.showing(id);
    this.focus = "decision";
    this.left = false;
    this.decision.note = "write what you want instead; Enter sends it as an objection";
  }

  /** A click on a picture: Corgi's image view shows it. */
  private async openPicture(path: string) {
    let r: Outcome;
    try {
      r = await openImage(this.d.corgi, path, this.d.ownPane);
    } catch (e) {
      r = { ok: false, error: "OpenFailed", message: String((e as Error).message), mayHaveArrived: false };
    }
    this.status = r.ok ? r.reply : `could not open the picture: ${r.message}`;
    this.draw();
  }

  // ---- view ----

  view(): View {
    const now = Date.now();
    const waiting = waitingThreads(this.threads, this.since);
    // Threads that filed cards are shown by them; the summary is the fallback.
    const filed = new Map<string, number>();
    for (const it of this.cards) {
      if (it.ships_unless) continue;
      const t = threadFor(it, this.threads);
      if (t) filed.set(t.key, (filed.get(t.key) ?? 0) + 1);
    }
    const needs = waiting.map(t => {
      const c = this.summary(t);
      const n = filed.get(t.key) ?? 0;
      return {
        thread: t,
        tag: tagFor(t, c?.needs.kind),
        waited: ago(now - (this.since.get(t.key) ?? now)),
        summary: n ? `${n} decision${n === 1 ? "" : "s"} filed` : c ? c.needs.line || c.inflight : "",
      };
    });
    const rest = otherThreads(this.threads).map(t => ({ thread: t, about: this.summary(t)?.about ?? "" }));
    const others = rest.filter(o => isActive(o.thread)),
      quiet = rest.filter(o => !isActive(o.thread));
    const shipped = shippedCards(this.cards).map(it => ({
      key: `card:${it.id}`,
      card: it,
      waited: ago(now - Date.parse(it.created)),
      from: askerPlace(it.from),
    }));
    const busy = this.d.summaries.busy;
    const status = [this.status, busy ? `summarising ${busy}` : ""].filter(Boolean).join(" · ");
    const base: View = {
      box: this.box,
      needs,
      others,
      quiet,
      quietOpen: this.quietOpen,
      shipped,
      selected: this.selected,
      scroll: this.scroll,
      status,
      connected: this.connected,
    };
    if (this.selected && !listOrder(base).includes(this.selected)) this.selected = base.selected = null;
    if (!this.d.cards) return base;
    const cur = this.current();
    const open = this.cards.filter(i => !i.ships_unless).length;
    return {
      ...base,
      focus: this.focus,
      decisionsOpen: open,
      count: this.count ? countLine(this.count, now) : "",
      decision: cur
        ? {
            card: cur,
            waited: ago(now - Date.parse(cur.created)),
            from: askerPlace(cur.from),
            thread: !this.list ? "unknown" : threadFor(cur, this.threads) ? "live" : "gone",
            focused: this.focus === "decision",
            draft: this.decision.draft(cur.id),
            mode: this.decision.mode,
            note: this.decision.note,
          }
        : null,
    };
  }

  private order(): string[] {
    return listOrder(this.view());
  }

  draw() {
    if (this.closed) return;
    const w = this.d.stdout.columns || 100,
      h = this.d.stdout.rows || 30;
    this.frame = render(this.view(), w, h);
    this.scroll = this.frame.scroll;
    this.d.stdout.write(diff(this.shown, this.frame.lines, this.frame.cursor));
    this.shown = this.frame.lines;
  }

  // ---- input ----

  onInput(chunk: string) {
    for (const e of this.input.feed(chunk)) this.onEvent(e);
    this.draw();
  }

  onEvent(e: Event) {
    this.handle(e);
    // A gone thread's answer stays tied to its card only while the box holds it.
    if (this.routed && this.box.mode.kind === "edit" && !this.box.text) this.routed = null;
  }

  private handle(e: Event) {
    if ("mouse" in e) {
      if (e.mouse === "wheel-up") this.scroll = Math.max(0, this.scroll - 3);
      else if (e.mouse === "wheel-down") this.scroll += 3;
      else {
        const key = this.frame?.rows.get(e.y);
        if (key?.startsWith("picture:")) {
          const path = this.current()?.pictures[Number(key.slice(8))];
          if (path) void this.openPicture(path);
        } else if (key === "decision") {
          if (this.current() && this.box.mode.kind === "edit" && !this.box.text) {
            this.focus = "decision";
            this.left = false;
          }
        } else if (key?.startsWith("card:")) this.selected = key;
        else if (key === QUIET_KEY) {
          this.selected = key;
          this.quietOpen = !this.quietOpen;
        } else if (key) {
          this.selected = key;
          if (this.box.mode.kind === "edit") void this.goto(key);
        }
      }
      return;
    }
    const card = this.focus === "decision" && this.box.mode.kind === "edit" ? this.current() : null;
    if (card) {
      if ("name" in e && e.name === "ctrl-c") {
        const m = this.decision.mode.kind;
        if (m === "failed") this.decision.key({ name: "esc" }, card);
        else if (m === "edit" && this.decision.hasDraft(card.id)) this.decision.clear(card.id);
        else if (m === "edit") this.quit(0);
        return;
      }
      this.applyDecision(this.decision.key(e, card));
      return;
    }
    if ("name" in e && e.name === "ctrl-c") {
      if (this.box.mode.kind !== "edit") {
        this.apply(this.box.key({ name: "esc" }));
        return;
      }
      if (this.box.text) {
        this.box.text = "";
        this.box.cursor = 0;
        return;
      }
      this.quit(0);
      return;
    }
    const effect = this.box.key(e);
    if (effect.type === "pass" && "name" in e) this.listKey(e.name);
    else this.apply(effect);
  }

  private listKey(name: string) {
    if (name === "tab" && this.current() && !this.box.text) {
      this.focus = "decision";
      this.left = false;
      this.selected = null;
      return;
    }
    const order = this.order();
    if (!order.length) return;
    const i = this.selected ? order.indexOf(this.selected) : -1;
    if (name === "down") this.selected = order[Math.min(order.length - 1, i + 1)];
    else if (name === "up") this.selected = order[Math.max(0, i < 0 ? 0 : i - 1)];
    else if (name === "enter" && this.selected?.startsWith("card:")) this.object(this.selected.slice(5));
    else if (name === "enter" && this.selected === QUIET_KEY) this.quietOpen = !this.quietOpen;
    else if (name === "enter" && this.selected) void this.goto(this.selected);
    else if (name === "esc") this.selected = null;
  }

  private apply(e: Effect) {
    switch (e.type) {
      case "route":
        void this.route(e.text);
        return;
      case "cancel-route":
        this.routeId++;
        return;
      case "send":
        void this.send(e);
        return;
      case "goto":
        if (e.choice.kind === "thread") void this.goto(e.choice.thread.key);
        return;
    }
  }

  private async route(text: string) {
    const id = ++this.routeId;
    const threads = [...this.threads];
    const summaries = new Map(threads.map(t => [t.key, this.summary(t)]));
    try {
      const r = await route(this.d.model, text, threads, summaries, this.workspaces());
      if (id !== this.routeId) return;
      const own = this.list?.panes.find(p => p.id === this.d.ownPane)?.workspace ?? null;
      const choices = choicesFor(r, this.workspaces(), own);
      this.box.routed(choices, initialChoice(choices));
    } catch (e) {
      if (id === this.routeId) this.box.routeFailed((e as Error).message);
    }
    this.draw();
  }

  private async send(e: Extract<Effect, { type: "send" }>) {
    let outcome: Outcome;
    try {
      if (e.choice.kind === "thread") {
        const fresh = this.threads.find(t => t.key === (e.choice as any).thread.key) ?? e.choice.thread;
        outcome = await deliver(this.d.corgi, fresh, e.text);
      } else {
        // The old router box has no preset choice: it starts on the presets file's default (DISPATCH).
        const { defaultPreset } = await import("./presets");
        outcome = await startNewThread(this.d.corgi, e.choice.workspace, e.text, defaultPreset(), { exe: this.d.exe, outbox: this.d.outbox });
      }
    } catch (err) {
      outcome = { ok: false, error: "SendFailed", message: String((err as Error).message), mayHaveArrived: true };
    }
    const routed = this.routed;
    if (outcome.ok && routed && this.d.cards) {
      const to = e.choice.kind === "thread" ? threadLabel(e.choice.thread) : `a new thread in ${e.choice.workspace.name}`;
      const r = this.d.cards.answer(routed.id, { answer: routed.answer, reached: true, sent_to: to });
      this.routed = null;
      if (r.ok) outcome = { ok: true, reply: `answered · ${outcome.reply}` };
      if (this.shownId === routed.id) this.shownId = null;
      this.left = false;
      this.decision.note = "";
    }
    this.box.sent(outcome);
    if (routed && outcome.ok) this.loadCards();
    this.draw();
  }

  private async goto(key: string) {
    const t = this.threads.find(x => x.key === key);
    if (!t) return;
    const r = await goTo(this.d.corgi, t, this.d.ownPane);
    this.status = r.ok ? r.reply : r.message;
    this.draw();
  }
}

function threadLabel(t: Thread): string {
  return `${t.workspace.name} · ${t.title || t.key} (${t.key})`;
}

/** The daily count for the status line. */
export function countLine(c: DailyCount, now: number): string {
  const oldest = c.oldest !== null ? `, oldest ${ago(now - c.oldest)}` : "";
  return `today ${c.filed} in · ${c.closed} closed · ${c.open} open${oldest}`;
}
