//! Topics outlive the sessions that work on them. Only their title and session
//! membership live here. Filing and sending times come from the cards themselves.
import { printable } from "./tui/text";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { askerOf, awaitsAnswer, CardStore, ID_RE, newId, sameAsker, threadFor, type Asker, type Card } from "./cards";
import { askerKey, askerTitle, YOU_ASKED } from "./order";
import type { Preset } from "./presets";
import type { Thread } from "./threads";

export interface TopicSession extends Asker {
  joined: string;
  /** A fileless source joined directly, so there is no source id for the merge history. */
  joined_by_merge?: true;
  left?: string;
  preset?: Preset;
}

/** Where a topic started from a card or another topic came from. Stored once, in the new topic's file. */
export interface TopicFrom {
  topic?: string;
  card?: string;
}

export interface Topic {
  id: string;
  created: string;
  title: string;
  title_by: "auto" | "owner";
  closed_at?: string;
  reopened_at?: string[];
  merged_into?: string;
  merged_at?: string;
  merged?: { id: string; title: string; at: string }[];
  sessions: TopicSession[];
  from?: TopicFrom;
}

/** A row with no file yet stands for a session. */
export type TopicRef = string | { asker: Asker; title: string };

/** Store lookups follow the link files. A visible snapshot has only the destinations,
 * whose flat history also names every former id. */
export function resolveTopic(id: string | undefined, topics: Topic[] | ((id: string) => Topic | null)): Topic | undefined {
  const seen = new Set<string>();
  while (id && !seen.has(id) && seen.size < 64) {
    seen.add(id);
    const key = id;
    const topic: Topic | null | undefined = typeof topics === "function" ? topics(key)
      : topics.find(t => t.id === key) ?? topics.find(t => t.merged?.some(m => m.id === key));
    if (!topic) return undefined;
    if (!topic.merged_into) return topic;
    id = topic.merged_into;
  }
}

/** A link as stored: kept only when every part of it is a plain id; anything else is no link. */
export function readFrom(v: unknown): TopicFrom | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { topic, card } = v as Record<string, unknown>;
  const id = (x: unknown) => typeof x === "string" && ID_RE.test(x);
  if ((topic !== undefined && !id(topic)) || (card !== undefined && !id(card)) || (topic === undefined && card === undefined)) return null;
  return { ...(topic !== undefined && { topic: topic as string }), ...(card !== undefined && { card: card as string }) };
}

/** Prefer the most recent membership. A card can still belong to a session that left. */
function membership(topics: Topic[], asker: Asker, includeLeft = false) {
  let match: { topic: Topic; session: TopicSession } | undefined;
  for (const topic of topics) {
    if (topic.merged_into) continue;
    for (const session of topic.sessions) {
      if ((!includeLeft && session.left) || !sameAsker(session, asker)) continue;
      if (!match || Date.parse(session.joined) > Date.parse(match.session.joined)) match = { topic, session };
    }
  }
  return match;
}

/** Where a filing by `asker` lands: its open topic first, else a closed one, which the filing reopens. */
function filingMatch(topics: Topic[], asker: Asker) {
  return membership(topics.filter(t => !t.closed_at), asker) ?? membership(topics.filter(t => t.closed_at), asker);
}

/** A stored title is one clean line, whatever a session called itself: `mine` and `show` print it to agents,
 * and a session's own title is the session's text. */
export const cleanTitle = (s: string) => printable(s).replace(/\s+/g, " ").trim();

/** Why a topic cannot be closed now. */
export const WAITING_ON_YOU = "a live thread is waiting for an answer on this topic";

export interface Placement {
  key: string;
  title: string;
  topic?: Topic;
}

function placed(topic: Topic): Placement {
  return { key: `topic:${topic.id}`, title: topic.title, topic };
}

export function topicForThread(thread: Thread, topics: Topic[]): Placement {
  const match = membership(topics, askerOf(thread));
  return match ? placed(match.topic) : { key: thread.key, title: thread.title || thread.key };
}

export function topicForCard(card: Card, topics: Topic[], threads: Thread[] = []): Placement {
  const explicit = resolveTopic(card.topic, topics);
  if (explicit) return placed(explicit);
  if (!card.from || card.party === "dispatcher") return { key: YOU_ASKED, title: "You asked" };
  const match = membership(topics, card.from, true);
  if (match) return placed(match.topic);
  const live = threadFor(card, threads);
  return { key: live?.key ?? askerKey(card.from), title: live?.title || askerTitle(card.from) };
}

