//! Live threads: Corgi's watch rows joined with `corgi list` for the session,
//! transcript and folder. Which ones wait on the owner, and in what order.
import type { ListSnapshot, WatchSummary } from "./corgi";

export interface Thread {
  /** `pane:N` or `headless:N`: what `corgi message` and focus take. */
  key: string;
  pane: number | null;
  headless: number | null;
  title: string;
  provider: string | null;
  section: string;
  needsInput: boolean;
  unread: boolean;
  status: string;
  detail: string;
  workspace: { id: number; name: string };
  /** From `corgi list`, when it has them. */
  session: string | null;
  transcript: string | null;
  cwd: string | null;
  dormant: boolean;
  /** When Corgi last changed the agent's state, in ms. */
  changedAt: number | null;
}

/** `provider:session`, the key a summary is stored under. */
export function summaryKey(t: Thread): string | null {
  return t.provider && t.session ? `${t.provider}:${t.session}` : null;
}

/** Corgi reports it waiting: a prompt (`needs_input`), a finished turn not
 * yet seen (`ready`), or unread output. Mirrors Corgi; no read flags here. */
export function isWaiting(t: Pick<Thread, "needsInput" | "section" | "unread">): boolean {
  return t.needsInput || t.section === "ready" || t.unread;
}

/** The threads that wait: `needs_input` first, then the longest waiting. */
export function waitingThreads(threads: Thread[], since: Map<string, number>): Thread[] {
  return threads
    .filter(isWaiting)
    .sort((a, b) => {
      if (a.needsInput !== b.needsInput) return a.needsInput ? -1 : 1;
      const sa = since.get(a.key) ?? Infinity,
        sb = since.get(b.key) ?? Infinity;
      if (sa !== sb) return sa - sb;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
}

/** A thread that is doing something: running a turn, or held up (Corgi's
 * `blocked`). Idle, done, asleep and exited threads are quiet, and the tab
 * folds them into one line. */
export function isActive(t: Pick<Thread, "status" | "dormant">): boolean {
  return !t.dormant && (t.status === "working" || t.status === "blocked");
}

/** Everything that does not wait, in Corgi's order. */
export function otherThreads(threads: Thread[]): Thread[] {
  return threads.filter(t => !isWaiting(t));
}

/** Keeps when each waiting thread began to wait: Corgi's state change time
 * when known, else the first time this program saw it waiting. Threads that
 * stopped waiting drop out. */
export function updateSince(prev: Map<string, number>, threads: Thread[], now: number): Map<string, number> {
  const next = new Map<string, number>();
  for (const t of threads) {
    if (!isWaiting(t)) continue;
    const old = prev.get(t.key) ?? now;
    // Corgi's time may arrive after the thread was first seen (the list lags the watch).
    next.set(t.key, t.changedAt && t.changedAt <= now ? Math.min(old, t.changedAt) : old);
  }
  return next;
}

/** Joins the watch summary with the list snapshot (which may be stale or absent). */
export function mergeThreads(w: WatchSummary, list: ListSnapshot | null): Thread[] {
  const panes = new Map((list?.panes ?? []).map(p => [p.id, p]));
  const headless = new Map((list?.headless ?? []).map(h => [h.id, h]));
  const out: Thread[] = [];
  for (const ws of w.workspaces ?? [])
    for (const a of ws.agents) {
      const p = a.pane !== null ? panes.get(a.pane) : undefined;
      const h = a.headless !== null ? headless.get(a.headless) : undefined;
      const agent = p?.agent ?? h?.agent ?? null;
      const key = a.pane !== null ? `pane:${a.pane}` : `headless:${a.headless}`;
      out.push({
        key,
        pane: a.pane,
        headless: a.headless,
        title: a.title,
        provider: a.provider ?? agent?.provider ?? null,
        section: a.section,
        needsInput: a.needs_input,
        unread: a.unread,
        status: a.status,
        detail: a.detail,
        workspace: { id: ws.id, name: ws.name },
        session: agent?.session || null,
        transcript: agent?.transcript || null,
        cwd: agent?.cwd || p?.cwd || null,
        dormant: !!p?.dormant,
        changedAt: typeof agent?.changed_at === "number" ? Math.floor(agent.changed_at / 1000) : null,
      });
    }
  return out;
}

export type Tag = "approval" | "question" | "blocked" | "done";

/** A waiting row's tag: a Corgi prompt is an approval; otherwise what the
 * summary says it needs, or `done`. */
export function tagFor(t: Thread, needsKind: string | null | undefined): Tag {
  if (t.needsInput) return "approval";
  if (needsKind === "question" || needsKind === "blocked") return needsKind;
  return "done";
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}
