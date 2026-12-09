//! What a thread is doing with words you sent it. A card kept open on its
//! thread shows the thread's live state; a send that closed its card leaves a
//! "sent" trace in the list until the thread has finished with the words. Pure
//! functions of the threads, the cards and the clock; the traces live in `App`'s
//! memory only, so a restart forgets them.
import { threadFor, type Card } from "./cards";
import { ago, type Thread } from "./threads";

/** How long a trace waits for its thread to be seen working before it goes. */
export const TRACE_UNSTARTED_MS = 60_000;

export interface Trace {
  /** The thread's key. */
  thread: string;
  /** The words sent (may be empty when only pictures went). */
  words: string;
  pictures: number;
  /** When they were sent, ms on the app's clock. */
  at: number;
  /** The thread was seen working since the send. */
  seen: boolean;
  /** The thread's cards that were already your turn at the send, with their message counts. */
  owed: Map<string, number>;
}

/** A thread's state as it bears on words you sent it. `spin`: it is working on them. */
export interface LiveState {
  label: string;
  spin: boolean;
  tone: "working" | "quiet" | "warn";
}

/** The live state of `t` since words reached it at `at`. */
export function liveState(t: Thread | null, at: number, seenWorking: boolean, now: number): LiveState {
  if (!t) return { label: "thread gone", spin: false, tone: "warn" };
  if (t.needsInput) return { label: "needs input", spin: false, tone: "warn" };
  if (!t.dormant && t.status === "working") return { label: `working ${ago(now - at)}`, spin: true, tone: "working" };
  if (!t.dormant && t.status === "blocked") return { label: "blocked", spin: false, tone: "warn" };
  if (seenWorking) return { label: "stopped", spin: false, tone: "quiet" };
  return { label: "not started yet", spin: false, tone: "quiet" };
}

/** A new trace for words sent to `thread`, noting which of its cards were already your turn. */
export function newTrace(thread: Thread, words: string, pictures: number, at: number, cards: Card[], threads: Thread[]): Trace {
  const owed = new Map<string, number>();
  for (const c of cards) if (c.turn === "owner" && threadFor(c, threads)?.key === thread.key) owed.set(c.id, c.messages.length);
  return { thread: thread.key, words, pictures, at, seen: false, owed };
}

/** Whether a trace is over: a card of its thread became your turn since the send; the thread stopped
 * working after being seen working; it is gone; or it was never seen working within a minute. */
export function traceOver(tr: Trace, threads: Thread[], cards: Card[], now: number): boolean {
  const t = threads.find(x => x.key === tr.thread);
  if (!t) return true;
  const working = !t.dormant && t.status === "working";
  if (tr.seen && !working) return true;
  if (!tr.seen && !working && now - tr.at > TRACE_UNSTARTED_MS) return true;
  for (const c of cards) {
    if (c.turn !== "owner" || c.ships_unless || threadFor(c, threads)?.key !== tr.thread) continue;
    const was = tr.owed.get(c.id);
    if (was === undefined || c.messages.length > was) return true;
  }
  return false;
}

/** The first line of the words, or what the pictures were, for the trace's line. */
export function traceWords(tr: Pick<Trace, "words" | "pictures">): string {
  const first = tr.words.split("\n").find(l => l.trim())?.trim() ?? "";
  if (first) return first;
  return tr.pictures === 1 ? "a picture" : tr.pictures ? `${tr.pictures} pictures` : "";
}