/** Latest filing or delivered words win, even after that card closes. With no
 * activity, use the most recently joined live session, then its thread key. */
export function topicLeads(topics: Topic[], threads: Thread[], history: Card[]): Map<string, Thread> {
  const leads = new Map<string, Thread>();
  if (!topics.length) return leads;
  const activity = new Map<string, number>();
  const members = new Map<string, { topic: Topic; session: TopicSession }>();
  for (const thread of threads) {
    const match = membership(topics, askerOf(thread));
    if (match) members.set(thread.key, match);
  }
  // With one member there is no choice to make, and no history to scan.
  const counts = new Map<string, number>();
  for (const { topic } of members.values()) counts.set(topic.id, (counts.get(topic.id) ?? 0) + 1);
  if ([...counts.values()].some(n => n > 1)) {
    for (const c of history) {
      const t = threadFor(c, threads);
      if (!t) continue;
      const member = members.get(t.key);
      if (!member || counts.get(member.topic.id) === 1 || topicForCard(c, topics).topic !== member.topic) continue;
      let last = activity.get(t.key) ?? -Infinity;
      if (c.origin === "agent" && Date.parse(c.created) > last) last = Date.parse(c.created);
      for (const m of c.messages) {
        if (m.from === "owner" && m.reached && Date.parse(m.at) > last) last = Date.parse(m.at);
      }
      activity.set(t.key, last);
    }
  }
  const ranked = threads.filter(t => members.has(t.key)).sort((a, b) =>
    (activity.get(b.key) ?? -Infinity) - (activity.get(a.key) ?? -Infinity)
    || Date.parse(members.get(b.key)!.session.joined) - Date.parse(members.get(a.key)!.session.joined)
    || a.key.localeCompare(b.key));
  for (const t of ranked) {
    const id = members.get(t.key)!.topic.id;
    if (!leads.has(id)) leads.set(id, t);
  }
  return leads;
}

export function topicTitle(topic: Topic, lead?: Thread): string {
  return (topic.title_by === "auto" && lead?.title.trim()) || topic.title;
}

function timestamp(v: unknown): boolean {
  return typeof v === "string" && Number.isFinite(Date.parse(v));
}

function validSession(s: TopicSession): boolean {
  return !!s && timestamp(s.joined) && (s.left === undefined || timestamp(s.left))
    && typeof s.cwd === "string" && [s.title, s.provider, s.session].every(x => x === null || typeof x === "string")
    && [s.pane, s.headless].every(x => x === null || Number.isInteger(x))
    && (s.workspace === null || (!!s.workspace && Number.isInteger(s.workspace.id) && typeof s.workspace.name === "string"));
}

function complete(s: TopicSession, asker: Asker) {
  s.session ??= asker.session;
  s.provider ??= asker.provider;
  s.headless ??= asker.headless;
  s.pane ??= asker.pane;
  s.workspace ??= asker.workspace;
  s.title ||= asker.title;
  s.cwd ||= asker.cwd;
}

function reopen(topic: Topic, now: Date) {
  if (!topic.closed_at) return;
  delete topic.closed_at;
  (topic.reopened_at ??= []).push(now.toISOString());
}

export class TopicStore {
  readonly dir: string;
  constructor(readonly state: string) {
    this.dir = join(state, "topics");
  }

  get(id: string): Topic | null {
    return resolveTopic(id, key => this.read(key)) ?? null;
  }

  private read(id: string): Topic | null {
    if (typeof id !== "string" || !ID_RE.test(id)) return null;
    try {
      const path = join(this.dir, id + ".json");
      if (!statSync(path).isFile()) return null;
      const t = JSON.parse(readFileSync(path, "utf8")) as Topic;
      const valid = t?.id === id && typeof t.title === "string" && timestamp(t.created)
        && (t.title_by === "auto" || t.title_by === "owner")
        && (t.closed_at === undefined || timestamp(t.closed_at))
        && (t.merged_into === undefined || typeof t.merged_into === "string" && ID_RE.test(t.merged_into))
        && (t.merged_at === undefined || timestamp(t.merged_at))
        && (t.merged === undefined || Array.isArray(t.merged) && t.merged.every(m =>
          m && typeof m.id === "string" && ID_RE.test(m.id) && typeof m.title === "string" && timestamp(m.at)))
        && (t.reopened_at === undefined || (Array.isArray(t.reopened_at) && t.reopened_at.every(timestamp)))
        && Array.isArray(t.sessions) && t.sessions.every(validSession);
      if (!valid) return null;
      // A link that is not one is dropped, and the topic stays.
      const { from, ...rest } = t;
      const link = from === undefined ? null : readFrom(from);
      return { ...rest, title: cleanTitle(t.title), ...(link && { from: link }),
        ...(t.merged && { merged: t.merged.map(m => ({ ...m, title: cleanTitle(m.title) })) }) };
    } catch { return null; }
  }

