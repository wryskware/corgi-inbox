//! The terminal program: follows `corgi watch`, keeps summaries fresh, draws
//! the queue, and runs the screen's effects. Every send here comes from an
//! effect the screen returned for the owner's key, and nothing is retried.
import { spawnSync } from "node:child_process";
import { existsSync, statSync, watch as watchDir } from "node:fs";
import { list as listCorgi, watch, type CorgiRunner, type ListSnapshot, type WatchSummary } from "./corgi";
import { Summaries, type Summary, type SummaryJob } from "./summaries";
import type { Activity, ModelFn } from "./model";
import { dispatch, MAX_RESOLVED, RESOLVED_DAYS, toStored, type DispatchContext, type WorkspaceInfo } from "./dispatch";
import { deliver, goTo, openImage, startNewThread, type Outcome } from "./send";
import { ago, summaryKey, isWaiting, mergeThreads, updateSince, type Thread } from "./threads";
import { lastAssistantMessage, parserFor, transcriptExcerpt, transcriptModel, transcriptStamp, type TranscriptExcerpt, type TranscriptStamp } from "./transcript";
import { askerOf, cardMessage, closable, headline, ownerPictures, sameAsker, seenCloses, threadFor, untakenOffer, withPictures, type Asker, type Card, type CardStore, type ChangeResult, type DailyCount, type StoredProposal } from "./cards";
import { cleanTitle, resolveTopic, topicForCard, topicForThread, topicLeads, topicTitle, TopicStore, WAITING_ON_YOU, type Topic, type TopicRef } from "./topics";
import { nextCard } from "./order";
import { attachPaste } from "./pictures";
import { CLAUDE_MODELS, defaultPreset, dispatcherChoice, initPresets, loadPresets, presetsPath, type ModelChoice, type Preset, type PresetFile } from "./presets";
import { newThreadArgs, type FilterTarget, type GroupCommand } from "./commands";
import { readRestartDrafts, restartTab, type Exec } from "./restart";
import { carriedPictures, lastOwnerWords, resolveProposal, standingDispatcher, standingProposals, type Shown } from "./proposals";
import { buildQueue, FOLD_QUIET, FOLD_WORKING, type Queue } from "./queue";
import { CARD, TOPIC, atMatches, Screen, type Effect, type World } from "./screen";
import { topicHistory, type HistoryLine, type TopicContent, type TopicLink } from "./topic_view";
import { cardBrief, cardFirstLine, continueBrief, spawnTitle, topicBrief } from "./spawn";
import { endedTurnWithoutReply, lastReachedSend, noReplyNote } from "./turn_end";
import { Pins } from "./pins";
import { liveState, newTrace, startTrace, traceOver, traceWords, type LiveState, type Trace } from "./sent";
import { SPIN_MS } from "./tui/spinner";
import { printable } from "./tui/text";
import { readLaunched, type Launched } from "./launched";
import { InputParser, type Event, type Mouse } from "./tui/input";
import { diff, NAMING_HINT, palette, render, shortModel, threadState, type Frame, type OpenCard, type View } from "./tui/render";
import { paint, selectedText, spans, wordAt, type Point, type Selection } from "./tui/select";

export interface AppDeps {
  corgi: CorgiRunner;
  corgiBin: string;
  model: ModelFn;
  summaries: Summaries;
  ownPane: number | null;
  exe: string;
  exec?: Exec;
  outbox: string;
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  cards: CardStore;
  /** The presets; read from the presets file when not given. */
  presets?: PresetFile;
  /** The state folder, for what Whistle started each pane on; none when not given. */
  state?: string;
  now?: () => number;
  readArchived?: () => Card[] | Promise<Card[]>;
  readLastMessage?: typeof lastAssistantMessage;
  /** Ctrl+V: the clipboard's pictures, kept in the given state folder. Ctrl+V does nothing when not given. */
  clipboard?: (state: string) => { pictures: string[] } | { error: string };
  /** A mouse selection's text to the clipboard. With none given a selection still draws and nothing is copied. */
  copy?: (text: string) => void;
  /** How long the list must sit untouched before a new card opens by itself, in milliseconds; null turns that off.
   * `POP_IDLE_MS` when not given. */
  popIdleMs?: number | null;
}

/** How long the list must sit untouched before a new card opens by itself. */
export const POP_IDLE_MS = 3000;
/** How long keys and clicks are dropped after a card opened by itself: one meant for the list must not act on the card. */
export const POP_GUARD_MS = 1000;

/** `WHISTLE_POP`: `off` (or `0`, `no`, `false`) for no card opening by itself, a number for the idle seconds it
 * waits; anything else, or nothing, is the default. */
export function popIdleFrom(value: string | undefined): number | null | undefined {
  const v = value?.trim().toLowerCase();
  if (!v) return undefined;
  if (v === "off" || v === "no" || v === "false") return null;
  const seconds = Number(v);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return seconds === 0 ? null : Math.round(seconds * 1000);
}

/** Two clicks on the same cell this close together are a double click. */
export const DOUBLE_CLICK_MS = 400;

const fail = (error: string, message: string, mayHaveArrived = false): Extract<Outcome, { ok: false }> => ({ ok: false, error, message, mayHaveArrived });

export function threadLabel(t: Thread): string {
  return `${t.workspace.name} · ${t.title || t.key} (${t.key})`;
}

const SORT_LABEL: Record<string, string> = { thread: "by topic", priority: "priority", kind: "kind", age: "age", workspace: "workspace" };

/** One close /reopen can undo: cards (one, or a /seen batch), or a topic as it was closed. */
type Closed = { cards: Card[] } | { topic: string; closed_at: string; title: string };
/** How long after a topic was started from a card the tab still takes the session in its pane for its own. */
const IDENTIFY_WITHIN_MS = 15 * 60_000;
/** A topic's own file in the topics folder, as against the store's lock and temporary files. */
const TOPIC_FILE = /^[^.].*\.json$/;
/** How long after a thread was started on a topic a second start on it is refused, unless the tab has seen the session. */
const CONTINUE_GUARD_MS = 120_000;
/** How many closes /reopen can go back through. */
const UNDO_DEPTH = 50;

interface ThreadMessage {
  focus: Screen["focus"];
  path: string;
  provider: string | null;
  /** The file as it was when `message` was read; null until the first read ends. */
  stamp: TranscriptStamp | null;
  /** Undefined until the first read ends, null when the transcript has no readable answer. */
  message?: TranscriptExcerpt | null;
  reading: boolean;
}

export class App {
  private watchSummary: WatchSummary | null = null;
  private list: ListSnapshot | null = null;
  threads: Thread[] = [];
  private since = new Map<string, number>();
  private prev = new Map<string, { ready: boolean; needs: boolean }>();
  private firstSummary = true;
  private wantSummary = new Set<string>();
  /** When each thread was last seen working, for telling that a turn ended. */
  private lastWorking = new Map<string, number>();
  private status = "starting…";
  private connected = false;
  private frame: Frame | null = null;
  private shown: string[] = [];
  private input = new InputParser();
  private stopWatch: (() => void) | null = null;
  private listTimer: ReturnType<typeof setTimeout> | null = null;
  private listBusy = false;
  private listAgain = false;
  private tick: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private restartAfterSend = false;
  /** Every open card, ships-unless ones included. */
  cards: Card[] = [];
  private readonly topicStore: TopicStore;
  private topics: Topic[] = [];
  private archived: Card[] = [];
  private history: { focus: Screen["focus"]; lines: HistoryLine[] } | null = null;
  private historyRead = 0;
  private leads = new Map<string, Thread>();
  private seen: Map<string, number> | null = null;
  private count: DailyCount | null = null;
  private stopCardsWatch: (() => void) | null = null;
  private stopTopicsWatch: (() => void) | null = null;
  private cardsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Cards that came in, or came back to you with a reply, since your last key or click with the list showing, and
   * that you have not opened: the ones that open by themselves when the list sits idle (`maybePop`). */
  private fresh = new Set<string>();
  /** When the last key or click came in; the start of the run before any. */
  private lastInput: number;
  /** Keys and clicks are dropped until this time, after a card opened by itself. */
  private popGuard = 0;
  /** The head line of a card of yours whose card (`about`) is closed, by that card's id: read once. */
  private aboutClosed = new Map<string, NonNullable<OpenCard["about"]>>();
  /** Topic and session pairings the list has already asked an identity for (`awaitsIdentity`). */
  private identityAsked = new Set<string>();
  /** Whether the tab watches its folders (`start` was called): a tab built for a test or a picture does not. */
  private watching = false;
  screen = new Screen();
  /** Dispatcher calls running, by card id: when each started, the model it runs on, and what that model last said it was doing. */
  private looking = new Map<string, { started: number; ac: AbortController; n: number; model: string; activity: Activity | null }>();
  private lookSeq = 0;
  presets: PresetFile;
  private modelOverride: ModelChoice | null = null;
  /** What /reopen undoes, the last close last. */
  private closes: Closed[] = [];
  /** Cards handed to their topic's new session in this run (CONTINUE), so none is handed twice. */
  private handed = new Set<string>();
  /** Topics a thread was started on a moment ago (CONTINUE), topic id → when: the tab does not see the new session
   * for some seconds, and a second proposal for the same topic must not start a second thread meanwhile. */
  private continuing = new Map<string, number>();
  /** Cards whose offer a proposal is starting now, so a second proposal for it cannot start it twice. */
  private offersStarting = new Set<string>();
  /** Whether each thread waited when it was last seen, by thread key: a closed topic comes back when one of its sessions comes to wait. */
  private wasWaiting = new Map<string, boolean>();
  /** Closed topics seen to have something new, until the store has reopened them: topic id → when it was seen. */
  private comeBack = new Map<string, number>();
  private presetsError: string | null = null;
  private launched = new Map<number, Launched>();
  private models = new Map<string, { size: number; model: string | null }>();
  /** What was last read from each transcript, by path: a card opened again on an unchanged file shows it at once. */
  private messageCache = new Map<string, { provider: string | null; stamp: TranscriptStamp; message: TranscriptExcerpt | null }>();
  private threadMessage: ThreadMessage | null = null;
  /** The mouse selection, in screen cells; drawn until the next key, click or wheel turn. */
  private mouseSel: Selection | null = null;
  /** Where the left button went down, while it is held. */
  private pressAt: Point | null = null;
  /** The last click, for telling a double click; on the real clock. `key`: what it clicked, null for plain text. */
  private lastClick: { x: number; y: number; at: number; key: string | null } | null = null;
  /** Starts and sends in flight, by thread key. In memory only. */
  private traces = new Map<string, Trace>();
  /** Pinned threads, kept in the state folder (for the run only without one). */
  readonly pins: Pins;
  private spin: ReturnType<typeof setInterval> | null = null;

  constructor(readonly d: AppDeps) {
    if (d.presets) this.presets = d.presets;
    else {
      const l = loadPresets();
      this.presets = l.presets;
      this.presetsError = l.error ? `presets: ${l.error}; using the built-in list` : null;
    }
    this.topicStore = new TopicStore(d.cards.dir);
    this.lastInput = this.now();
    this.pins = new Pins(d.state, () => this.now());
  }

  private now() {
    return this.d.now?.() ?? Date.now();
  }

  private enterTerminal() {
    const out = this.d.stdout;
    if (this.d.stdin.isTTY) this.d.stdin.setRawMode(true);
    out.write("\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?2004h\x1b[2J");
    this.shown = [];
  }

  private leaveTerminal() {
    this.d.stdout.write("\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?25h\x1b[?1049l");
    if (this.d.stdin.isTTY) this.d.stdin.setRawMode(false);
  }

  private onData = (bytes: Buffer) => this.onInput(bytes.toString("utf8"));

  private onResize = () => {
    this.clearSelection();
    this.shown = [];
    this.d.stdout.write("\x1b[2J");
    this.draw();
  };

  start() {
    this.closed = false;
    this.enterTerminal();
    this.d.stdin.on("data", this.onData);
    this.d.stdout.on("resize", this.onResize);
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
    try {
      const drafts = readRestartDrafts(this.d.cards.dir);
      if (drafts) this.screen.restoreDrafts(drafts);
    } catch (e) {
      this.status = "could not restore drafts: " + (e as Error).message;
    }
    // Once a second while the dispatcher looks (its clock is on screen); every 15 s otherwise.
    let n = 0;
    this.tick = setInterval(() => {
      void this.refreshThreadMessage();
      if (++n % 15 === 0) this.loadCards();
      this.maybePop();
      if (this.looking.size || n % 15 === 0) this.draw();
    }, 1000);
    this.startSpinner();
    this.draw();
  }

