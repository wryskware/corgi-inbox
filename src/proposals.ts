//! The dispatcher's proposals as a card stores them, read back for the
//! screen. A proposal names its target by plain keys and ids, never by a live
//! object, so a restart shows it again; carrying one out looks the target up
//! fresh. Reads the shape `toStored` (dispatch.ts) writes and the one
//! `StoredProposal` in cards.ts describes.
import { ID_RE, ownerPictures, type Card, type Message } from "./cards";
import { isAgent, type Preset } from "./presets";
import { readFrom, resolveTopic, type Topic, type TopicFrom } from "./topics";

/** `pictures`: the answered message's own, when it had any (see `StoredProposal`). */
type Base = { text: string; verbatim: boolean; reason: string; pictures?: string[] };
export type Shown =
  | ({ kind: "forward"; thread: string; title: string; topic?: string } & Base)
  | ({ kind: "new_thread"; workspace: { id: number; name: string; cwd: string }; preset: Preset; topic?: { title: string; from: TopicFrom; offer?: true; join?: string; words?: string } } & Base)
  | ({ kind: "reopen"; card: string; question: string } & Base);

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A stored proposal can outlive the topic it names. Keep its brief and the user's words intact. */
export function resolveProposal(p: Shown, topics: Topic[]): Shown {
  if (p.kind === "forward") {
    const target = resolveTopic(p.topic, topics);
    return target && target.id !== p.topic ? { ...p, topic: target.id, title: target.title } : p;
  }
  if (p.kind !== "new_thread" || !p.topic) return p;
  const target = resolveTopic(p.topic.join, topics);
  const parent = resolveTopic(p.topic.from.topic, topics);
  return { ...p, topic: { ...p.topic,
    ...(target && target.id !== p.topic.join && { join: target.id, title: target.title }),
    ...(parent && { from: { ...p.topic.from, topic: parent.id } }) } };
}

export function readStored(v: any): Shown | null {
  if (!v || typeof v !== "object" || typeof v.text !== "string") return null;
  const pictures = Array.isArray(v.pictures) ? v.pictures.filter((p: unknown): p is string => typeof p === "string") : [];
  const base: Base = { text: v.text, verbatim: v.verbatim === true, reason: str(v.reason), ...(pictures.length ? { pictures } : {}) };
  if (v.kind === "forward" && typeof v.thread === "string") {
    // The topic it was sent to, checked again at your key: one that is not a plain id is no proposal.
    if (v.topic !== undefined && !(typeof v.topic === "string" && ID_RE.test(v.topic))) return null;
    return { kind: "forward", thread: v.thread, title: str(v.title) || v.thread, ...(typeof v.topic === "string" && { topic: v.topic as string }), ...base };
  }
  if (v.kind === "reopen" && typeof v.card === "string") return { kind: "reopen", card: v.card, question: str(v.question), ...base };
  if (v.kind === "new_thread") {
    const p = v.preset;
    if (!p || typeof p.name !== "string" || typeof p.model !== "string" || typeof p.effort !== "string") return null;
    if (!isAgent(p.agent)) return null;
    const preset: Preset = { name: p.name, agent: p.agent, model: p.model, effort: p.effort };
    const w = v.workspace;
    // A new topic's title and link; a link that cannot be read is no link.
    // `offer`: made to take the offer on the card it came from.
    // `join`: a new thread on that topic, whose sessions are gone; one that is not a plain id is no proposal, so nothing
    // can start a new topic where a thread on an existing one was meant.
    // A topic part that is not one is no proposal: a plain new thread must not start where a topic was meant.
    if (v.topic !== undefined && !(v.topic && typeof v.topic === "object" && !Array.isArray(v.topic) && typeof v.topic.title === "string")) return null;
    if (v.topic && v.topic.join !== undefined && !(typeof v.topic.join === "string" && ID_RE.test(v.topic.join))) return null;
    const topic = v.topic && typeof v.topic.title === "string"
      ? { topic: { title: v.topic.title as string, from: readFrom(v.topic.from) ?? {}, ...(v.topic.offer === true && { offer: true as const }),
          ...(typeof v.topic.join === "string" && { join: v.topic.join as string }), ...(typeof v.topic.words === "string" && { words: v.topic.words as string }) } } : {};
    if (typeof w === "number") return { kind: "new_thread", workspace: { id: w, name: str(v.workspace_name) || `workspace ${w}`, cwd: str(v.cwd) }, preset, ...topic, ...base };
    if (w && typeof w.id === "number") return { kind: "new_thread", workspace: { id: w.id, name: str(w.name), cwd: str(w.cwd) || str(v.cwd) }, preset, ...topic, ...base };
  }
  return null;
}

/** The newest dispatcher message, if nothing but notes came after it. */
export function standingDispatcher(card: Card): Message | null {
  for (let i = card.messages.length - 1; i >= 0; i--) {
    const m = card.messages[i];
    if (m.from === "note") continue;
    return m.from === "dispatcher" ? m : null;
  }
  return null;
}

/** The proposals the owner can still take: the newest dispatcher message's,
 * while nothing but notes came after it. */
export function activeProposals(card: Card): Shown[] {
  const m = standingDispatcher(card);
  return (m?.proposals ?? []).map(readStored).filter((p): p is Shown => p !== null);
}

/** The proposals the owner can take on a card whose thread runs (`live`) or not: a new thread on a topic no agent was
 * on (CONTINUE) no longer stands once the card's own thread runs, since the card was handed to the session that
 * joined it, and your words go to that session. */
export function standingProposals(card: Card, live: boolean): Shown[] {
  const ps = activeProposals(card);
  return live && ps.length && ps.every(p => p.kind === "new_thread" && p.topic?.join) ? [] : ps;
}

/** The owner's newest words on a card: the last owner message, else the question of a card the owner opened. */
export function lastOwnerWords(card: Card): string | null {
  for (let i = card.messages.length - 1; i >= 0; i--) if (card.messages[i].from === "owner") return card.messages[i].text;
  return card.origin === "owner" ? card.question : null;
}

/** The pictures that came with `lastOwnerWords`. */
export function lastOwnerPictures(card: Card): string[] {
  for (let i = card.messages.length - 1; i >= 0; i--) if (card.messages[i].from === "owner") return card.messages[i].pictures ?? [];
  return card.origin === "owner" ? card.pictures : [];
}

/** The pictures a carried proposal sends: every picture the owner put on the card, then the proposal's own, each once. */
export function carriedPictures(card: Card, p: Shown): string[] {
  return [...new Set([...ownerPictures(card), ...(p.pictures ?? [])])];
}

/** The card as it was before the owner's newest message, for asking the dispatcher about that message again. */
export function beforeLastOwner(card: Card): Card | null {
  for (let i = card.messages.length - 1; i >= 0; i--)
    if (card.messages[i].from === "owner") return { ...card, messages: card.messages.slice(0, i) };
  return card.origin === "owner" ? null : card;
}

/** What a proposal does, in a few words, for the screen. */
export function proposalLabel(p: Shown, preset?: Preset): string {
  if (p.kind === "forward") return `Send to ${p.title}`;
  if (p.kind === "reopen") return `Reopen "${p.question || p.card}" and send it there`;
  if (p.topic?.join) return `Start a thread on ${p.topic.title}`;
  return p.topic ? `Start a new topic in ${p.workspace.name}` : `Start a thread in ${p.workspace.name}`;
}
