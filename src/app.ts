//! The terminal program: follows `corgi watch`, keeps cards fresh, draws the
//! inbox, and runs the router box's effects.
import { statSync } from "node:fs";
import { list as listCorgi, watch, type CorgiRunner, type ListSnapshot, type WatchSummary } from "./corgi";
import { Cards, type Card, type CardJob } from "./cards";
import type { ModelFn } from "./model";
import { choicesFor, initialChoice, route, type WorkspaceInfo } from "./router";
import { RouterBox, type Effect } from "./router_box";
import { deliver, goTo, startNewThread, type Outcome } from "./send";
import {
  ago,
  cardKey,
  isWaiting,
  mergeThreads,
  otherThreads,
  tagFor,
  updateSince,
  waitingThreads,
  type Thread,
} from "./threads";
import { parserFor, transcriptExcerpt } from "./transcript";
import { InputParser, type Event } from "./tui/input";
import { diff, render, type Frame, type View } from "./tui/render";

export interface AppDeps {
  corgi: CorgiRunner;
  corgiBin: string;
  model: ModelFn;
  cards: Cards;
  ownPane: number | null;
  exe: string;
  outbox: string;
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
}

export class App {
  private watchSummary: WatchSummary | null = null;
  private list: ListSnapshot | null = null;
  threads: Thread[] = [];
  private since = new Map<string, number>();
  private prev = new Map<string, { ready: boolean; needs: boolean }>();
  private firstSummary = true;
  private wantCard = new Set<string>();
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
    this.tick = setInterval(() => this.draw(), 15_000);
    this.draw();
  }

  quit(code = 0) {
    if (this.closed) return;
    this.closed = true;
    this.stopWatch?.();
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
      if (entered) this.wantCard.add(t.key);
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
          const k = cardKey(t);
          if (k && !this.d.cards.get(k)) this.wantCard.add(t.key);
        }
      this.runCards();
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

  private runCards() {
    for (const key of [...this.wantCard]) {
      const t = this.threads.find(x => x.key === key);
      if (!t) {
        this.wantCard.delete(key);
        continue;
      }
      const job = this.jobFor(t);
      if (!job) continue; // the list may not know its session yet
      this.wantCard.delete(key);
      void this.d.cards.refresh(job);
    }
  }

  jobFor(t: Thread): CardJob | null {
    const key = cardKey(t);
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

  private card(t: Thread): Card | null {
    const k = cardKey(t);
    return k ? this.d.cards.get(k) : null;
  }

  private workspaces(): WorkspaceInfo[] {
    return this.list?.workspaces ?? [];
  }

  // ---- view ----

  view(): View {
    const now = Date.now();
    const waiting = waitingThreads(this.threads, this.since);
    const needs = waiting.map(t => {
      const c = this.card(t);
      return {
        thread: t,
        tag: tagFor(t, c?.needs.kind),
        waited: ago(now - (this.since.get(t.key) ?? now)),
        summary: c ? c.needs.line || c.inflight : "",
      };
    });
    const others = otherThreads(this.threads).map(t => ({ thread: t, about: this.card(t)?.about ?? "" }));
    const order = [...needs.map(n => n.thread.key), ...others.map(o => o.thread.key)];
    if (this.selected && !order.includes(this.selected)) this.selected = null;
    const busy = this.d.cards.busy;
    const status = [this.status, busy ? `summarising ${busy}` : ""].filter(Boolean).join(" · ");
    return { box: this.box, needs, others, selected: this.selected, scroll: this.scroll, status, connected: this.connected };
  }

  private order(): string[] {
    const v = this.view();
    return [...v.needs.map(n => n.thread.key), ...v.others.map(o => o.thread.key)];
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
    if ("mouse" in e) {
      if (e.mouse === "wheel-up") this.scroll = Math.max(0, this.scroll - 3);
      else if (e.mouse === "wheel-down") this.scroll += 3;
      else {
        const key = this.frame?.rows.get(e.y);
        if (key) {
          this.selected = key;
          if (this.box.mode.kind === "edit") void this.goto(key);
        }
      }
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
    const order = this.order();
    if (!order.length) return;
    const i = this.selected ? order.indexOf(this.selected) : -1;
    if (name === "down") this.selected = order[Math.min(order.length - 1, i + 1)];
    else if (name === "up") this.selected = order[Math.max(0, i < 0 ? 0 : i - 1)];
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
    const cards = new Map(threads.map(t => [t.key, this.card(t)]));
    try {
      const r = await route(this.d.model, text, threads, cards, this.workspaces());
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
      } else outcome = await startNewThread(this.d.corgi, e.choice.workspace, e.text, { exe: this.d.exe, outbox: this.d.outbox });
    } catch (err) {
      outcome = { ok: false, error: "SendFailed", message: String((err as Error).message), mayHaveArrived: true };
    }
    this.box.sent(outcome);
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