  /** Fast redraws for the spinner, only while something is in flight. */
  private startSpinner() {
    this.spin = setInterval(() => {
      if (this.inFlight()) this.draw();
    }, SPIN_MS);
  }

  /** Something is on its way: a dispatcher call, a send, a thread working on words you sent it, or a sent trace. */
  inFlight(): boolean {
    if (this.looking.size || this.traces.size || this.screen.anySending()) return true;
    if (!this.list) return false;
    return this.cards.some(c => {
      if (c.turn !== "agent" || c.party !== "thread") return false;
      const t = threadFor(c, this.threads);
      return !!t && !t.dormant && t.status === "working";
    });
  }

  private stop() {
    this.closed = true;
    this.watching = false;
    this.d.stdin.off?.("data", this.onData);
    this.d.stdout.off?.("resize", this.onResize);
    this.stopWatch?.();
    this.stopCardsWatch?.();
    this.stopTopicsWatch?.();
    this.stopTopicsWatch = null;
    if (this.tick) clearInterval(this.tick);
    if (this.spin) clearInterval(this.spin);
    for (const l of this.looking.values()) l.ac.abort();
    if (this.listTimer) clearTimeout(this.listTimer);
    if (this.cardsTimer) clearTimeout(this.cardsTimer);
    this.listTimer = this.cardsTimer = null;
    this.leaveTerminal();
  }

  quit(code = 0) {
    if (this.closed) return;
    this.stop();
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
    this.checkTurns();
    this.scheduleList();
    this.draw();
  }

  private rebuild() {
    if (!this.watchSummary) return;
    this.threads = mergeThreads(this.watchSummary, this.list);
    const now = this.now();
    this.since = updateSince(this.since, this.threads, now);
    for (const t of this.threads) if (!t.dormant && t.status === "working") this.lastWorking.set(t.key, now);
    this.refreshTopicLeads();
    this.checkComeBack();
    if (this.list) this.pins.touch(this.threads);
    const oldKey = this.screen.openKey;
    this.screen.updateTopicKeys(this.queue());
    // Words /restart brought back wait until the sessions are known to find their topic's input.
    if (this.list) this.screen.settleRestored(this.queue());
    if (this.screen.openKey !== oldKey) void this.refreshHistory();
    void this.refreshThreadMessage();
  }

  /** The traces still in flight; those that are over are forgotten. */
  private liveTraces(): Trace[] {
    const now = this.now();
    for (const [key, tr] of this.traces) {
      if (traceOver(tr, this.threads, this.cards, now)) {
        this.traces.delete(key);
        continue;
      }
      const t = this.threads.find(t => t.key === key);
      if (t && tr.start) tr.start.pending = false;
      if (t && !t.dormant && t.status === "working") tr.seen = true;
    }
    return [...this.traces.values()];
  }

  /** Words that closed their card reached `t`: the thread shows as sent until it has finished with them. */
  private traceSend(t: Thread, words: string, pictures: number) {
    this.traces.set(t.key, newTrace(t, words, pictures, this.now(), this.cards, this.threads));
  }

