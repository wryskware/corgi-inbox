//! When a card waits on its thread's reply and the thread ends its turn
//! without one, the card comes back to the owner with a note. Whether that has
//! happened is decided here, from the card and what is known of the thread.
import type { Card } from "./cards";
import type { Thread } from "./threads";

/** The owner's last message to the thread, if it reached it: when it was sent, in ms. */
export function lastReachedSend(card: Card): number | null {
  for (let i = card.messages.length - 1; i >= 0; i--) {
    const m = card.messages[i];
    if (m.from === "agent") return null; // the thread answered after it
    if (m.from === "owner") {
      if (!m.reached) return null;
      const t = Date.parse(m.at);
      return Number.isFinite(t) ? t : null;
    }
  }
  return null;
}

/** A thread that has ended its turn: not working, not held up on a prompt or a
 * block. An idle, finished, unread or asleep thread has ended it. */
export function restingNow(t: Pick<Thread, "status" | "needsInput" | "dormant">): boolean {
  if (t.needsInput) return false;
  if (t.dormant) return true;
  return t.status !== "working" && t.status !== "blocked";
}

/** Whether `thread` ended its turn after the owner's message on `card` reached
 * it, with no reply on the card since. The turn counts as ended after the
 * send when the thread rests now and either Corgi's own state-change time is
 * after the send, or this program saw it working after the send
 * (`lastWorkingAt`, ms). A thread seen resting with neither is taken to not
 * have picked the message up yet. */
export function endedTurnWithoutReply(card: Card, thread: Thread | null, lastWorkingAt: number | null): boolean {
  if (!thread || card.party !== "thread" || card.turn !== "agent" || card.resolved_at || card.withdrawn_at) return false;
  const sent = lastReachedSend(card);
  if (sent === null) return false;
  if (!restingNow(thread)) return false;
  const changedAfter = thread.changedAt !== null && thread.changedAt > sent;
  const workedAfter = lastWorkingAt !== null && lastWorkingAt > sent;
  return changedAfter || workedAfter;
}

/** The note a card gets when that happens. */
export function noReplyNote(summaryLine: string | null): string {
  const line = summaryLine?.trim();
  return `the thread ended its turn without replying here${line ? `. Its last message: ${line}` : ""}`;
}