  private list(): Topic[] {
    return readdirSync(this.dir).filter(n => n.endsWith(".json")).flatMap(n => {
      const topic = this.read(n.slice(0, -5));
      return topic && !topic.merged_into ? [topic] : [];
    });
  }

  all(): Topic[] {
    try { return this.list(); } catch { return []; }
  }

  forAsker(asker: Asker): Topic | null {
    return membership(this.all().filter(t => !t.closed_at), asker)?.topic ?? null;
  }

  /** The topic a filing by `asker` would land on (an open one first, else a closed one it would reopen),
   * found as `ensureFor` finds it but without making, changing or locking anything; null when it would make one. */
  filingTopic(asker: Asker): Topic | null {
    return filingMatch(this.all(), asker)?.topic ?? null;
  }

  private locked<T>(work: () => T, waitMs = 1500): T {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, ".lock");
    const end = performance.now() + waitMs;
    let fd: number;
    for (;;) {
      try {
        fd = openSync(path, "wx", 0o600);
        break;
      } catch (e: any) {
        if (e.code !== "EEXIST") throw e;
        const dead = this.dead(path);
        if (dead === null) continue; // gone in the meantime: try at once
        if (dead) this.bury(path);
        const remaining = end - performance.now();
        if (remaining <= 0) throw Error("topic store is busy");
        Bun.sleepSync(Math.min(dead ? 2 : 25, remaining));
      }
    }
    try { return work(); }
    finally {
      try {
        // A paused writer may have outlived its lock.
        if (statSync(path, { throwIfNoEntry: false })?.ino === fstatSync(fd).ino) unlinkSync(path);
      } finally { closeSync(fd); }
    }
  }

  /** Whether the lock is older than 10 seconds, which no change takes; null when it is not there. */
  private dead(path: string): boolean | null {
    const st = statSync(path, { throwIfNoEntry: false });
    return st ? Date.now() - st.mtimeMs > 10_000 : null;
  }

  /** Removes a dead lock. One process at a time may do it, and it looks at the lock again once it is
   * the one: two processes that each check and then remove can otherwise take a live lock away. */
  private bury(path: string) {
    const guard = path + ".takeover";
    let fd: number;
    try {
      fd = openSync(guard, "wx", 0o600);
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      // Someone else is burying it, which takes two calls. A guard left by a crash is cleared after a minute.
      const st = statSync(guard, { throwIfNoEntry: false });
      if (st && Date.now() - st.mtimeMs > 60_000) {
        try { unlinkSync(guard); } catch {}
      }
      return;
    }
    try {
      if (this.dead(path)) unlinkSync(path);
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    } finally {
      closeSync(fd);
      try { unlinkSync(guard); } catch {}
    }
  }

  private write(topic: Topic) {
    const temp = join(this.dir, ".tmp-" + randomUUID());
    try {
      writeFileSync(temp, JSON.stringify(topic, null, 1) + "\n", { mode: 0o600, flag: "wx" });
      renameSync(temp, join(this.dir, topic.id + ".json"));
    } finally { if (existsSync(temp)) unlinkSync(temp); }
    return topic;
  }

  private newTopic(asker: Asker, title: string, now: Date): Topic {
    let id: string;
    do { id = newId(now); } while (existsSync(join(this.dir, id + ".json")));
    const at = now.toISOString();
    return { id, created: at, title: cleanTitle(title) || basename(asker.cwd) || "topic", title_by: "auto", sessions: [{ ...asker, joined: at }] };
  }

  /** Called under the lock. A merge must check the named file itself, even if a reader would follow it. */
  private endpoint(ref: TopicRef, topics: Topic[], now: Date): Topic {
    if (typeof ref !== "string") {
      return filingMatch(topics, ref.asker)?.topic ?? this.newTopic(ref.asker, ref.title, now);
    }
    const t = this.read(ref);
    if (!t) throw Error("that topic is missing");
    if (t.merged_into) throw Error(`"${t.title}" has already been merged`);
    return t;
  }

  merge(source: TopicRef, target: TopicRef, now = new Date()): Topic {
    return this.locked(() => {
      const topics = this.list();
      const into = this.endpoint(target, topics, now);
      const from = typeof source === "string" ? this.endpoint(source, topics, now) : undefined;
      if (into.id === from?.id) throw Error("a topic cannot merge into itself");
      // Between the two renames a crash can leave a still-open file already recorded in a destination.
      // Only finishing that merge is safe: another destination would claim the same cards and sessions.
      if (topics.some(t => from?.merged?.some(m => m.id === t.id) ||
          t.merged?.some(m => m.id === into.id || (t.id !== into.id && m.id === from?.id))))
        throw Error("that topic is already part of another merge");
      const sessions = from?.sessions ?? [];
      if (typeof source !== "string") {
        if (membership([into], source.asker)) throw Error("a topic cannot merge into itself");
        if (filingMatch(topics, source.asker)) throw Error("that session now belongs to a topic; choose it again");
        sessions.push({ ...source.asker, joined: now.toISOString(), joined_by_merge: true });
      }
      const recorded = into.merged?.find(m => m.id === from?.id);
      const at = recorded?.at ?? now.toISOString();
      if (!recorded) {
        for (const s of sessions) {
          if (!into.sessions.some(other => other.joined === s.joined && sameAsker(other, s))) into.sessions.push(s);
        }
        into.sessions.sort((a, b) => Date.parse(a.joined) - Date.parse(b.joined));
        const history = into.merged ??= [];
        for (const entry of from?.merged ?? []) if (!history.some(m => m.id === entry.id)) history.push(entry);
        if (from) history.push({ id: from.id, title: from.title, at });
        // The destination name the owner chose survives a change of lead.
        into.title_by = "owner";
        reopen(into, now);
        this.write(into);
      }
      if (from) this.write({ ...from, merged_into: into.id, merged_at: at, closed_at: at });
      return into;
    });
  }

  /** An open card's claim is held by the caller. Prepare its destination before writing the card. */
  moveTarget(target: TopicRef, now: Date): Topic {
    if (typeof target !== "string") return this.ensureFor(target.asker, target.title, now);
    return this.reopen(target, now);
  }

  ensureFor(asker: Asker, title: string, now = new Date()): Topic {
    return this.locked(() => {
      const topics = this.list();
      const match = filingMatch(topics, asker);
      if (match) {
        const { topic, session } = match;
        const before = JSON.stringify(topic);
        reopen(topic, now);
        complete(session, asker);
        return before === JSON.stringify(topic) ? topic : this.write(topic);
      }
      return this.write(this.newTopic(asker, title, now));
    });
  }

  /** A new topic for a session that starts on it (`launch-new`), linked to where it came from. Always a new file:
   * the session is new. `waitMs` bounds the wait on the lock, so a busy store cannot hold a start up for long. */
  spawn(asker: Asker, title: string, from: TopicFrom = {}, preset?: Preset, now = new Date(), waitMs?: number): Topic {
    return this.locked(() => {
      let id: string;
      do { id = newId(now); } while (existsSync(join(this.dir, id + ".json")));
      const at = now.toISOString();
      const link = readFrom(from);
      return this.write({
        id, created: at, title: cleanTitle(title) || basename(asker.cwd) || "topic", title_by: "auto",
        sessions: [{ ...asker, joined: at, ...(preset && { preset }) }], ...(link && { from: link }),
      });
    }, waitMs);
  }

  /** A topic started from a card is made before its agent has a session id, so it knows its session by the
   * pane alone. The tab gives that session its identity when it first sees it, so that a later session in a
   * reused pane is not taken for it. Nothing else changes: seeing a session is not a filing, and a closed
   * topic stays closed. A session already on a topic by its id is not this pane's new one, and is left alone. */
  identify(id: string, asker: Asker, waitMs?: number): Topic {
    return this.change(id, t => {
      if (!asker.session || asker.pane === null) return;
      if (this.list().some(other => other.sessions.some(s => s.session === asker.session))) return;
      const session = t.sessions.find(s => !s.left && !s.session && s.pane === asker.pane);
      if (session) complete(session, asker);
    }, waitMs);
  }

  /** Filing and handoff are best effort. The caller can always write the card. */
  filingId(asker: Asker, now = new Date()): string | undefined {
    try { return this.ensureFor(asker, asker.title?.trim() || basename(asker.cwd) || asker.cwd, now).id; }
    catch { return undefined; }
  }

  private change(id: string, edit: (topic: Topic) => void, waitMs?: number): Topic {
    return this.locked(() => {
      const topic = this.get(id);
      if (!topic) throw Error("topic is missing");
      const before = JSON.stringify(topic);
      edit(topic);
      return before === JSON.stringify(topic) ? topic : this.write(topic);
    }, waitMs);
  }

  join(id: string, asker: Asker, preset?: Preset, now = new Date()): Topic {
    return this.change(id, t => {
      if (membership(this.list().filter(other => other.id !== t.id), asker)) throw Error("session is still on another topic");
      const member = membership([t], asker);
      if (member) {
        complete(member.session, asker);
        member.session.preset ??= preset;
      } else {
        t.sessions.push({ ...asker, joined: now.toISOString(), ...(preset && { preset }) });
        t.sessions.sort((a, b) => Date.parse(a.joined) - Date.parse(b.joined));
      }
    });
  }

  /** A new session that starts on a topic whose sessions are gone (`launch-new`, CONTINUE): this pane joins the topic
   * as a session with no session id yet (`identify` completes it), on `preset`. The topic's sessions still on it are
   * marked as having left now: the tab offered the start because none of them was running, and the pane they may have
   * had is gone or is this one. Unlike `join`, no other topic is looked at: an entry elsewhere with this pane number is
   * an older session whose pane was reused, and it is neither a reason to refuse nor pulled in. A closed topic is
   * reopened. `waitMs` bounds the wait on the lock, as `spawn`'s does. */
  continueOn(id: string, asker: Asker, preset?: Preset, now = new Date(), waitMs?: number): Topic {
    return this.change(id, t => {
      const at = now.toISOString();
      for (const s of t.sessions) if (!s.left) s.left = at;
      reopen(t, now);
      t.sessions.push({ ...asker, joined: at, ...(preset && { preset }) });
    }, waitMs);
  }

  leave(id: string, asker: Asker, now = new Date()): Topic {
    return this.change(id, t => {
      const member = membership([t], asker);
      if (member) member.session.left = now.toISOString();
    });
  }

  rename(id: string, title: string): Topic {
    const clean = cleanTitle(title);
    if (!clean) throw Error("a name needs a letter in it");
    return this.change(id, t => { t.title = clean; t.title_by = "owner"; });
  }

  setAutoTitle(id: string, title: string, waitMs?: number): Topic {
    const clean = cleanTitle(title);
    return this.change(id, t => { if (clean && t.title_by === "auto") t.title = clean; }, waitMs);
  }

  /** Refuses while a live session waits on an answer in `topic`, which may not be written yet. */
  private refuseWhileWaiting(topic: Topic, live: Thread[]) {
    if (!live.length) return;
    const topics = [...this.list().filter(t => t.id !== topic.id), topic];
    const waiting = new CardStore(this.state).open().some(c => !c.ships_unless && awaitsAnswer(c)
      && threadFor(c, live) && topicForCard(c, topics).topic?.id === topic.id);
    if (waiting) throw Error(WAITING_ON_YOU);
  }

  close(id: string, live: Thread[] = [], now = new Date()): Topic {
    return this.change(id, t => {
      this.refuseWhileWaiting(t, live);
      t.closed_at ??= now.toISOString();
    });
  }

  /** A change to the topic of a session that may have no file yet: the file is made with the change, in one
   * write, and nothing is written when `edit` throws. A session already on a topic has it changed as it is. */
  private editFor(asker: Asker, title: string, edit: (topic: Topic) => void, now: Date): Topic {
    return this.locked(() => {
      const topics = this.list();
      const match = filingMatch(topics, asker);
      let topic: Topic;
      if (match) topic = match.topic;
      else topic = this.newTopic(asker, title, now);
      const before = match ? JSON.stringify(topic) : "";
      edit(topic);
      return before === JSON.stringify(topic) ? topic : this.write(topic);
    });
  }

  /** Names the session's topic, making its file when it has none. */
  renameFor(asker: Asker, title: string, now = new Date()): Topic {
    const clean = cleanTitle(title);
    if (!clean) throw Error("a name needs a letter in it");
    return this.editFor(asker, clean, t => { t.title = clean; t.title_by = "owner"; }, now);
  }

  /** Closes the session's topic, making its file, closed, when it has none. `title` names a new file. */
  closeFor(asker: Asker, title: string, live: Thread[] = [], now = new Date()): Topic {
    return this.editFor(asker, title, t => {
      this.refuseWhileWaiting(t, live);
      t.closed_at ??= now.toISOString();
    }, now);
  }

  reopen(id: string, now = new Date(), waitMs?: number): Topic {
    return this.change(id, t => reopen(t, now), waitMs);
  }
}