  /** A card that waits on its thread: the thread's live state since your last words reached it. */
  private waitOf(c: Card, t: Thread | null): LiveState | null {
    if (c.turn !== "agent" || c.party !== "thread" || !this.list) return null;
    const sent = lastReachedSend(c);
    if (sent === null) return null;
    const worked = t ? (this.lastWorking.get(t.key) ?? null) : null;
    return liveState(t, sent, worked !== null && worked > sent, this.now());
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
      // A session started on a topic is known there by its pane alone until the list shows it: once it does, the
      // topics are read again now, which gives it its identity and hands it the topic's open cards.
      if (this.awaitsIdentity()) this.loadCards();
      if (first)
        for (const t of this.threads) {
          const k = summaryKey(t);
          if (k && !this.d.summaries.get(k)) this.wantSummary.add(t.key);
        }
      this.runSummaries();
      if (this.d.state) this.launched = readLaunched(this.d.state);
      void this.readModels();
      if (this.status === "starting…") this.status = "";
      this.checkTurns();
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

  private async refreshHistory(archived?: Card[]) {
    const focus = this.screen.focus;
    const key = this.screen.openKey;
    const read = ++this.historyRead;
    if (!key?.startsWith(TOPIC)) {
      this.history = null;
      return;
    }
    let cards: Card[];
    try {
      cards = await (archived ?? this.d.readArchived?.() ?? this.d.cards.archived());
    } catch {
      if (!this.closed && read === this.historyRead && focus === this.screen.focus) {
        this.status = "the topic's history could not be read";
        this.draw();
      }
      return;
    }
    if (this.closed || read !== this.historyRead || this.screen.focus !== focus) return;
    const q = this.queue();
    const topic = q.topicAt(this.screen.openKey!)!;
    const own = cards.filter(c => q.topicKeyOf(c) === topic.key);
    this.history = { focus, lines: topicHistory(own, topic.topic, this.topicLinks(topic, [...own, ...topic.cards], cards, q)) };
    this.draw();
  }

  /** The topics this one was started from and started, read from the topic files: the link is stored once, in the
   * file of the topic that was started. `cards`: this topic's own; `archived`: every closed card, to find a card a
   * link names. */
  private topicLinks(content: TopicContent, cards: Card[], archived: Card[], q: Queue): TopicLink[] {
    const links: TopicLink[] = [];
    const titled = (t: Topic) => topicTitle(t, this.leads.get(t.id));
    const self = content.topic;
    const from = self?.from;
    if (self && from) {
      const other = resolveTopic(from.topic, this.topics);
      let key = other && "topic:" + other.id, title = other && titled(other);
      if (!other && from.card) {
        // Only the card is named: the topic the card is in now.
        const card = this.cards.find(c => c.id === from.card) ?? archived.find(c => c.id === from.card);
        const there = card && q.topicAt(q.topicKeyOf(card));
        if (there && there.key !== content.key) [key, title] = [there.key, there.title];
      }
      links.push({ side: "from", id: self.id, at: self.created, title: title ?? (from.topic ? "a topic that cannot be found" : "a card that cannot be found"), ...(key && { open: key }) });
    }
    const ids = new Set(cards.map(c => c.id));
    for (const t of this.topics) {
      if (t.id === self?.id || !t.from) continue;
      if ((self && resolveTopic(t.from.topic, this.topics)?.id === self.id) || (t.from.card && ids.has(t.from.card)))
        links.push({ side: "to", id: t.id, at: t.created, title: titled(t), open: "topic:" + t.id });
    }
    return links;
  }

  /** Check on opening a topic, on thread updates, and on the one-second tick. */
  private async refreshThreadMessage() {
    const key = this.screen.openKey;
    const focus = this.screen.focus;
    const thread = key?.startsWith(TOPIC) ? this.queue().topicAt(key)?.lead : null;
    const path = thread?.transcript;
    const stamp = path && parserFor(thread.provider) ? transcriptStamp(path) : null;
    if (!thread || !path || !stamp) {
      if (this.threadMessage) {
        this.threadMessage = null;
        this.draw();
      }
      return;
    }
    const unchanged = (s: TranscriptStamp | null) => s !== null && s.size === stamp.size && s.mtimeMs === stamp.mtimeMs;
    let cur = this.threadMessage;
    if (!cur || cur.focus !== focus || cur.path !== path || cur.provider !== thread.provider) {
      // Opening a card (even the same one again) makes a new focus: it starts from what was last read, when the file has not changed since.
      const kept = this.messageCache.get(path);
      const hit = kept && kept.provider === thread.provider && unchanged(kept.stamp) ? kept : null;
      cur = this.threadMessage = { focus, path, provider: thread.provider, stamp: hit?.stamp ?? null, message: hit ? hit.message : undefined, reading: false };
      this.draw();
    }
    // One read at a time, and the words on the card stay until the newer ones are in: a working thread
    // writes its transcript every second, and the card must not blink.
    if (cur.reading || unchanged(cur.stamp)) return;
    cur.reading = true;
    let message: TranscriptExcerpt | null = null;
    try {
      message = await (this.d.readLastMessage ?? lastAssistantMessage)(cur.provider, path, stamp);
    } catch {
      // Shown as a message that cannot be read.
    }
    cur.reading = false;
    // A card closed or opened again since is another opening, and this read is not for it.
    if (this.closed || this.threadMessage !== cur || this.screen.focus !== focus) return;
    cur.stamp = stamp;
    cur.message = message;
    this.messageCache.set(path, { provider: cur.provider, stamp, message });
    this.draw();
    // The file may have changed while it was being read.
    void this.refreshThreadMessage();
  }

  /** The model each Claude or Antigravity transcript names, read again when it grows. */
  private async readModels() {
    for (const t of this.threads) {
      if (!t.transcript || (t.provider !== "claude" && t.provider !== "antigravity")) continue;
      let size: number;
      try {
        size = statSync(t.transcript).size;
      } catch {
        continue;
      }
      const old = this.models.get(t.transcript);
      if (old && old.size === size) continue;
      this.models.set(t.transcript, { size, model: old?.model ?? null });
      try {
        const model = await transcriptModel(t.provider, t.transcript);
        this.models.set(t.transcript, { size, model: model ?? old?.model ?? null });
      } catch {}
    }
    this.draw();
  }

  /** What is known of a thread's model and effort: the preset Whistle started it on, else its transcript's model. Never a guess. */
  modelOf(t: Thread): string | null {
    const fromTranscript = t.transcript ? (this.models.get(t.transcript)?.model ?? null) : null;
    const l = t.pane !== null ? this.launched.get(t.pane) : undefined;
    if (l && (!fromTranscript || fromTranscript === l.model) && (!t.provider || t.provider === l.agent)) {
      const p = this.presets.presets.find(x => x.agent === l.agent && x.model === l.model && x.effort === l.effort);
      return p ? p.name : l.agent === "antigravity" ? l.model : shortModel(l.model, l.effort);
    }
    if (t.provider === "antigravity") return fromTranscript;
    return fromTranscript ? shortModel(fromTranscript) : null;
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
        stat: () => transcriptStamp(path),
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

  // ---- cards ----

  /** Re-reads the cards when the folder changes (and on the tick, in case a change was missed). */
  private watchCards() {
    const store = this.d.cards;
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
    this.watching = true;
    this.loadCards();
  }

  /** Re-reads the cards and topics when a topic file changes, so a thread started on a topic, or a new topic made in
   * its own pane, shows within a moment and not at the next tick. Only a topic's own file counts: the store's lock and
   * its temporary files come and go with every look at it, and following them would reload without end. The folder
   * is made by the first topic, so this is tried again with each reload until it is there. */
  private watchTopics() {
    if (!this.watching || this.stopTopicsWatch || this.closed) return;
    const dir = this.topicStore.dir;
    if (!existsSync(dir)) return;
    try {
      const w = watchDir(dir, (_event, name) => {
        if (typeof name === "string" && !TOPIC_FILE.test(name)) return;
        if (this.cardsTimer) return;
        this.cardsTimer = setTimeout(() => {
          this.cardsTimer = null;
          this.loadCards();
          this.draw();
        }, 100);
      });
      this.stopTopicsWatch = () => w.close();
    } catch {
      // The tick still reloads them.
    }
  }

  loadCards() {
    this.watchTopics();
    const store = this.d.cards;
    try {
      store.expireShipped();
    } catch {}
    const forLeads = this.readGrouping(store.open(), true);
    this.checkComeBack();
    this.refreshOpenTopic(forLeads);
    try {
      this.count = store.count();
    } catch {}
    const first = this.seen === null;
    const before = this.seen ?? new Map<string, number>();
    this.seen = new Map(this.cards.map(c => [c.id, c.messages.length]));
    const w = this.world();
    this.screen.reconcile(w);
    if (first) {
      // At start the best card is open.
      const best = nextCard(w.queue.waiting, null, w.queue.keyOf);
      if (best) this.screen.openCard(best.id);
    } else {
      // A new card, or a reply on a card that is not open, is a line in the list and a word in the status line.
      const open = this.screen.openKey;
      for (const c of this.cards) {
        if (c.ships_unless || CARD + c.id === open) continue;
        const was = before.get(c.id);
        const last = c.messages[c.messages.length - 1];
        if (was === undefined && c.origin === "agent" && c.turn === "owner") {
          this.status = `${c.kind === "report" ? "a report" : "new card"} from ${c.from?.title || "a thread"}: ${headline(c)}`;
          this.fresh.add(c.id);
        } else if (was !== undefined && c.messages.length > was && last?.from === "agent") {
          this.status = `a reply on "${headline(c)}"`;
          if (c.turn === "owner") this.fresh.add(c.id);
        }
      }
    }
    this.checkTurns();
    this.maybePop();
  }

  private readGrouping(cards: Card[], persist: boolean) {
    this.cards = cards;
    this.topics = this.topicStore.all();
    const archived = this.topics.some(t => t.sessions.filter(s => !s.left).length > 1) ? this.d.cards.archived() : undefined;
    this.archived = archived ?? [];
    this.refreshTopicLeads(persist);
    return archived;
  }

  private refreshOpenTopic(archived?: Card[]) {
    if (this.screen.reading) {
      void this.refreshHistory(archived);
      void this.refreshThreadMessage();
    }
  }

  /** Update placement and drafts after a local command without expiring, handing over or closing any card. */
  private reloadGrouping() {
    const archived = this.readGrouping(this.d.cards.openAsIs(), false);
    this.screen.reconcile(this.world());
    this.refreshOpenTopic(archived);
  }

  /** A new card opens by itself when the list has sat untouched for a while: nothing is open, nothing is typed on the
   * bottom line, no help or naming is up, and no key or click came in for `popIdleMs`. The best of the new ones in
   * the view opens. A key or click with the list showing makes every card there seen (`onInput`), so a card opens
   * by itself only when nothing was pressed since it came in, and at most once. For a moment after, keys and clicks
   * are dropped (`popGuard`), so one meant for the list does not answer or close the card. */
  private maybePop() {
    const idle = this.d.popIdleMs === undefined ? POP_IDLE_MS : this.d.popIdleMs;
    if (idle === null || this.closed || this.restartAfterSend || !this.fresh.size) return;
    const s = this.screen;
    const open = s.openKey;
    for (const id of [...this.fresh]) {
      const c = this.cards.find(x => x.id === id);
      if (!c || c.turn !== "owner" || CARD + id === open) this.fresh.delete(id);
    }
    if (!this.fresh.size || open !== null || s.naming || s.helpScroll !== null || !s.bottom.empty || s.bottomPictures.length) return;
    const now = this.now();
    if (now - this.lastInput < idle) return;
    const q = this.queue();
    const best = nextCard(q.waiting.filter(c => this.fresh.has(c.id)), null, q.keyOf);
    if (!best) return;
    this.fresh.delete(best.id);
    s.openCard(best.id);
    this.popGuard = now + POP_GUARD_MS;
    this.status = `opened the new ${best.kind === "report" ? "report" : "card"} from ${best.from?.title || "a thread"} · Esc back to the list`;
    void this.refreshHistory();
    void this.refreshThreadMessage();
    this.draw();
  }

  /** A card that waited on its thread, whose thread ended its turn without replying, comes back to the owner. */
  private checkTurns() {
    if (!this.list) return;
    let changed = false;
    for (const c of this.cards) {
      if (c.turn !== "agent" || c.party !== "thread") continue;
      const t = threadFor(c, this.threads);
      if (!t || !endedTurnWithoutReply(c, t, this.lastWorking.get(t.key) ?? null)) continue;
      const s = this.summary(t);
      const r = this.d.cards.note(c.id, noReplyNote(s ? s.needs.line || s.inflight : null));
      if (r.ok) changed = true;
    }
    if (changed) {
      this.cards = this.d.cards.open();
      this.screen.reconcile(this.world());
    }
  }

  /** The stored title is only a copy for when the session is gone, so it is written with the
   * 15-second reload (`persist`), not on every thread update. */
  private refreshTopicLeads(persist = false) {
    this.leads = topicLeads(this.topics, this.threads, [...this.cards, ...this.archived]);
    if (!persist || !this.list) return; // Wait for session identities before persisting a pane's title.
    // A topic started from a card knows its session by the pane alone until the session is seen: it gets its
    // identity here, while the start is fresh. An old entry is left alone: its pane may be another session's now.
    const now = this.now();
    for (const t of this.threads) {
      if (!t.session || t.pane === null) continue;
      const i = this.topics.findIndex(topic => topic.sessions.some(s =>
        !s.left && !s.session && s.pane === t.pane && now - Date.parse(s.joined) < IDENTIFY_WITHIN_MS));
      if (i < 0) continue;
      // No wait in the tab: a busy store is tried again with the next reload.
      try { this.topics[i] = this.topicStore.identify(this.topics[i].id, askerOf(t), 0); } catch {}
    }
    for (const [index, topic] of this.topics.entries()) {
      const title = cleanTitle(this.leads.get(topic.id)?.title ?? "");
      if (title && !topic.closed_at && topic.title_by === "auto" && title !== topic.title) {
        // No wait in the tab. A competing writer wins and the next reload retries.
        try { this.topics[index] = this.topicStore.setAutoTitle(topic.id, title, 0); } catch {}
      }
    }
    this.handOver();
  }

  /** Whether a live session with a session id sits in a pane that a topic file names, freshly, with no session id yet.
   * Each such pairing asks once: one that cannot be completed (the session is on another topic) is left to the tick. */
  private awaitsIdentity(): boolean {
    const now = this.now();
    let fresh = false;
    for (const t of this.threads) {
      if (!t.session || t.pane === null) continue;
      for (const topic of this.topics) {
        if (!topic.sessions.some(s => !s.left && !s.session && s.pane === t.pane && now - Date.parse(s.joined) < IDENTIFY_WITHIN_MS)) continue;
        const pairing = `${topic.id}:${t.session}`;
        if (this.identityAsked.has(pairing)) continue;
        this.identityAsked.add(pairing);
        fresh = true;
      }
    }
    return fresh;
  }

  /** A topic's open cards whose own session is not running become its live lead's (CONTINUE), as a card sent on to
   * another thread does: your answers on them reach it, and it may reply on them. Only once the sessions are known and
   * the lead's session id is, only to the lead of the card's own topic, never a card whose session is running, and
   * each card once in a run. A busy card is tried again with the next reload. */
  private handOver() {
    if (!this.list) return;
    let handed = false;
    for (const c of this.cards) {
      if (c.party !== "thread" || !c.from || this.handed.has(c.id) || threadFor(c, this.threads)) continue;
      const topic = topicForCard(c, this.topics, this.threads).topic;
      const lead = topic && this.leads.get(topic.id);
      if (!topic || !lead?.session || topicForThread(lead, this.topics).topic?.id !== topic.id) continue;
      // A change of grouping alone never transfers a card to the destination's existing session.
      // A replacement that joins after the change can still take over its topic's open cards.
      const move = c.messages.findLast(m => m.from === "note" && m.moved_from !== undefined);
      if (topic.merged || move) {
        const member = topic.sessions.findLast(s => !s.left && sameAsker(s, askerOf(lead)));
        if (!member) continue;
        const joined = Date.parse(member.joined);
        if (move && Date.parse(move.at) >= joined || topic.merged?.some(m => Date.parse(m.at) >= joined) ||
            topic.sessions.some(s => s.joined_by_merge && Date.parse(s.joined) >= joined)) continue;
      }
      const r = this.d.cards.handTo(c.id, askerOf(lead), topic.id);
      if (r.ok || r.why !== "busy") this.handed.add(c.id);
      if (r.ok) handed = true;
    }
    if (handed) this.cards = this.d.cards.open();
  }

  /** A closed topic comes back when one of its live sessions comes to wait on you after the close: seen going
   * from not waiting to waiting in this run, or waiting with Corgi's own time of its last change later than the
   * close. A session already waiting when its topic was closed is not new, however long it goes on waiting, and
   * a restart alone brings nothing back: a session first seen waiting counts only on Corgi's time. */
  private checkComeBack() {
    const now = this.now();
    for (const t of this.threads) {
      const waiting = isWaiting(t);
      const topic = waiting ? topicForThread(t, this.topics).topic : undefined;
      if (!topic?.closed_at) continue;
      const closed = Date.parse(topic.closed_at);
      const cameToWait = this.wasWaiting.get(t.key) === false && now >= closed;
      const changedSince = t.changedAt !== null && t.changedAt > closed;
      if (cameToWait || changedSince) this.comeBack.set(topic.id, now);
    }
    this.wasWaiting = new Map(this.threads.map(t => [t.key, isWaiting(t)]));
    for (const [id, seen] of this.comeBack) {
      const topic = resolveTopic(id, this.topics);
      // Gone, open already, or closed again since: nothing to do.
      if (!topic?.closed_at || Date.parse(topic.closed_at) > seen) {
        this.comeBack.delete(id);
        continue;
      }
      try {
        // No wait in the tab: a busy store is tried again with the next update.
        this.topics[this.topics.indexOf(topic)] = this.topicStore.reopen(topic.id, new Date(now), 0);
        this.comeBack.delete(id);
        this.status = `"${topicTitle(topic, this.leads.get(topic.id))}" is back: a session of it waits on you`;
      } catch (e) {
        this.status = `a closed topic has something new and could not be reopened: ${(e as Error).message}`;
      }
    }
  }

  /** You wrote to `t`: its topic comes back if it was closed. Says what failed, and nothing else changes then. */
  private reopenFor(t: Thread): string {
    const topic = topicForThread(t, this.topics).topic;
    if (!topic?.closed_at) return "";
    try {
      this.topicStore.reopen(topic.id, new Date(this.now()));
      return "";
    } catch (e) {
      return ` · its topic could not be reopened: ${(e as Error).message}`;
    }
  }

  // ---- what the screen sees ----

  private queueCache: Queue | null = null;

  queue(): Queue {
    return buildQueue({
      topics: this.topics,
      leads: this.leads,
      cards: this.cards,
      threads: this.threads,
      known: this.list !== null,
      since: this.since,
      summary: t => this.summary(t),
      view: this.screen.view,
      sort: this.screen.sort,
      kept: this.screen.keptTopics(),
      open: this.screen.folds,
      traces: this.liveTraces().map(tr => ({ ...tr, words: traceWords(tr) })),
      pinned: t => this.pins.has(t),
    });
  }

  world(): World {
    const queue = this.queue();
    this.queueCache = queue;
    return {
      queue,
      history: this.history?.focus === this.screen.focus ? this.history.lines : [],
      card: id => this.cards.find(c => c.id === id) ?? null,
      threadOf: c => (this.list ? threadFor(c, this.threads) : null),
      known: this.list !== null,
      threads: this.threads,
      looking: id => this.looking.has(id),
      presets: this.presets,
      filters: () => this.filterTargets(queue),
      // Pasted pictures are kept in the state folder the cards are in.
      attach: text => attachPaste(this.d.cards.dir, text),
      ...(this.d.clipboard ? { clipboard: () => this.d.clipboard!(this.d.cards.dir) } : {}),
    };
  }

  view(): View {
    const now = this.now();
    const w = this.world();
    const q = w.queue;
    const s = this.screen;
    const key = s.openKey;
    let open: OpenCard | null = null;
    if (key) {
      const ui = s.ui(key);
      if (key.startsWith(TOPIC) && s.reading) {
        const topic = q.topicAt(key)!;
        const t = topic.lead;
        if (!t && !topic.topic && !topic.cards.length) topic.title = s.reading.title;
        open = this.openCard(key, null, t, t ? "live" : "gone", ui, now);
        const session = t && topic.topic?.sessions.findLast(member => !member.left && sameAsker(member, askerOf(t)));
        open.model = session?.preset?.name ?? open.model;
        const trace = t && this.traces.get(t.key);
        const waitSince = t && this.since.get(t.key);
        const starting = !t && (topic.starting || (!!topic.topic && this.startingOn(topic.topic.id)));
        let state = t ? threadState(t) : starting ? "a thread is starting" : "no agent on it";
        if (trace) state = liveState(t, trace.at, trace.seen, now).label;
        else if (state === "waiting" && waitSince != null) state += " " + ago(now - waitSince);
        if (topic.topic?.closed_at) state = "closed · " + state;
        if (s.naming?.key === topic.key) open.naming = s.naming.editor;
        open.topic = { ...topic, state, ...(starting && { starting }), history: w.history ?? [], reading: s.reading, stateOf: c => {
          const session = w.threadOf(c);
          return this.waitOf(c, session)?.label ?? (session ? threadState(session) : "thread gone");
        } };
      } else {
        const c = w.card(key.slice(CARD.length));
        if (c) {
          const t = w.threadOf(c);
          const state = c.party === "dispatcher" || !c.from ? "dispatcher" : !this.list ? "unknown" : t ? "live" : "gone";
          open = this.openCard(key, c, t, state, ui, now);
          // A card whose session is gone, in a topic no agent is on: Enter proposes a new thread on the topic.
          if (state === "gone") open.noAgent = !q.topicAt(q.topicKeyOf(c))?.lead;
          open.fromTopic = !!s.parentTopic;
          const back = s.focus.kind === "card" ? s.focus.back : undefined;
          if (back) open.back = back.kind === "topic" ? "topic" : "card";
        }
      }
    }
    // The selected row, for the list; the open card is drawn in its place.
    const selected = s.focus.kind === "list" ? s.focus.key : null;
    const drafted = new Set<string>();
    for (const e of q.entries) if (e.t === "card" && s.hasUi(e.key) && (!s.ui(e.key).editor.empty || s.ui(e.key).pictures.length)) drafted.add(e.key);
    // Words left in a topic's input are marked on its session's header.
    for (const k of s.keptTopics()) {
      const topic = q.topicAt(k);
      if (topic?.lead) drafted.add(`thread:${topic.lead.key}`);
      // A topic no agent is on: its own header.
      else if (topic) drafted.add(topic.key);
    }
    // Topics a thread was started on a moment ago, by header key: the tab has not seen the new session yet.
    const starting = new Set<string>();
    for (const id of this.continuing.keys()) {
      const target = resolveTopic(id, this.topics)?.id ?? id;
      if (this.startingOn(target)) starting.add(TOPIC + target);
    }
    const at = !key ? atMatches(s.bottom.text, () => q.topicNames()) : null;
    if (at && s.match >= at.topics.length) s.match = Math.max(0, at.topics.length - 1);
    const high = q.waiting.filter(c => c.priority === "high").length;
    const oldest = q.waiting.reduce<number | null>((m, c) => {
      const t = Date.parse(c.created);
      return Number.isFinite(t) && (m === null || t < m) ? t : m;
    }, null);
    const busy = this.d.summaries.busy;
    const status = [s.note || this.status, this.presetsError ?? "", this.pins.error ?? "", busy ? `summarising ${busy}` : ""].filter(Boolean).join(" · ");
    return {
      // A proposal has no thread yet. Keep its open card visible even inside a thread or workspace filter.
      entries: open?.card?.party === "dispatcher" && !q.entries.some(e => "key" in e && e.key === open.key)
        ? [...q.entries, { t: "card", key: open.key, card: open.card, thread: null, group: "you", place: null }]
        : q.entries,
      helpScroll: s.helpScroll,
      // A title typed from the list is drawn on the bottom line.
      naming: !key && s.naming ? s.naming.editor : null,
      selected,
      open,
      now,
      looking: new Map([...this.looking].map(([id, l]) => [id, l.started])),
      activity: new Map([...this.looking].flatMap(([id, l]) => (l.activity ? [[id, l.activity] as const] : []))),
      drafted,
      starting,
      modelOf: t => this.modelOf(t),
      viewLabel: this.viewLabel(),
      sortLabel: SORT_LABEL[s.sort] ?? s.sort,
      counts: { open: q.waiting.length, high, oldest },
      bottom: { editor: s.bottom, pictures: s.bottomPictures, focused: !key, matches: at && !at.rest ? at.topics : [], match: s.match, addressed: !!at && !at.topics.length, commands: s.commandMenu(w), commandMatch: s.commandMatch },
      hint: this.hint(),
      status,
      connected: this.connected,
      scroll: s.scroll,
      follow: s.follow,
      waitOf: (c, t) => this.waitOf(c, t),
    };
  }

  private openCard(key: string, card: Card | null, thread: Thread | null, state: OpenCard["threadState"], ui: ReturnType<Screen["ui"]>, now: number): OpenCard {
    const l = card ? this.looking.get(card.id) : undefined;
    return {
      key,
      card,
      thread,
      threadState: state,
      ...(!card && thread ? {
        model: this.modelOf(thread),
        summary: this.summary(thread),
        lastMessage: this.threadMessage?.focus === this.screen.focus ? this.threadMessage.message : null,
      } : {}),
      ui,
      proposals: card ? standingProposals(card, !!thread).map(p => resolveProposal(p, this.topics)) : [],
      presets: this.presets,
      presetFor: (i, p) => this.screen.presetFor(ui, i, p, this.presets),
      looking: l ? now - l.started : null,
      activity: l?.activity ?? null,
      lookingModel: l?.model ?? "",
      escalate: shortModel(this.presets.escalate.model),
      showPlace: this.screen.sort !== "thread" && this.screen.sort !== "workspace",
      wait: card && state !== "unknown" ? this.waitOf(card, thread) : null,
      about: card?.about ? this.aboutLine(card.about) : null,
    };
  }

  /** The card a card of yours is about, as its head names it: its first line and its topic's title. */
  private aboutLine(id: string): OpenCard["about"] {
    const a = this.cards.find(c => c.id === id);
    if (!a) {
      // Closed since: read once from where it is kept, and named as closed.
      let closed = this.aboutClosed.get(id);
      if (closed === undefined) {
        const found = this.d.cards.find(id)?.card;
        closed = found ? { line: cardFirstLine(found), place: "closed since" } : { line: "", place: "" };
        this.aboutClosed.set(id, closed);
      }
      return closed;
    }
    const q = this.queueCache;
    return { line: cardFirstLine(a), place: (q ? q.topicAt(q.topicKeyOf(a))?.title : null) || a.from?.title || "" };
  }

  private viewLabel(): string {
    const v = this.screen.view;
    if ("all" in v) return "everything";
    if ("workspace" in v) return this.workspaces().find(w => w.id === v.workspace)?.name ?? this.threads.find(t => t.workspace.id === v.workspace)?.workspace.name ?? `workspace ${v.workspace}`;
    // The view holds a thread's key, or a topic's when no session of it is live.
    const topic = this.queueCache?.topicAt(v.thread.startsWith(TOPIC) ? v.thread : "thread:" + v.thread);
    if (topic?.title) return topic.title;
    const t = this.threads.find(x => x.key === v.thread);
    return t?.title || this.cards.find(c => this.queueCache?.keyOf(c) === v.thread)?.from?.title || "one topic";
  }

  private hint(): string {
    const s = this.screen;
    const keys = "Ctrl+F view · Ctrl+R sort · Ctrl+V picture";
    if (s.naming) return NAMING_HINT;
    if (s.openKey) {
      const c = s.openKey.startsWith(CARD) ? this.cards.find(x => CARD + x.id === s.openKey) : null;
      const other = this.queueCache?.waiting.some(x => CARD + x.id !== s.openKey) ? "Ctrl+G next waiting card · " : "";
      return `${c ? `Ctrl+P priority (${c.priority}) · ` : ""}${other}${keys} · PgUp PgDn scroll · Esc back`;
    }
    if (!s.bottom.empty || s.bottomPictures.length) {
      if (s.bottom.text.startsWith("/") && !s.bottom.text.startsWith("//")) return "↑ ↓ choose · Tab complete · Enter run · Esc hide menu";
      if (s.bottom.text.startsWith("@")) return "Enter open the highlighted topic, your words in its input · ↑ ↓ choose · nothing is sent yet · Ctrl+C clear";
      return `Enter ask the dispatcher (nothing is sent anywhere without your key) · Ctrl+J new line · Ctrl+C clear${s.bottomPictures.length ? " · Backspace on an empty line removes a picture" : ""}`;
    }
    const sel = s.focus.kind === "list" ? s.focus.key : null;
    const card = sel?.startsWith(CARD) ? this.cards.find(x => CARD + x.id === sel) : undefined;
    // Ctrl+D is named only where it works: not on a question its thread still waits on.
    const close = card && closable(card, !this.list || !!threadFor(card, this.threads)) ? " · Ctrl+D close" : "";
    const what = !sel
      ? "↑ ↓ move"
      : sel.startsWith(CARD)
        ? `Enter open · Tab go to its thread · Ctrl+P priority${close}`
        : sel.startsWith(TOPIC) ? `Enter open the topic${this.queueCache && s.typeOpensTopic(sel, this.queueCache) ? " · type to write to it" : ""} · Ctrl+N name it · Ctrl+D close it`
        : sel.startsWith("thread:")
          ? `Enter open the topic${this.typeOpens(sel) ? " · type to write to it" : ""} · Tab go to the thread · ${this.pinHint(sel.slice("thread:".length))} · Ctrl+N name the topic · Ctrl+D close it`
          : sel.startsWith("fold:")
            ? "Enter list them or fold them"
            : sel.startsWith("shipped:")
              ? "Enter object to what it shipped"
              : "";
    const go = this.queueCache?.waiting.length ? " · Ctrl+G first waiting card" : "";
    return `${what}${sel ? " · ↑ ↓ move" : ""}${go} · ${keys} · / commands · type to start a card · Ctrl+C quit`;
  }

  /** Whether typing on a session's row opens its topic: its session has no card in the list. */
  private typeOpens(row: string): boolean {
    return !this.queueCache?.entries.some(e => e.t === "card" && `thread:${e.thread?.key}` === row);
  }

  private pinHint(threadKey: string): string {
    const t = this.threads.find(x => x.key === threadKey);
    return t && this.pins.has(t) ? "Ctrl+P unpin" : "Ctrl+P pin";
  }

  /** Ctrl+P on a thread's row: pin it, or unpin it. A row that leaves the list on unpinning leaves its fold selected. */
  private pin(threadKey: string) {
    const t = this.threads.find(x => x.key === threadKey);
    if (!t) {
      this.status = "that thread is gone";
      return this.draw();
    }
    const now = this.pins.toggle(t);
    this.status = `${now ? "pinned" : "unpinned"} ${t.title || t.key}`;
    const key = `thread:${t.key}`;
    const w = this.world();
    if (this.screen.focus.kind === "list" && this.screen.focus.key === key && !w.queue.order.includes(key)) {
      const fold = !t.dormant && (t.status === "working" || t.status === "blocked") ? FOLD_WORKING : FOLD_QUIET;
      this.screen.select(w.queue.order.includes(fold) ? fold : null);
    }
    this.screen.reconcile(this.world());
    this.draw();
  }

  draw() {
    if (this.closed) return;
    // The newest word wins the status line: the screen's own, or the program's.
    if (this.screen.note) {
      this.status = this.screen.note;
      this.screen.note = "";
    }
    const w = this.d.stdout.columns || 100,
      h = this.d.stdout.rows || 30;
    this.frame = render(this.view(), w, h);
    if (this.screen.helpScroll === null) this.screen.scroll = this.frame.scroll;
    else this.screen.helpScroll = this.frame.scroll;
    // The selection is painted over the frame as drawn; the frame keeps the lines as drawn, for copying.
    const lines = this.mouseSel ? paint(this.frame.lines, this.covered(this.mouseSel, w), palette.select) : this.frame.lines;
    this.d.stdout.write(diff(this.shown, lines, this.frame.cursor));
    this.shown = lines;
  }

  // ---- input ----

  onInput(chunk: string) {
    const focus = this.screen.focus;
    for (const e of this.input.feed(chunk)) this.onEvent(e);
    // A card you have opened is not new any more; nor is any, once you press a key with the list showing: you have
    // seen it there.
    const opened = this.screen.openKey;
    if (opened === null) this.fresh.clear();
    else if (opened.startsWith(CARD)) this.fresh.delete(opened.slice(CARD.length));
    if (this.screen.focus !== focus) {
      void this.refreshHistory();
      void this.refreshThreadMessage();
    }
    this.draw();
  }

  onEvent(e: Event) {
    if (this.closed || this.restartAfterSend) return;
    // A card opened by itself a moment ago: what you pressed was meant for the list, and is dropped.
    const now = this.now();
    const guarded = now < this.popGuard;
    this.lastInput = now;
    if (guarded) return;
    if ("mouse" in e) {
      if (e.mouse === "wheel-up" || e.mouse === "wheel-down") {
        this.clearSelection();
        const c = this.frame?.card;
        this.screen.wheel(e.mouse === "wheel-up" ? -1 : 1, !!c && e.y >= c.y0 && e.y <= c.y1);
        return;
      }
      return this.onMouse(e);
    }
    this.clearSelection();
    this.run(this.screen.key(e, this.world()));
  }

  // ---- the mouse: a click, or a selection copied ----

  private clearSelection() {
    this.mouseSel = null;
    this.pressAt = null;
    this.lastClick = null;
  }

  /** The cells a selection covers on the frame as drawn. */
  private covered(sel: Selection, w: number) {
    const f = this.frame;
    return spans(sel, w, f?.card ? { y0: f.card.y0, y1: f.card.y1, inner: f.cardText ?? null } : null);
  }

  /** Press, drag and release of the left button. A press and release on one cell is a click, run on release; a drag selects and its release copies. */
  private onMouse(e: Mouse) {
    const w = this.d.stdout.columns || 100,
      h = this.d.stdout.rows || 30;
    const at = { x: Math.max(0, Math.min(w - 1, e.x)), y: Math.max(0, Math.min(h - 1, e.y)) };
    if (e.mouse === "press") {
      this.mouseSel = null;
      this.pressAt = at;
      return;
    }
    const from = this.pressAt;
    if (!from) return;
    const moved = at.x !== from.x || at.y !== from.y;
    if (e.mouse === "drag") {
      if (moved || this.mouseSel) this.mouseSel = { a: from, b: at };
      return;
    }
    // The release.
    this.pressAt = null;
    if (this.mouseSel || moved) {
      this.lastClick = null;
      this.mouseSel = { a: from, b: at };
      return this.copySelection(w);
    }
    const now = performance.now();
    const last = this.lastClick;
    const hit = this.frame?.hits.get(at.y)?.find(h => at.x >= h.x0 && at.x < h.x1);
    // What a click here does: the text inside the open card does nothing, so it is plain text.
    const key = hit && !hit.key.startsWith("in:") ? hit.key : null;
    if (last && last.x === at.x && last.y === at.y && now - last.at <= DOUBLE_CLICK_MS) {
      this.lastClick = null;
      if (last.key === null && key === null) {
        // A double click on plain text selects the word and copies it.
        this.mouseSel = this.frame ? wordAt(this.frame.lines, at) : null;
        if (this.mouseSel) this.copySelection(w);
        return;
      }
      // The first click changed what is under the pointer (a row became its open card): the second does nothing,
      // so a double click on a row never picks or opens what happens to be drawn there next, nor copies it.
      if (last.key !== null && last.key !== key) return;
      // The same thing clicked twice (the sort, a fold) is two clicks.
    }
    this.lastClick = { ...at, at: now, key };
    if (hit) this.run(this.screen.click(hit.key, this.world()));
  }

  /** The selection's text, as drawn now, to the clipboard; the status line says so. Nothing is copied or said for an empty one. */
  private copySelection(w: number) {
    if (!this.mouseSel || !this.frame) return;
    const text = selectedText(this.frame.lines, this.covered(this.mouseSel, w));
    if (!text || !this.d.copy) return;
    this.d.copy(text);
    const n = [...text].length;
    this.status = `copied ${n} character${n === 1 ? "" : "s"}`;
  }

  private run(effects: Effect[]) {
    for (const e of effects) void this.apply(e);
  }

  private async apply(e: Effect): Promise<void> {
    switch (e.type) {
      case "spawn":
        return this.spawnTopic(e.source, e.args, e.pictures ?? [], { offer: e.offer, plain: e.plain });
      case "continue":
        return this.continueTopic(e.source, e.words, e.pictures ?? []);
      case "command": {
        const original = this.screen.bottom.text;
        if (!e.command.keepInput) this.screen.bottom.clear();
        this.screen.note = "";
        try {
          e.command.run(this, e.args, this.world());
        } catch (err) {
          this.screen.bottom.set(original);
          this.status = (err as Error).message;
        }
        return this.draw();
      }
      case "regroup":
        return this.regroup(e.command, e.args);
      case "send":
        return this.send(e.id, e.words, e.wantsReply, e.resolve, e.pictures ?? []);
      case "send-new":
        return this.sendNew(e.thread, e.words, e.wantsReply, e.resolve, e.pictures ?? [], e.source);
      case "ask":
        return this.ask(e.text, e.pictures ?? []);
      case "dispatch":
        return this.runDispatch(e.id, e.text, e.record, e.escalate, e.before, e.pictures ?? []);
      case "ask-about":
        return this.askAbout(e.id, e.text, e.pictures ?? []);
      case "cancel":
        return this.cancel(e.id);
      case "carry":
        return this.carry(e.id, e.proposal, e.preset);
      case "close":
        return this.close(e.id);
      case "retag": {
        const r = this.d.cards.retag(e.id, e.priority);
        this.status = r.ok ? `priority ${e.priority}` : "that card is no longer open";
        this.loadCards();
        return this.draw();
      }
      case "object":
        return this.object(e.id);
      case "goto":
        return this.goto(e.thread);
      case "pin":
        return this.pin(e.thread);
      case "rename":
        return this.renameTopic(e.topic, e.title);
      case "close-topic":
        return this.closeTopic(e.topic);
      case "picture":
        return this.openPicture(e.path);
      case "quit":
        return this.quit(0);
    }
  }

  /** The card to open after one is done with: the same thread's next, unless a high card cuts in. */
  private nextAfter(card: Card | null): string | null {
    const q = this.world().queue;
    const n = nextCard(q.waiting, card ? q.keyOf(card) : null, q.keyOf);
    return n ? CARD + n.id : null;
  }

  private async deliverTo(t: Thread, text: string): Promise<Outcome> {
    try {
      return await deliver(this.d.corgi, t, text);
    } catch (err) {
      return fail("SendFailed", String((err as Error).message), true);
    }
  }

  /** The owner's words (and pictures) to a card's live thread, once. */
  private async send(id: string, words: string, wantsReply: boolean, resolve: boolean, pictures: string[]) {
    const key = CARD + id;
    const card = this.d.cards.get(id);
    if (!card) return this.finish(key, fail("NotOpen", "that card is no longer open; nothing was sent"), null);
    if (!this.list) return this.finish(key, fail("NotReady", "the threads are not known yet; nothing was sent"), null);
    const t = threadFor(card, this.threads);
    if (!t) return this.finish(key, fail("Gone", "its thread is gone; nothing was sent"), null);
    const outcome = await this.deliverTo(t, cardMessage(card, words, { wantsReply, pictures }));
    if (!outcome.ok) return this.finish(key, outcome, null);
    const reopened = this.reopenFor(t);
    // A card the owner opened whose first send failed already holds its first words' pictures: they are not stored twice.
    const own = card.origin === "owner" && !card.messages.some(m => m.from === "owner") ? card.pictures : [];
    const r = this.d.cards.say(id, words, { wantsReply, reached: true, sentTo: threadLabel(t), resolve, pictures: pictures.filter(p => !own.includes(p)) });
    if (resolve) this.rememberClose(r);
    this.loadCards();
    // The card closed with the send: the thread stays in the list as sent until it has finished with the words.
    if (resolve || this.traces.get(t.key)?.start) this.traceSend(t, words, pictures.length);
    const note = (r.ok
      ? `${resolve ? "sent and resolved" : "sent; waiting for its reply"} · ${outcome.reply}`
      : `sent · the card had already been ${r.why === "withdrawn" ? "withdrawn" : "closed"}`) + reopened;
    this.finish(key, { ok: true, reply: note }, this.nextAfter(card) ?? (resolve ? null : key));
  }

  /** Words from an open topic's input (`key`) to its lead session: a card of yours is filed, then they are sent. */
  private async sendNew(threadKey: string, words: string, wantsReply: boolean, resolve: boolean, pictures: string[], key: string) {
    const t = this.threads.find(x => x.key === threadKey);
    if (!t) return this.finish(key, fail("Gone", "that thread is gone; nothing was sent"), null);
    const trace = resolve || !!this.traces.get(t.key)?.start;
    let card: Card;
    try {
      const from = askerOf(t);
      const filedTopic = this.topicStore.filingId(from, new Date(this.now()));
      const topic = this.queue().topicAt(key)?.topic?.id ?? filedTopic;
      card = this.d.cards.file({
        created: new Date(this.now()).toISOString(),
        origin: "owner",
        party: "thread",
        from,
        topic,
        kind: null,
        question: words,
        options: [],
        pick: null,
        blocks: "",
        // The first words' pictures are the card's own; the message that records the send does not repeat them.
        pictures: [...pictures],
        ships_unless: false,
        turn: "owner",
      });
    } catch (e) {
      return this.finish(key, fail("FileFailed", `could not file the card: ${(e as Error).message}; nothing was sent`), null);
    }
    const outcome = await this.deliverTo(t, cardMessage(card, words, { wantsReply, pictures }));
    this.loadCards();
    if (!outcome.ok) {
      // The card stays, with the words kept in its input; nothing is sent again by itself.
      this.screen.rekey(key, CARD + card.id);
      return this.finish(CARD + card.id, outcome, null);
    }
    const reopened = this.reopenFor(t);
    const r = this.d.cards.say(card.id, words, { wantsReply, reached: true, sentTo: threadLabel(t), resolve });
    if (resolve) this.rememberClose(r);
    this.loadCards();
    if (trace) this.traceSend(t, words, pictures.length);
    const next = resolve ? this.nextAfter(null) : CARD + card.id;
    this.finish(key, { ok: true, reply: `${resolve ? "sent" : "sent; waiting for its reply"} · ${outcome.reply}${reopened}` }, next);
  }

  private finish(key: string, outcome: Outcome, next: string | null) {
    const focus = this.screen.focus;
    this.screen.done(key, outcome, next);
    this.screen.reconcile(this.world());
    // Back on a topic (after a new topic's start): its history and last message are read again.
    if (this.screen.focus !== focus) {
      void this.refreshHistory();
      void this.refreshThreadMessage();
    }
    if (this.restartAfterSend && !this.screen.anySending()) {
      this.restartAfterSend = false;
      try { this.restart(); }
      catch (e) { this.screen.note = (e as Error).message; }
    }
    this.draw();
  }

  private fileOwnerCard(text: string, pictures: string[], messages: Card["messages"] = [], about?: string) {
    return this.d.cards.file({
      ...(about && { about }),
      created: new Date(this.now()).toISOString(),
      origin: "owner",
      party: "dispatcher",
      from: null,
      kind: null,
      question: text,
      options: [],
      pick: null,
      blocks: "",
      pictures: [...pictures],
      ships_unless: false,
      turn: messages.length ? "owner" : "dispatcher",
      messages,
    });
  }

  /** The bottom line: an owner's card, with the dispatcher. */
  private async ask(text: string, pictures: string[]) {
    let card: Card;
    try {
      card = this.fileOwnerCard(text, pictures);
    } catch (e) {
      this.screen.bottom.set(text.startsWith("/") ? "/" + text : text);
      this.screen.bottomPictures = [...pictures];
      this.status = `could not file the card: ${(e as Error).message}`;
      return this.draw();
    }
    this.loadCards();
    this.screen.openCard(card.id);
    await this.runDispatch(card.id, text, false, false, null, pictures);
  }

  /** Ctrl+O in an agent's card (`id`) with words typed: they become a card of yours that remembers the card they are
   * about, opened at once (Esc goes back to the agent's card), and the dispatcher is asked with that card in view.
   * Nothing is sent to the card's agent, and the card is not answered or changed: only its input is emptied. */
  private async askAbout(id: string, text: string, pictures: string[]) {
    const s = this.screen;
    const source = CARD + id;
    if (s.openKey !== source) return;
    const u = s.ui(source);
    if (!this.d.cards.get(id)) {
      u.note = "that card is no longer open; nothing was asked";
      return this.draw();
    }
    const back = s.focus;
    let card: Card;
    try {
      card = this.fileOwnerCard(text, pictures, [], id);
    } catch (e) {
      u.note = `could not file your words: ${(e as Error).message}; nothing was asked`;
      return this.draw();
    }
    u.editor.clear();
    u.pictures = [];
    u.note = "";
    this.loadCards();
    s.openProposal(card.id, back);
    await this.runDispatch(card.id, text, false, false, null, pictures);
  }

  /** The cards and threads the dispatcher is shown, from what the tab already holds. */
  context(): DispatchContext {
    const now = this.now();
    let resolved: Card[] = [];
    try {
      resolved = this.d.cards.resolved({ sinceMs: now - RESOLVED_DAYS * 86_400_000, limit: MAX_RESOLVED });
    } catch {}
    return {
      threads: [...this.threads],
      summaries: new Map(this.threads.map(t => [t.key, this.summary(t)])),
      workspaces: this.workspaces(),
      presets: this.presets,
      open: this.cards.filter(c => !c.ships_unless),
      resolved,
      topics: [...this.topics],
      leads: new Map(this.leads),
      sessionSummary: k => this.d.summaries.get(k),
    };
  }

  /** One dispatcher call on a card; the keys stay free while it runs. Its answer is stored on the card.
   * `pictures`: those pasted with `text`; each proposal keeps them, as a gone thread's answer is not stored. */
  private async runDispatch(id: string, text: string, record: boolean, escalate: boolean, before: Card | null, pictures: string[]) {
    if (this.looking.has(id)) return;
    if (record) {
      const r = this.d.cards.say(id, text, { pictures });
      if (!r.ok) {
        this.status = "that card is no longer open";
        return this.draw();
      }
    }
    const ac = new AbortController();
    const n = ++this.lookSeq;
    const m = escalate ? this.presets.escalate : this.modelOverride ?? this.presets.dispatcher;
    this.looking.set(id, { started: this.now(), ac, n, model: shortModel(m.model, m.effort), activity: null });
    this.loadCards();
    this.draw();
    // Only this call's activity counts: not after it ended, was cancelled, or a later call replaced it.
    const onActivity = (a: Activity) => {
      const l = this.looking.get(id);
      if (l?.n !== n || JSON.stringify(l.activity) === JSON.stringify(a)) return;
      l.activity = a;
      this.draw();
    };
    // A card of yours made by Ctrl+O in an agent's card: the dispatcher sees that card every time, as what the words are about.
    const aboutId = (this.d.cards.get(id) ?? this.cards.find(c => c.id === id))?.about;
    const about = aboutId ? (this.d.cards.find(aboutId)?.card ?? this.cards.find(c => c.id === aboutId) ?? null) : null;
    try {
      const reply = await dispatch(this.d.model, before, text, this.context(), { model: m.model, effort: m.effort, signal: ac.signal, pictures, onActivity, about });
      if (this.looking.get(id)?.n !== n) return;
      this.looking.delete(id);
      const r = this.d.cards.dispatcherSaid(id, {
        text: reply.say || (reply.proposals.length ? "" : "(the dispatcher said nothing)"),
        model: reply.model,
        effort: reply.effort,
        // dispatch.ts stores a proposal's workspace as its id; proposals.ts reads either shape.
        proposals: reply.proposals.map(p => ({ ...toStored(p), ...(pictures.length ? { pictures: [...pictures] } : {}) })),
      });
      if (!r.ok) this.status = "the dispatcher answered on a card that has since closed";
      if (this.screen.hasUi(CARD + id)) this.screen.ui(CARD + id).proposal = 0;
    } catch (e) {
      if (this.looking.get(id)?.n !== n) return;
      this.looking.delete(id);
      this.d.cards.note(id, `the dispatcher failed: ${(e as Error).message}. Enter asks again; Ctrl+O asks on ${shortModel(this.presets.escalate.model)}`);
    }
    this.loadCards();
    this.draw();
  }

  private cancel(id: string) {
    const l = this.looking.get(id);
    if (!l) return;
    this.looking.delete(id);
    l.ac.abort();
    this.d.cards.note(id, "you cancelled the dispatcher; Enter asks again");
    this.loadCards();
    this.draw();
  }

  /** A dispatcher proposal, on the owner's Enter. Nothing about it is guessed: the target is looked up now. */
  private async carry(id: string, p: Shown, preset: Preset | null) {
    p = resolveProposal(p, this.topicStore.all());
    const key = CARD + id;
    const card = this.d.cards.get(id);
    if (!card) return this.finish(key, fail("NotOpen", "that card is no longer open; nothing was sent"), null);
    if (!this.list) return this.finish(key, fail("NotReady", "the threads are not known yet; nothing was sent"), null);
    // Every picture the owner put on this card goes with the words, whoever wrote them.
    const pictures = carriedPictures(card, p);
    // When the proposal was made, and whether the dispatcher made it (not Whistle): what has changed since is checked now.
    const said = standingDispatcher(card);
    if (p.kind === "forward") {
      const t = this.threads.find(x => x.key === p.thread);
      if (!t) return this.finish(key, fail("Gone", `${printable(p.title)} is no longer running; nothing was sent. Type to ask the dispatcher again`), null);
      // Sent to a topic: it is still there, not closed since, and the thread is still on it.
      const changed = p.topic ? this.topicChanged(p.topic, said?.at, t) : null;
      if (changed) return this.finish(key, fail("TopicChanged", `${changed}; nothing was sent. Type to ask the dispatcher again`), null);
      const outcome = await this.deliverTo(t, cardMessage(card, p.text, { wantsReply: true, pictures }));
      if (!outcome.ok) return this.finish(key, outcome, null);
      const reopened = this.reopenFor(t);
      const from = askerOf(t);
      this.d.cards.handTo(id, from, this.topicStore.filingId(from, new Date(this.now())));
      // Stored are only the pictures not yet on the card (a gone thread's answer's).
      const had = ownerPictures(card);
      this.d.cards.say(id, p.text, { wantsReply: true, reached: true, sentTo: threadLabel(t), pictures: pictures.filter(x => !had.includes(x)) });
      if (this.traces.get(t.key)?.start) this.traceSend(t, p.text, pictures.length);
      this.loadCards();
      return this.finish(key, { ok: true, reply: `sent to ${t.title || t.key}; the card waits for its reply under it · ${outcome.reply}${reopened}` }, this.nextAfter(null) ?? key);
    }
    if (p.kind === "new_thread") {
      if (!preset) return this.finish(key, fail("NoPreset", "a new thread needs a preset; nothing was started"), null);
      const ws = this.workspaces().find(w => w.id === p.workspace.id);
      const where: WorkspaceInfo = { id: p.workspace.id, name: ws?.name ?? p.workspace.name, cwd: p.workspace.cwd || ws?.cwd || "" };
      if (!where.cwd) return this.finish(key, fail("NoFolder", `workspace ${where.name} is not known now; nothing was started`), null);
      // A new topic from a card or a topic: the new pane makes its file, titled and linked, before it becomes the agent.
      // A new thread on a topic no agent is on (`join`): the new pane joins that topic's file instead.
      const join = p.topic?.join;
      const on = join ? this.queue().topicAt(TOPIC + join)?.lead : null;
      if (on) return this.finish(key, fail("HasAgent", `${on.title || "a session"} is on that topic now; nothing was started. Ctrl+D closes this proposal`), null);
      // The topic a thread joins is still there; one the dispatcher proposed is not closed since either.
      const changed = join ? this.topicChanged(join, said?.model ? said.at : undefined) : null;
      if (changed) return this.finish(key, fail("TopicChanged", `${changed}; nothing was started. Ctrl+D closes this proposal`), null);
      // A new topic from a card whose session had no topic file when it was proposed: the link names the topic the card
      // files to now, made at your key if need be (as /new makes it when it proposes).
      let from = p.topic?.from ?? {};
      if (p.topic && !join && from.card && !from.topic) {
        const source = this.d.cards.find(from.card)?.card;
        const id = source && (topicForCard(source, this.topicStore.all()).topic?.id ??
          (source.from ? this.topicStore.filingId(source.from, new Date(this.now())) : undefined));
        if (id) from = { ...from, topic: id };
      }
      const topic = p.topic ? { title: p.topic.title, from, workspace: { id: where.id, name: where.name }, cwd: where.cwd, preset, ...(join && { join }) } : undefined;
      // One offer starts one topic: a proposal made for an offer that has started since (or is starting) starts nothing.
      const offerCard = p.topic?.offer ? p.topic.from.card : undefined;
      if (offerCard) {
        const started = this.d.cards.find(offerCard)?.card.offer?.started;
        if (started || this.offersStarting.has(offerCard))
          return this.finish(key, fail("OfferStarted", `that offer was started already${started ? `, as "${cleanTitle(started.title)}"` : ""}; nothing was started. Ctrl+D closes this proposal`), null);
        this.offersStarting.add(offerCard);
      }
      if (join) {
        if (this.startingOn(join)) {
          if (offerCard) this.offersStarting.delete(offerCard);
          return this.finish(key, fail("JustStarted", "a thread was started on that topic a moment ago; nothing was started. Ctrl+D closes this proposal"), null);
        }
        this.continuing.set(join, this.now());
      }
      let outcome: Outcome;
      try {
        outcome = await startNewThread(this.d.corgi, where, withPictures(p.text, pictures), preset, { exe: this.d.exe, outbox: this.d.outbox }, topic);
      } catch (err) {
        outcome = fail("StartFailed", String((err as Error).message), true);
      } finally {
        if (offerCard) this.offersStarting.delete(offerCard);
      }
      // Wherever the source card is by now; nothing else on it changes. A card an older tab rewrote without its offer has none to mark.
      if (outcome.ok && offerCard && topic) this.d.cards.startOffer(offerCard, topic.title, new Date(this.now()));
      if (!outcome.ok && join) this.continuing.delete(join);
      if (!outcome.ok) return this.finish(key, outcome, null);
      // Older topic proposals may only have your words on the card. A plain thread starts with its text.
      const topicWords = p.topic?.words ?? (said?.model ? lastOwnerWords(card) : null);
      const words = p.topic ? topicWords ?? "" : p.text;
      const tr = startTrace(outcome.reply, words, pictures.length, this.now(), { title: topic?.title ?? "", workspace: where, join });
      if (tr) this.traces.set(tr.thread, tr);
      const what = join ? `a new thread on "${topic!.title}"` : topic ? `the new topic "${topic.title}"` : "a new thread";
      if (join && card.party === "thread") {
        // Your answer to a gone session's card went to the new thread in its brief: it is kept on the card, as an answer that reached it.
        const had = ownerPictures(card);
        this.d.cards.say(id, p.topic?.words ?? "", { reached: true, sentTo: what, pictures: pictures.filter(x => !had.includes(x)) });
      }
      this.d.cards.note(id, `started ${what} in ${where.name} (${where.cwd}) on ${preset.name}: ${preset.model}, effort ${preset.effort}`);
      this.rememberClose(this.d.cards.resolve(id));
      if (join) this.clearContinued(join, p.topic?.words ?? "", pictures);
      this.loadCards();
      const reply = join ? `started a thread on "${topic!.title}" on ${preset.name}`
        : topic ? `started the topic "${topic.title}" on ${preset.name}` : `started a thread in ${where.name} on ${preset.name}`;
      return this.finish(key, { ok: true, reply }, this.nextAfter(null));
    }
    // reopen: the words go to the resolved card's thread, and the card opens again with them on it.
    const found = this.d.cards.find(p.card);
    if (!found || found.where === "withdrawn") return this.finish(key, fail("NotFound", "that card is gone; nothing was sent"), null);
    const t = threadFor(found.card, this.threads);
    if (!t) return this.finish(key, fail("Gone", `the thread that asked "${found.card.question}" is gone; nothing was sent`), null);
    const outcome = await this.deliverTo(t, cardMessage(found.card, p.text, { wantsReply: true, pictures }));
    if (!outcome.ok) return this.finish(key, outcome, null);
    const reopened = this.reopenFor(t);
    this.d.cards.reopen(p.card);
    this.d.cards.say(p.card, p.text, { wantsReply: true, reached: true, sentTo: threadLabel(t), pictures });
    if (this.traces.get(t.key)?.start) this.traceSend(t, p.text, pictures.length);
    this.d.cards.note(id, `reopened "${found.card.question}" and sent your words to ${t.title || t.key}`);
    this.rememberClose(this.d.cards.resolve(id));
    this.loadCards();
    this.finish(key, { ok: true, reply: `reopened the card and sent it to ${t.title || t.key}${reopened}` }, CARD + p.card);
  }

  /** Why a proposal that names a topic no longer holds, or null: the topic is gone, it was closed after `since` (when
   * given), or the thread `t` is no longer on it. Reads the topic files now. */
  private topicChanged(id: string, since?: string, t?: Thread): string | null {
    const topic = this.topicStore.get(id);
    if (!topic) return "that topic is gone";
    const title = `"${cleanTitle(topic.title)}"`;
    if (since && topic.closed_at && Date.parse(topic.closed_at) > Date.parse(since)) return `the topic ${title} was closed after this was proposed`;
    if (t && topicForThread(t, this.topicStore.all()).topic?.id !== topic.id) return `${printable(t.title || t.key)} is no longer on the topic ${title}`;
    return null;
  }

  private rememberClose(r: ChangeResult) {
    if (r.ok) this.remember({ cards: [r.card] });
  }

  private remember(c: Closed) {
    this.closes.push(c);
    if (this.closes.length > UNDO_DEPTH) this.closes.shift();
  }

  markSeen() {
    const queue = this.queue();
    const seen = (c: Card) => seenCloses(c) && queue.inView(c);
    // A report that offers a topic you have not taken stays: /seen closes many without opening them, and would bury it.
    const eligible = (c: Card) => seen(c) && !untakenOffer(c);
    const closed: Card[] = [];
    const open = this.d.cards.open();
    for (const c of open.filter(eligible)) {
      const r = this.d.cards.closeWithNote(c.id, eligible, "marked as seen");
      if (r.ok) closed.push(r.card);
    }
    if (closed.length) this.remember({ cards: closed });
    this.loadCards();
    const left = open.filter(c => seen(c) && untakenOffer(c)).length;
    this.status = `marked ${closed.length} report${closed.length === 1 ? "" : "s"} as seen`
      + (left ? ` · left ${left} that offer${left === 1 ? "s" : ""} a new topic you have not taken: open ${left === 1 ? "it" : "each"}, Ctrl+T takes the offer, Enter closes it` : "");
  }

  /** Undoes the last close not undone yet: a card, a /seen batch, or a topic. */
  undoClose() {
    const last = this.closes.pop();
    if (!last) {
      this.status = "nothing to reopen";
      return;
    }
    if ("topic" in last) {
      const current = this.topicStore.get(last.topic);
      if (!current || current.closed_at !== last.closed_at) {
        // It came back by itself, or was closed again since.
        this.status = `the topic "${last.title}" is ${current && !current.closed_at ? "open already" : "not as you closed it any more"}; nothing changed`;
        return;
      }
      try {
        this.topicStore.reopen(last.topic, new Date(this.now()));
      } catch (e) {
        this.closes.push(last);
        this.status = `could not reopen the topic: ${(e as Error).message}; try /reopen again`;
        return;
      }
      this.loadCards();
      this.status = `reopened the topic "${last.title}"`;
      return;
    }
    let count = 0, sent = false;
    const busy: Card[] = [];
    for (const c of last.cards) {
      const r = this.d.cards.reopen(c.id, new Date(this.now()), c.resolved_at);
      if (r.ok) {
        count++;
        if (c.messages.some(m => m.reached)) sent = true;
      } else if (r.why === "busy") busy.push(c);
    }
    if (busy.length) this.closes.push({ cards: busy });
    this.loadCards();
    this.status = `reopened ${count} card${count === 1 ? "" : "s"}` + (sent ? " · your answer stays sent" : "")
      + (busy.length ? " · some cards are busy, try /reopen again" : "");
  }

  private filterTargets(queue: Queue): FilterTarget[] {
    const keyOf = queue.keyOf;
    const workspaces = new Map(this.workspaces().map(w => [w.id, w.name]));
    const threads = new Map(queue.topicNames().map(t => {
      const key = t.lead ? topicForThread(t.lead, this.topics).key : t.row;
      return [key, cleanTitle(t.title)];
    }));
    for (const t of this.threads) workspaces.set(t.workspace.id, t.workspace.name);
    for (const c of this.cards) {
      const ws = c.from?.workspace;
      if (ws && !workspaces.has(ws.id)) workspaces.set(ws.id, ws.name);
      const key = keyOf(c);
      if (key && c.from?.title && !threads.has(key)) threads.set(key, cleanTitle(c.from.title));
    }
    const targets: FilterTarget[] = [
      ...Array.from(workspaces, ([workspace, name]) => ({ name, view: { workspace } })),
      ...Array.from(threads, ([thread, name]) => ({ name, view: { thread } })),
    ];
    // A name that is one of /filter's own words gets its key added, so the word keeps its meaning.
    const counts = new Map<string, number>([["off", 1], ["all", 1], ["topic", 1], ["thread", 1]]);
    for (const { name } of targets) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
    for (const target of targets) {
      if (counts.get(target.name.toLowerCase())! > 1) {
        const v = target.view;
        target.name += "workspace" in v ? ` (workspace ${v.workspace})` : ` (${v.thread})`;
      }
    }
    return targets;
  }

  proposeThread(args: string, w: World) {
    const { words, preset } = newThreadArgs(args, this.presets);
    if (!words.trim()) throw Error("use /new [PRESET] WORDS");
    const s = this.screen;
    const id = "workspace" in s.view ? s.view.workspace : s.focusedWorkspace(w)
      ?? this.list?.panes.find(p => p.id === this.d.ownPane)?.workspace;
    const ws = this.workspaces().find(ws => ws.id === id);
    if (!ws?.cwd) throw Error("choose a workspace with /filter before starting a thread");
    const at = new Date(this.now()).toISOString();
    const proposal: StoredProposal = { kind: "new_thread", workspace: ws.id, workspace_name: ws.name, cwd: ws.cwd,
      preset, text: words, verbatim: true, reason: "" };
    const card = this.fileOwnerCard(words, s.bottomPictures, [{ at, from: "dispatcher", text: "", proposals: [proposal] }]);
    s.bottomPictures = [];
    this.loadCards();
    s.openCard(card.id);
  }

  /** `/new [PRESET] [WORDS]` typed in a card or an open topic (`source`): a new card of yours with one proposal to start
   * a new topic from it, briefed by Whistle, in the source's workspace and folder, opened at once. Nothing is sent
   * to the source's agent, its card is not changed, and nothing starts before Enter on the proposal. */
  private spawnTopic(source: string, args: string, pictures: string[], o: { offer?: boolean; plain?: boolean } = {}) {
    const s = this.screen;
    const back = s.focus;
    const say = (why: string) => {
      s.ui(source).note = why + "; nothing was started";
      this.draw();
    };
    if (s.openKey !== source) return;
    // Ctrl+T gives your words alone; `/new` may name a preset first.
    const { words, preset } = o.plain ? { words: args, preset: defaultPreset(this.presets) } : newThreadArgs(args, this.presets);
    const now = new Date(this.now());
    const q = this.queue();
    // It starts in the source session's workspace and folder: without them, nothing is made.
    const where = (a: Asker) => (a.workspace && a.cwd ? null : "its session has no workspace or folder that Whistle knows");
    let session: Asker, title: string, brief: string, place: string;
    let from: { topic?: string; card?: string };
    let offered = false;
    if (source.startsWith(CARD)) {
      const id = source.slice(CARD.length);
      // Read again: whether its offer was started is the file's to say.
      const card = this.d.cards.get(id) ?? this.cards.find(c => c.id === id);
      if (!card?.from) return say("that card is no longer open");
      // An offer not started yet is what `/new` and Ctrl+T take here; once it is started, `/new` is a plain new topic from the card.
      const offer = card.origin === "agent" ? untakenOffer(card) : null;
      if (o.offer && !offer) return say(card.offer?.started ? `its offered topic was started already, as "${cleanTitle(card.offer.started.title)}"` : "this card offers no new topic");
      const live = this.list ? threadFor(card, this.threads) : null;
      session = live ? { ...askerOf(live), cwd: live.cwd || card.from.cwd, workspace: askerOf(live).workspace ?? card.from.workspace } : card.from;
      const missing = where(session);
      if (missing) return say(missing);
      const content = q.topicAt(q.topicKeyOf(card));
      // The source's topic is named in the link; a session with no topic file gets one first.
      const topicId = content?.topic?.id ?? this.topicStore.filingId(card.from, now);
      const topicName = content?.title || card.from.title || "";
      from = { ...(topicId && { topic: topicId }), card: card.id };
      title = offer ? spawnTitle("", offer.title) : spawnTitle(words, cardFirstLine(card));
      brief = cardBrief(card, { topic: { title: topicName, id: topicId }, session, words }, offer ?? undefined);
      place = cardFirstLine(card);
      offered = !!offer;
    } else {
      const content = q.topicAt(source);
      const lead = content?.lead;
      if (!content || !lead) return say("no session is on this topic");
      session = askerOf(lead);
      const missing = where(session);
      if (missing) return say(missing);
      const topicId = content.topic?.id ?? this.topicStore.filingId(session, now);
      from = topicId ? { topic: topicId } : {};
      const read = this.threadMessage?.focus === s.focus ? this.threadMessage.message : null;
      title = spawnTitle(words, "from " + content.title);
      brief = topicBrief({ topic: { title: content.title, id: topicId }, session, words }, read ? read.text : null, this.summary(lead)?.about ?? null);
      place = content.title;
    }
    const ws = session.workspace!;
    const proposal: StoredProposal = { kind: "new_thread", workspace: ws.id, workspace_name: ws.name, cwd: session.cwd,
      preset, text: brief, verbatim: true, reason: "", topic: { title, from, words, ...(offered && { offer: true as const }) } };
    const question = (offered ? `the offered topic "${title}", from "${cleanTitle(place)}"` : `new topic from "${cleanTitle(place)}"`) + (words.trim() ? `: ${words}` : "");
    let card: Card;
    try {
      card = this.fileOwnerCard(question, pictures, [{ at: now.toISOString(), from: "dispatcher", text: "", proposals: [proposal] }]);
    } catch (e) {
      return say(`could not file the proposal: ${(e as Error).message}`);
    }
    const u = s.ui(source);
    u.editor.clear();
    u.pictures = [];
    u.note = "";
    this.loadCards();
    s.openProposal(card.id, back);
    this.draw();
  }

  /** CONTINUE: Enter in a topic no agent is on (`source`, its key), or your answer on a card whose session is gone in
   * such a topic (`source`, the card's key): one proposal to start a new thread on the topic, briefed by Whistle, with
   * no model call. From the topic it is a new card of yours, opened at once (Esc goes back to the topic, whose input
   * keeps your words until the thread starts); from a card it is put on that card, whose input is then cleared. It
   * starts in the folder and workspace of the topic's last session, on that session's preset when the file has one.
   * Nothing starts before Enter on it, and the topic's file is not changed; a topic that has no file gets one first,
   * as `/new` makes one for its source. */
  private continueTopic(source: string, words: string, pictures: string[]) {
    const s = this.screen;
    if (s.openKey !== source) return;
    const u = s.ui(source);
    const say = (why: string) => {
      u.note = why + "; nothing was started";
      this.draw();
    };
    if (!this.list) return say("the sessions are not known yet");
    const now = new Date(this.now());
    const q = this.queue();
    let card: Card | null = null;
    if (source.startsWith(CARD)) {
      // Read again: it may have been answered, handed on or closed since.
      card = this.d.cards.get(source.slice(CARD.length));
      if (!card?.from || card.party !== "thread") return say("that card is no longer one whose session is gone");
      if (threadFor(card, this.threads)) return say("its session is running again: Enter sends your answer to it");
    }
    const content = q.topicAt(card ? q.topicKeyOf(card) : source);
    if (!content) return say("that topic is no longer listed");
    if (content.lead) return say(`${content.lead.title || "a session"} is on this topic now: Enter sends your words to it`);
    // The topic's file: one that has none (a gone session's cards, placed by who asked) gets one first.
    let topic = content.topic;
    if (!topic) {
      const asker = card?.from ?? this.askerOfTopic(content);
      const id = asker ? this.topicStore.filingId(asker, now) : undefined;
      topic = (id && this.topicStore.get(id)) || undefined;
      if (!topic) return say("this topic's file could not be made");
    }
    if (content.starting || this.startingOn(topic.id)) return say("a thread was started on this topic a moment ago, and it shows here once it is running");
    // The session before it: the latest to join that has a workspace and a folder Whistle knows.
    const last = topic.sessions.findLast(x => x.workspace && x.cwd);
    if (!last?.workspace) return say("no session of this topic has a workspace or folder that Whistle knows");
    const preset = this.presetLike(last.preset);
    const title = cleanTitle(content.title) || topic.title;
    const about = last.provider && last.session ? this.d.summaries.get(`${last.provider}:${last.session}`)?.about ?? null : null;
    const brief = continueBrief({
      topic: { title, id: topic.id }, about, cwd: last.cwd, sessions: topic.sessions, words, ...(card && { card }),
      others: content.cards.filter(c => c.id !== card?.id),
    });
    const proposal: StoredProposal = { kind: "new_thread", workspace: last.workspace.id, workspace_name: last.workspace.name, cwd: last.cwd,
      preset, text: brief, verbatim: true, reason: "", topic: { title, from: {}, join: topic.id, words } };
    if (card) {
      // On the card itself, as the dispatcher's proposals are; your answer's pictures go with it.
      const r = this.d.cards.dispatcherSaid(card.id, { text: "", proposals: [{ ...proposal, ...(pictures.length ? { pictures: [...pictures] } : {}) }] }, now);
      if (!r.ok) return say("that card is no longer open");
      u.editor.clear();
      u.pick = null;
      u.pictures = [];
      u.proposal = 0;
      u.presets = new Map();
      u.note = "";
      this.loadCards();
      return this.draw();
    }
    const back = s.focus;
    let filed: Card;
    try {
      filed = this.fileOwnerCard(`a new thread on "${title}"` + (words.trim() ? `: ${words}` : ""), pictures,
        [{ at: now.toISOString(), from: "dispatcher", text: "", proposals: [proposal] }]);
    } catch (e) {
      return say(`could not file the proposal: ${(e as Error).message}`);
    }
    u.note = "";
    this.loadCards();
    s.openProposal(filed.id, back);
    this.draw();
  }

  /** Whether a thread was started on this topic a moment ago and the tab has not seen its session yet. Over once a
   * session is seen on the topic, or after two minutes: a start that never showed must not lock the topic. */
  private startingOn(topicId: string): boolean {
    for (const [id, at] of this.continuing) {
      if (id !== topicId && resolveTopic(id, this.topics)?.id !== topicId) continue;
      if (!this.leads.has(topicId) && this.now() - at < CONTINUE_GUARD_MS) return true;
      this.continuing.delete(id);
    }
    return false;
  }

  /** The preset a session was started on, as the presets list has it now; the default when none is known. */
  private presetLike(p?: Preset): Preset {
    if (!p) return defaultPreset(this.presets);
    return this.presets.presets.find(x => x.agent === p.agent && x.model === p.model && x.effort === p.effort) ?? p;
  }

  /** A thread on a topic no agent was on has started: the words you wrote there went in its brief, so the topic's input
   * is cleared of them, when it still holds just those words. */
  private clearContinued(topicId: string, words: string, pictures: string[]) {
    const key = TOPIC + (resolveTopic(topicId, this.topics)?.id ?? topicId);
    if (!this.screen.hasUi(key)) return;
    const u = this.screen.ui(key);
    if (u.mode.kind !== "edit" || u.editor.text !== words) return;
    u.editor.clear();
    u.pictures = u.pictures.filter(x => !pictures.includes(x));
  }

  chooseModel(args: string) {
    const current = this.modelOverride ?? this.presets.dispatcher;
    if (args.trim()) this.modelOverride = dispatcherChoice(args, current);
    const m = this.modelOverride ?? current;
    this.status = `dispatcher: ${m.model} · ${m.effort}` + (args.trim() ? "" : " · " + Object.keys(CLAUDE_MODELS).join(", "));
  }

  editPresets() {
    const path = presetsPath();
    if (!existsSync(path)) initPresets(path);
    const editor = process.env.VISUAL?.trim() || process.env.EDITOR?.trim();
    let note = path;
    if (editor) {
      if (this.d.stdin.isTTY) this.d.stdin.pause();
      this.leaveTerminal();
      try {
        // The editor setting may include flags. Pass the filename as a separate shell argument.
        const result = spawnSync("/bin/sh", ["-c", 'exec ' + editor + ' "$1"', "whistle-editor", path], { stdio: "inherit" });
        note = result.status === 0 ? "" : "editor failed: " + (result.error?.message ?? result.signal ?? result.status);
      } finally {
        this.enterTerminal();
        if (this.d.stdin.isTTY) this.d.stdin.resume();
      }
    }
    const loaded = loadPresets(path);
    this.presets = loaded.presets;
    this.presetsError = loaded.error ? "presets: " + loaded.error + " · using the built-in list" : null;
    this.status = note || (loaded.error ? "" : "presets reloaded");
  }

  restart() {
    // Let a delivery the user already confirmed record its result before replacing the process.
    if (this.screen.anySending()) {
      this.restartAfterSend = true;
      this.status = "finishing your send before restarting";
      return;
    }
    const exec = this.d.exec ?? process.execve;
    if (!exec) throw Error("this runtime cannot restart Whistle");
    try {
      restartTab(this.d.cards.dir, this.screen.restartDrafts(), () => this.stop(), exec);
    } catch (e) {
      if (this.closed) this.start();
      throw Error("could not restart Whistle: " + (e as Error).message);
    }
  }

  private close(id: string) {
    const card = this.cards.find(c => c.id === id);
    const r = this.d.cards.closeWithNote(id, c => closable(c, !this.list || !!threadFor(c, this.threads)), "closed by you; nothing was sent");
    this.rememberClose(r);
    this.loadCards();
    if (!r.ok) {
      this.status = r.why === "open" ? "this card now waits for an answer" : "could not close that card";
      return this.draw();
    }
    const next = this.screen.openKey === CARD + id ? this.nextAfter(card ?? null) : null;
    this.screen.dropUi(CARD + id);
    if (this.screen.openKey === CARD + id || this.screen.focus.kind === "list") {
      if (next) this.screen.open(next);
      else this.screen.select(null);
    }
    this.status = "closed";
    this.draw();
  }

  /** Who a topic with no file stands for: its live session, else the session that filed its cards. */
  private askerOfTopic(content: NonNullable<ReturnType<Queue["topicAt"]>>) {
    return content.lead ? askerOf(content.lead) : content.cards.find(c => c.from && c.party !== "dispatcher")?.from ?? null;
  }

  private topicRef(content: TopicContent): TopicRef {
    if (content.topic) return content.topic.id;
    const asker = this.askerOfTopic(content);
    if (!asker) throw Error("that topic is no longer listed");
    return { asker, title: content.title };
  }

  private namedTopic(name: string, command: GroupCommand, q: Queue): TopicContent {
    const id = name.trim();
    if (!id) throw Error("type a topic title or id");
    const topic = resolveTopic(id, this.topics);
    if (topic) {
      if (command === "merge" && topic.id !== id) throw Error("that topic has already been merged");
      return q.topicAt(TOPIC + topic.id)!;
    }
    const needle = id.toLowerCase();
    const names = q.topicNames(true).map(t => ({ row: t.row, title: cleanTitle(t.title) }));
    for (const match of [(s: string) => s === needle, (s: string) => s.startsWith(needle), (s: string) => s.includes(needle)]) {
      const hits = names.filter(t => match(t.title.toLowerCase()));
      if (hits.length === 1) return q.topicAt(hits[0].row)!;
      if (hits.length) throw Error("several topics match: " + hits.map(t => `"${t.title}"`).join(", "));
    }
    throw Error(`no topic matches "${printable(id)}"`);
  }

  regroup(command: GroupCommand, args: string) {
    const screen = this.screen;
    const key = screen.focus.key;
    const ui = screen.openKey ? screen.ui(screen.openKey) : null;
    const editor = ui?.editor ?? screen.bottom;
    const pending = screen.pendingMerge;
    screen.pendingMerge = null;
    const say = (text: string) => {
      if (ui) ui.note = text;
      this.status = text;
      this.draw();
    };
    const now = new Date(this.now());
    const q = this.queue();
    try {
      if (command === "move") {
        const cardId = key?.startsWith(CARD) ? key.slice(CARD.length) : key?.startsWith("shipped:") ? key.slice(8) : null;
        if (!cardId) throw Error("select an open card to move");
        const card = this.d.cards.get(cardId);
        if (!card) throw Error("only an open card can be moved");
        if (card.party === "dispatcher") throw Error("a card of yours to the dispatcher cannot be moved");
        const target = this.namedTopic(args, command, q);
        const result = this.d.cards.move(cardId, current => {
          const source = q.topicAt(q.topicKeyOf(current));
          if (source?.key === target.key) throw Error("this card is already on that topic");
          const into = this.topicStore.moveTarget(this.topicRef(target), now);
          return { id: into.id, from: cleanTitle(source?.title ?? current.from?.title ?? "its previous topic") };
        }, now);
        if (!result.ok) throw Error(`the card could not be moved (${result.why})`);
        editor.clear();
        this.reloadGrouping();
        return say(`moved the card to "${cleanTitle(target.title)}"`);
      }
      // On a card, open or selected, the topic to merge is the card's.
      const onCard = key?.startsWith(CARD) ? this.cards.find(c => CARD + c.id === key) : undefined;
      const source = key && q.topicAt(onCard ? q.topicKeyOf(onCard) : key);
      if (!source) throw Error("select a topic, a session row or one of its cards to merge");
      if (key.startsWith(TOPIC) && !key.startsWith("topic:~") && key !== source.key)
        throw Error("the source topic has already been merged");
      const target = this.namedTopic(args, command, q);
      if (source.key === target.key) throw Error("a topic cannot merge into itself");
      const from = this.topicRef(source), into = this.topicRef(target);
      if (!pending || pending.editor !== editor || pending.text !== editor.text ||
          pending.source !== source.key || pending.target !== target.key) {
        const sessions = source.topic?.sessions.length ?? 1;
        const cards = source.cards.length + this.d.cards.archived().filter(c => q.topicKeyOf(c) === source.key).length;
        screen.pendingMerge = { source: source.key, target: target.key, editor, text: editor.text };
        return say(`Enter again merges "${cleanTitle(source.title)}" into "${cleanTitle(target.title)}": ${sessions} session${sessions === 1 ? "" : "s"} and ${cards} card${cards === 1 ? "" : "s"} go there`);
      }
      this.topicStore.merge(from, into, now);
      editor.clear();
      this.reloadGrouping();
      return say(`merged "${cleanTitle(source.title)}" into "${cleanTitle(target.title)}"`);
    } catch (err) {
      say((err as Error).message);
    }
  }

  /** Ctrl+N's title, typed: it is yours from then on. A session with no topic file gets one. Nothing is sent. */
  private renameTopic(key: string, title: string) {
    const content = this.queue().topicAt(key);
    const asker = content && !content.topic ? this.askerOfTopic(content) : null;
    if (!content || (!content.topic && !asker)) {
      this.status = "that topic is no longer listed; its name is as it was";
      return this.draw();
    }
    try {
      if (content.topic) this.topicStore.rename(content.topic.id, title);
      else this.topicStore.renameFor(asker!, title, new Date(this.now()));
    } catch (e) {
      this.status = `could not name the topic: ${(e as Error).message}; its name is as it was`;
      return this.draw();
    }
    this.loadCards();
    this.status = `named the topic "${title}"`;
    this.draw();
  }

  /** Ctrl+D on a topic: it leaves the list until it has something new. Nothing is sent, and no card changes. */
  private closeTopic(key: string) {
    const q = this.queue();
    const content = q.topicAt(key);
    const asker = content && !content.topic ? this.askerOfTopic(content) : null;
    if (!content || (!content.topic && !asker)) {
      this.status = "that topic is no longer listed; nothing was closed";
      return this.draw();
    }
    if (!this.list) {
      this.status = "the threads are not known yet; nothing was closed";
      return this.draw();
    }
    if (content.topic?.closed_at) {
      // Its header still shows for an open card: there is nothing to close again, and nothing for /reopen to undo twice.
      this.status = `"${content.title}" is closed already · /reopen or something new brings it back`;
      return this.draw();
    }
    const now = new Date(this.now());
    let topic: Topic;
    try {
      topic = content.topic
        ? this.topicStore.close(content.topic.id, this.threads, now)
        : this.topicStore.closeFor(asker!, content.title, this.threads, now);
    } catch (e) {
      const why = (e as Error).message;
      this.status = why === WAITING_ON_YOU
        ? "not closed: a session waits on your answer in this topic; answer it first"
        : `could not close the topic: ${why}`;
      return this.draw();
    }
    this.remember({ topic: topic.id, closed_at: topic.closed_at!, title: content.title });
    // The selected row may leave the list: the row that takes its place is selected.
    const s = this.screen;
    const sel = s.focus.kind === "list" ? s.focus.key : null;
    const at = sel ? q.order.indexOf(sel) : -1;
    const inside = s.focus.kind === "topic" && q.topicAt(s.focus.key)?.key === content.key;
    this.loadCards();
    if (inside) s.select(null);
    else if (sel && s.focus.kind === "list" && s.focus.key === null && at >= 0) {
      const order = this.world().queue.order;
      s.select(order[Math.min(at, order.length - 1)] ?? null);
    }
    this.status = `closed "${content.title}" · it comes back when there is something new · /reopen undoes it`;
    this.draw();
  }

  /** The owner objects to a shipped pick: it becomes a normal card, opened, for the objection to be written and sent. */
  private object(id: string) {
    const c = this.d.cards.update(id, x => ({ ...x, ships_unless: false, objected_at: new Date(this.now()).toISOString() }));
    this.loadCards();
    if (!c) {
      this.status = "that card is no longer open";
      return this.draw();
    }
    if (this.screen.openKey !== CARD + id) this.screen.openCard(id);
    this.screen.ui(CARD + id).note = "write what you want instead; Enter sends it as an objection";
    this.draw();
  }

  /** A click on a picture: Corgi's image view shows it. */
  private async openPicture(path: string) {
    let r: Outcome;
    try {
      r = await openImage(this.d.corgi, path, this.d.ownPane);
    } catch (e) {
      r = fail("OpenFailed", String((e as Error).message));
    }
    this.status = r.ok ? r.reply : `could not open the picture: ${r.message}`;
    this.draw();
  }

  private async goto(key: string) {
    const t = this.threads.find(x => x.key === key);
    if (!t) {
      this.status = "that thread is gone";
      return this.draw();
    }
    let r: Outcome;
    try {
      r = await goTo(this.d.corgi, t, this.d.ownPane);
    } catch (e) {
      r = fail("FocusFailed", String((e as Error).message));
    }
    this.status = r.ok ? r.reply : r.message;
    this.draw();
  }
}

/** The daily count, for the status line. */
export function countLine(c: DailyCount, now: number): string {
  const oldest = c.oldest !== null ? `, oldest ${ago(now - c.oldest)}` : "";
  return `today ${c.filed} in · ${c.closed} closed · ${c.open} open${oldest}`;
}
