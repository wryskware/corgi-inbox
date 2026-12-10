//! Cards: one JSON file per card. A card holds a question (or the owner's
//! first words), the back-and-forth after it, and its end. Open cards live in
//! `open/<id>.json`; resolved ones in `resolved/`, withdrawn ones in
//! `withdrawn/`. Every write goes to a temporary name and is renamed into
//! place, so a reader never sees half a file. Every change starts by claiming
//! the file (renaming it to a claim name only this change knows), so two
//! changes at once cannot both win, and a card is never in no folder at all.
//!
//! Old item files (no `messages`) load as cards without being rewritten; see
//! `normalize`.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Thread } from "./threads";
import { waitsOnOwner } from "./order";
import type { Preset } from "./presets";
import { printable } from "./tui/text";

/** The kinds of question, in the order the tab brings them. */
export const QUESTION_KINDS = ["approval", "chore", "direction", "look"] as const;
/** Every kind: the questions, then a report (something the owner should know, which asks nothing). */
export const KINDS = [...QUESTION_KINDS, "report"] as const;
export type Kind = (typeof KINDS)[number];

export const PRIORITIES = ["high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Who filed the card, from the environment `ask` ran in; never typed by the agent. */
export interface Asker {
  pane: number | null;
  headless: number | null;
  provider: string | null;
  session: string | null;
  workspace: { id: number; name: string } | null;
  cwd: string;
  /** The thread's title when it asked, for showing it after the thread is gone. */
  title: string | null;
}

export interface CardOption {
  label: string;
  /** What the owner would see or get. */
  line: string;
}

/** A dispatcher proposal as stored on its message, so a restart shows it
 * again. Things are named by plain keys and ids, never by live objects. */
export type StoredProposal = {
  text: string;
  verbatim: boolean;
  reason: string;
  /** The pictures of the message the dispatcher answered, kept here because a
   * gone thread's answer is not stored as a message. Carrying it sends these
   * with every picture the owner put on the card (`carriedPictures`). */
  pictures?: string[];
} & (
  | { kind: "forward"; /** The thread's key and title when it was offered (its topic's title, when it is on one). */ thread: string; title: string;
      /** The topic the dispatcher sent it to, by id: checked again at your key (gone, closed since, the thread no longer on it). */
      topic?: string }
  | { kind: "new_thread"; /** Where, and on which preset. */ workspace: number; workspace_name: string; cwd: string; preset: Preset;
      /** A new topic started from a card or a topic (`/new` there): its title and where it came from. `text` is its brief.
       * `offer`: it takes the offer on the card it came from (`from.card`), which is marked started when it starts.
       * `join`: not a new topic but a new thread on this one, whose sessions are gone (CONTINUE), with `words`, your
       * words as typed (what Ctrl+O asks the dispatcher about). */
      topic?: { title: string; from: { topic?: string; card?: string }; offer?: true; join?: string; words?: string } }
  | { kind: "reopen"; /** The resolved card's id, and its question when it was offered. */ card: string; question: string }
);

export interface Message {
  /** ISO time. */
  at: string;
  from: "owner" | "agent" | "dispatcher" | "note";
  /** A move note records the former topic without taking a turn on the card. */
  moved_from?: string;
  text: string;
  /** An agent's message may carry a new set of choices; the newest set is the one a digit picks from. */
  options?: CardOption[];
  pick?: { label: string; why: string } | null;
  pictures?: string[];
  /** An owner's message that went to a thread. */
  wants_reply?: boolean;
  reached?: boolean;
  sent_to?: string;
  /** A dispatcher's message. */
  model?: string;
  effort?: string;
  proposals?: StoredProposal[];
}

/** A new topic an agent offers on its card (`--offer-topic`), which you may start with one key. Agent text,
 * so untrusted: cleaned when drawn, data in the new session's brief. `started` is set once it has started. */
export interface Offer {
  /** One clean line, at most `MAX_OFFER_TITLE` characters. */
  title: string;
  /** An absolute path to the doc the agent wrote for the new session; never opened by Whistle. */
  doc?: string;
  /** The agent's words for the new session, as written. */
  brief?: string;
  /** When Enter on a proposal made for it started the new topic, and that topic's title. */
  started?: { at: string; title: string };
}

export interface Card {
  id: string;
  topic?: string;
  /** ISO time. */
  created: string;
  /** Who opened it. */
  origin: "agent" | "owner";
  /** Who is on the other end now. */
  party: "thread" | "dispatcher";
  /** The thread: who asked, or who it was handed to; null with the dispatcher. */
  from: Asker | null;
  /** Null on a card the owner opened. */
  kind: Kind | null;
  priority: Priority;
  /** An owner's tag is never changed by an agent. */
  priority_by: "agent" | "owner";
  /** The first message, kept at the top level for old readers. On a report, its whole text (line breaks kept). */
  question: string;
  options: CardOption[];
  pick: { label: string; why: string } | null;
  blocks: string;
  pictures: string[];
  /** The agent already went ahead with its pick; the owner only needs to object. */
  ships_unless: boolean;
  /** Set when the owner objected to a ships-unless card, which made it a normal card. */
  objected_at?: string;
  /** A new topic the agent offers on this card; absent on a card that offers none. */
  offer?: Offer;
  /** On a card of yours made by Ctrl+O in an agent's card: that card's id, the card your words are about. The dispatcher
   * is shown it every time it is asked on this card. */
  about?: string;
  /** Everything after the question, oldest first. */
  messages: Message[];
  /** Whose move it is, on an open card. */
  turn: "owner" | "agent" | "dispatcher";
  resolved_at?: string;
  reopened_at?: string[];
  withdrawn_at?: string;
  // Kept for old readers of resolved cards: the newest owner message, when it resolved.
  answer?: string;
  answered_at?: string;
  reached?: boolean;
  sent_to?: string;
}

/** What `file` takes: a card without its id; the fields new with cards may be left out. */
export type NewCard = Omit<Card, "id" | "origin" | "party" | "priority" | "priority_by" | "messages" | "turn" | "from" | "kind"> &
  Partial<Pick<Card, "origin" | "party" | "priority" | "priority_by" | "messages" | "turn">> & {
    from: Asker | null;
    kind: Kind | null;
  };

export const MAX_OPTIONS = 9;
/** The longest title an offered topic takes, and the longest brief (a longer one goes in a doc). */
export const MAX_OFFER_TITLE = 80;
export const MAX_OFFER_BRIEF = 2000;
/** The longest agent reply `whistle reply` takes. */
export const MAX_REPLY = 4000;

/** Decided 2026-12-08: a shipped card with no objection leaves the list after 3 days. */
export const SHIPPED_DAYS = 3;
export const NO_OBJECTION = `no objection: left the shipped list after ${SHIPPED_DAYS} days`;

// ---- making a card ----

export interface AskInput {
  kind?: string;
  question?: string;
  options?: string[];
  pick?: string;
  why?: string;
  blocks?: string;
  pictures?: string[];
  shipsUnless?: boolean;
  priority?: string;
  offer?: OfferInput;
}

/** `--offer-topic`, `--offer-doc` and `--offer-brief` as given; each undefined when not given. */
export interface OfferInput {
  title?: string;
  doc?: string;
  brief?: string;
}

const oneLine = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** One clean line, as a topic's title is kept (`cleanTitle` in topics.ts). */
const cleanLine = (s: string) => printable(s).replace(/\s+/g, " ").trim();

/** `"A: dark sky"` → label A, line "dark sky". Without a colon the whole text is the label. */
export function parseOption(s: string): CardOption {
  const t = oneLine(s);
  const m = /^([^:]{1,40}?)\s*:\s*(.*)$/.exec(t);
  return m ? { label: m[1].trim(), line: m[2].trim() } : { label: t, line: "" };
}

type Choices = { ok: true; options: CardOption[]; pick: Card["pick"] } | { ok: false; error: string };

/** Options, pick and why, as `ask` and `reply` both take them. With options a pick is required. */
function checkChoices(rawOptions: string[], pickIn: string | undefined, whyIn: string | undefined): Choices {
  const options = rawOptions.map(parseOption);
  if (options.some(o => !o.label)) return { ok: false, error: "an --option is empty" };
  if (options.length > MAX_OPTIONS) return { ok: false, error: `at most ${MAX_OPTIONS} options (the owner picks with one digit)` };
  const labels = options.map(o => o.label.toLowerCase());
  if (new Set(labels).size !== labels.length) return { ok: false, error: "two options have the same label" };
  let pick: Card["pick"] = null;
  const pickLabel = oneLine(pickIn);
  if (pickLabel) {
    const o = options.find(x => x.label.toLowerCase() === pickLabel.toLowerCase());
    if (!o) return { ok: false, error: `--pick "${pickLabel}" is not one of the option labels (${options.map(x => x.label).join(", ") || "none given"})` };
    const why = oneLine(whyIn);
    if (!why) return { ok: false, error: "--pick needs --why: one line on why" };
    pick = { label: o.label, why };
  } else if (options.length) return { ok: false, error: "--pick is required: your own recommendation, one of the option labels" };
  else if (oneLine(whyIn)) return { ok: false, error: "--why goes with --pick" };
  return { ok: true, options, pick };
}

function checkPictures(input: string[] | undefined, exists: (path: string) => boolean): { ok: true; pictures: string[] } | { ok: false; error: string } {
  const pictures: string[] = [];
  for (const p0 of input ?? []) {
    const p = p0.trim();
    if (!p.startsWith("/")) return { ok: false, error: `--picture must be an absolute path: ${p}` };
    if (!exists(p)) return { ok: false, error: `--picture does not exist: ${p}` };
    pictures.push(p);
  }
  return { ok: true, pictures };
}

/** The offer an agent filed, checked: none when no field was given. The title is one clean line; the doc's path is
 * checked as a picture's is (the file is never opened); the brief is kept as written. */
export function checkOffer(input: OfferInput | undefined, exists: (path: string) => boolean): { ok: true; offer?: Offer } | { ok: false; error: string } {
  const given = input ?? {};
  if (given.title === undefined) {
    const loose = [given.doc !== undefined && "--offer-doc", given.brief !== undefined && "--offer-brief"].filter(Boolean);
    if (loose.length) return { ok: false, error: `${loose.join(" and ")} ${loose.length > 1 ? "go" : "goes"} with --offer-topic TITLE, which is missing: give the new topic's title in a few words` };
    return { ok: true };
  }
  const title = cleanLine(given.title);
  if (!title) return { ok: false, error: "--offer-topic is empty: give the new topic's title in a few words" };
  const n = [...title].length;
  if (n > MAX_OFFER_TITLE) return { ok: false, error: `--offer-topic is ${n} characters, over ${MAX_OFFER_TITLE}: name the topic in a few words, and say the rest with --offer-brief or in a doc` };
  const offer: Offer = { title };
  if (given.doc !== undefined) {
    const doc = given.doc.trim();
    if (!doc.startsWith("/")) return { ok: false, error: `--offer-doc must be an absolute path: ${doc}` };
    if (!exists(doc)) return { ok: false, error: `--offer-doc does not exist: ${doc}` };
    offer.doc = doc;
  }
  if (given.brief !== undefined) {
    // As written, its indentation and line breaks included; only a brief of nothing but spaces is no brief.
    const brief = given.brief.replace(/\r\n/g, "\n");
    const b = [...brief].length;
    if (b > MAX_OFFER_BRIEF)
      return { ok: false, error: `--offer-brief is ${b} characters, over ${MAX_OFFER_BRIEF}: put it in a doc and give its path with --offer-doc` };
    if (brief.trim()) offer.brief = brief;
  }
  return { ok: true, offer };
}

/** The offer on a card that has not been started yet, if any. */
export function untakenOffer(card: Pick<Card, "offer">): Offer | null {
  return card.offer && !card.offer.started ? card.offer : null;
}

/** Checks what an agent asked for and builds the card, or says what is wrong. */
export function buildCard(
  input: AskInput,
  from: Asker,
  now: Date,
  exists: (path: string) => boolean = existsSync,
): { ok: true; card: NewCard } | { ok: false; error: string } {
  const kind = oneLine(input.kind);
  if (!kind) return { ok: false, error: `--kind is required: one of ${QUESTION_KINDS.join(", ")}` };
  if (kind === "report") return { ok: false, error: 'a report is not a question: file it with whistle report "TEXT" (see whistle report --help)' };
  if (!(QUESTION_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `unknown kind "${kind}": use one of ${QUESTION_KINDS.join(", ")}` };
  const question = oneLine(input.question);
  if (!question) return { ok: false, error: "--question is required: one plain sentence, readable with no other context" };
  if (question.length > 500) return { ok: false, error: "the question is over 500 characters: keep it to one sentence" };
  const ch = checkChoices(input.options ?? [], input.pick, input.why);
  if (!ch.ok) return ch;
  const { options, pick } = ch;
  if (kind !== "chore" && options.length === 0) return { ok: false, error: `a ${kind} needs --option "LABEL: what the owner would see or get" (only a chore may have none)` };
  const shipsUnless = !!input.shipsUnless;
  if (shipsUnless && kind === "approval") return { ok: false, error: "--ships-unless is not allowed on an approval: an approval waits for the owner" };
  if (shipsUnless && kind === "chore") return { ok: false, error: "--ships-unless is not allowed on a chore: only the owner can do it" };
  // Decided 2026-12-08: only a look call may ship without the user; every other question waits.
  if (shipsUnless && kind !== "look") return { ok: false, error: `--ships-unless is only for a look call: a ${kind} waits for the owner` };
  if (shipsUnless && !pick) return { ok: false, error: "--ships-unless needs --pick: what you went ahead with" };
  const blocks = oneLine(input.blocks);
  const asked = oneLine(input.priority);
  if (asked && !(PRIORITIES as readonly string[]).includes(asked)) return { ok: false, error: `unknown priority "${asked}": use low, normal or high` };
  let priority: Priority;
  if (kind === "approval") {
    if (asked && asked !== "high") return { ok: false, error: "an approval is always high: leave out --priority" };
    priority = "high";
  } else {
    priority = (asked || "normal") as Priority;
    if (priority === "high" && !blocks) return { ok: false, error: '--priority high needs --blocks "what cannot go on until this is answered"; without it, use normal' };
  }
  const pics = checkPictures(input.pictures, exists);
  if (!pics.ok) return pics;
  const offered = checkOffer(input.offer, exists);
  if (!offered.ok) return offered;
  return {
    ok: true,
    card: {
      created: now.toISOString(),
      origin: "agent",
      party: "thread",
      from,
      kind: kind as Kind,
      priority,
      priority_by: "agent",
      question,
      options,
      pick,
      blocks,
      pictures: pics.pictures,
      ships_unless: shipsUnless,
      messages: [],
      turn: "owner",
      ...(offered.offer && { offer: offered.offer }),
    },
  };
}

export interface ReportInput {
  text?: string;
  priority?: string;
  pictures?: string[];
  offer?: OfferInput;
}

/** Checks what an agent reported and builds the card, or says what is wrong. The whole text,
 * line breaks kept, is the card's `question`, so every reader of cards shows it as the first message. */
export function buildReport(
  input: ReportInput,
  from: Asker,
  now: Date,
  exists: (path: string) => boolean = existsSync,
): { ok: true; card: NewCard } | { ok: false; error: string } {
  const text = (input.text ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, error: 'the report is empty: give the text as one quoted argument, or pipe it in with --stdin' };
  if (text.length > MAX_REPLY)
    return { ok: false, error: `the report is ${text.length} characters, over ${MAX_REPLY}: say it shorter, and put long detail in a file and give its path` };
  const asked = oneLine(input.priority);
  if (asked && !(PRIORITIES as readonly string[]).includes(asked)) return { ok: false, error: `unknown priority "${asked}": use low, normal or high` };
  const pics = checkPictures(input.pictures, exists);
  if (!pics.ok) return pics;
  const offered = checkOffer(input.offer, exists);
  if (!offered.ok) return offered;
  return {
    ok: true,
    card: {
      created: now.toISOString(),
      origin: "agent",
      party: "thread",
      from,
      kind: "report",
      priority: (asked || "normal") as Priority,
      priority_by: "agent",
      question: text,
      options: [],
      pick: null,
      blocks: "",
      pictures: pics.pictures,
      ships_unless: false,
      messages: [],
      turn: "owner",
      ...(offered.offer && { offer: offered.offer }),
    },
  };
}

/** What names a card in one line: a report's first line, else its question. */
export function headline(card: Pick<Card, "kind" | "question">): string {
  if (card.kind !== "report") return card.question;
  return card.question.split("\n").find(l => l.trim())?.trim() ?? "";
}

export interface ReplyInput {
  text?: string;
  options?: string[];
  pick?: string;
  why?: string;
  pictures?: string[];
}

/** What an agent's reply carries, before the store adds its time. */
export type ReplyMessage = Pick<Message, "text" | "options" | "pick" | "pictures">;

/** Checks an agent's reply, or says what is wrong. The text keeps its line breaks. */
export function buildReply(input: ReplyInput, exists: (path: string) => boolean = existsSync): { ok: true; message: ReplyMessage } | { ok: false; error: string } {
  const text = (input.text ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, error: 'the reply is empty: give the text as one quoted argument, or pipe it in with --stdin' };
  if (text.length > MAX_REPLY)
    return { ok: false, error: `the reply is ${text.length} characters, over ${MAX_REPLY}: say it shorter, and put long detail in a file and give its path` };
  const ch = checkChoices(input.options ?? [], input.pick, input.why);
  if (!ch.ok) return ch;
  const pics = checkPictures(input.pictures, exists);
  if (!pics.ok) return pics;
  const message: ReplyMessage = { text };
  if (ch.options.length) {
    message.options = ch.options;
    message.pick = ch.pick;
  }
  if (pics.pictures.length) message.pictures = pics.pictures;
  return { ok: true, message };
}

/** The choices a digit picks from: the newest set an agent sent, else the question's. A set is spent
 * once an answer that asked for no reply has reached the thread after it: what the thread says next
 * (a report of what it did) is not that question again, so the old choices do not show under it. A
 * message that asked for a reply (a question back) leaves the set standing, and so does an answer
 * that did not arrive. */
export function currentChoices(card: Card): { options: CardOption[]; pick: Card["pick"] } {
  for (let i = card.messages.length - 1; i >= 0; i--) {
    const m = card.messages[i];
    if (m.from === "owner" && m.reached && !m.wants_reply) return { options: [], pick: null };
    if (m.from === "agent" && m.options?.length) return { options: m.options, pick: m.pick ?? null };
  }
  return { options: card.options, pick: card.pick };
}

/** Whether a thread still waits on the owner here: an agent's question that no answer has reached,
 * or one whose thread put a new set of choices on the card after the last answer. A report asks
 * nothing, so it waits only once its thread puts choices on it, until an answer reaches it. */
export function awaitsAnswer(card: Card): boolean {
  if (card.origin !== "agent") return false;
  let answered = -1;
  let asked = -1;
  card.messages.forEach((m, i) => {
    if (m.from === "owner" && m.reached) answered = i;
    if (m.from === "agent" && m.options?.length) asked = i;
  });
  if (card.kind === "report") return asked > answered;
  return answered < 0 || asked > answered;
}

/** Whether Enter on an empty input closes the card as seen, sending nothing: a report with no choices on it. */
export function seenCloses(card: Card): boolean {
  return card.origin === "agent" && card.kind === "report" && currentChoices(card).options.length === 0;
}

/** Whether Ctrl+D may close a card, sending nothing: it is the owner's own, it is with the dispatcher,
 * its thread is gone (`live` false), or no thread waits on an answer there. */
export function closable(card: Card, live: boolean): boolean {
  return card.origin === "owner" || card.party === "dispatcher" || !live || !awaitsAnswer(card);
}

/** The asker a card is handed to: the thread as Corgi shows it now. */
export function askerOf(t: Thread): Asker {
  return {
    pane: t.pane,
    headless: t.headless,
    provider: t.provider,
    session: t.session,
    workspace: t.workspace ? { id: t.workspace.id, name: t.workspace.name } : null,
    cwd: t.cwd ?? "",
    title: t.title || null,
  };
}

// ---- reading a file ----

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, all: readonly T[], dflt: T): T => ((all as readonly unknown[]).includes(v) ? (v as T) : dflt);

/** A card from what a file holds, or null when it is not one. An old item
 * (no `messages`) becomes an agent's card with the owner to move; its
 * `answer`, if any, becomes one owner message (or a note, for the shipped
 * list's own "no objection"). Nothing is written back. */
export function normalize(v: unknown): Card | null {
  if (!isObj(v)) return null;
  if (typeof v.id !== "string" || typeof v.question !== "string" || typeof v.created !== "string" || !Array.isArray(v.options)) return null;
  let kind: Kind | null;
  if (v.kind === null || v.kind === undefined) kind = null;
  else if ((KINDS as readonly unknown[]).includes(v.kind)) kind = v.kind;
  else return null;
  let from: Asker | null;
  if (v.from === null || v.from === undefined) from = null;
  else if (isObj(v.from)) from = v.from as Asker;
  else return null;
  // An old item always had a kind and an asker.
  const old = !Array.isArray(v.messages);
  if (old && (!kind || !from)) return null;
  let messages: Message[];
  if (!old) messages = (v.messages as unknown[]).filter((m): m is Message => isObj(m) && typeof m.text === "string" && typeof m.from === "string");
  else if (typeof v.answer === "string") {
    const at = typeof v.answered_at === "string" ? v.answered_at : v.created;
    messages =
      v.answer === NO_OBJECTION
        ? [{ at, from: "note", text: v.answer }]
        : [{ at, from: "owner", text: v.answer, reached: v.reached === true, ...(typeof v.sent_to === "string" ? { sent_to: v.sent_to } : {}) }];
  } else messages = [];
  const card: Card = {
    ...(v as any),
    origin: oneOf(v.origin, ["agent", "owner"] as const, from ? "agent" : "owner"),
    party: oneOf(v.party, ["thread", "dispatcher"] as const, from ? "thread" : "dispatcher"),
    from,
    kind,
    priority: oneOf(v.priority, PRIORITIES, kind === "approval" ? "high" : "normal"),
    priority_by: oneOf(v.priority_by, ["agent", "owner"] as const, "agent"),
    pick: isObj(v.pick) ? v.pick : null,
    blocks: typeof v.blocks === "string" ? v.blocks : "",
    pictures: Array.isArray(v.pictures) ? v.pictures.filter((p: unknown) => typeof p === "string") : [],
    ships_unless: v.ships_unless === true,
    messages,
    turn: oneOf(v.turn, ["owner", "agent", "dispatcher"] as const, "owner"),
  };
  if (typeof card.topic !== "string" || !ID_RE.test(card.topic)) delete card.topic;
  if ("about" in card && (typeof card.about !== "string" || !ID_RE.test(card.about))) delete card.about;
  if ("offer" in card) {
    const offer = readOffer(v.offer);
    if (offer) card.offer = offer;
    else delete card.offer;
  }
  return card;
}

/** A stored offer, or null when it is not a well-formed one (the card is read without it). */
function readOffer(v: unknown): Offer | null {
  if (!isObj(v) || typeof v.title !== "string" || !v.title.trim()) return null;
  const optional = (x: unknown) => x === undefined || typeof x === "string";
  if (!optional(v.doc) || !optional(v.brief)) return null;
  if (v.started !== undefined && !(isObj(v.started) && typeof v.started.at === "string" && typeof v.started.title === "string")) return null;
  return {
    title: v.title,
    ...(typeof v.doc === "string" && { doc: v.doc }),
    ...(typeof v.brief === "string" && { brief: v.brief }),
    ...(v.started !== undefined && { started: { at: v.started.at, title: v.started.title } }),
  };
}

// ---- the store ----

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** Local midnight before `now`, in ms. */
export function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A valid card file name, which is also a valid id. */
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function newId(now: Date): string {
  const suffix = [...randomBytes(5)].map(b => ALPHABET[b % ALPHABET.length]).join("");
  return `${localDate(now)}-${suffix}`;
}

export type Where = "open" | "resolved" | "withdrawn";

/** Why a change was refused:
 * - `missing`: no card has that id;
 * - `open`, `resolved`, `withdrawn`: the card is there, and the change does not apply to it;
 * - `not-yours`: the asker is not the card's thread;
 * - `dispatcher`: the card is with the dispatcher, not with a thread;
 * - `busy`: another change held it for over a second. */
export type Why = "missing" | "open" | "resolved" | "withdrawn" | "not-yours" | "dispatcher" | "busy";

export type ChangeResult = { ok: true; card: Card; was: Where } | { ok: false; why: Why };

type Step = { card: Card; to: Where } | { refuse: Why };

/** The fields that say how a card was resolved; dropped when it opens again. */
function unresolved(c: Card): Card {
  const { resolved_at, answer, answered_at, reached, sent_to, ...rest } = c;
  return rest;
}

/** A card resolved at `at`: the old-reader fields take the newest owner message, if any. */
function resolvedAt(c: Card, at: string): Card {
  const last = [...c.messages].reverse().find(m => m.from === "owner");
  const out: Card = { ...unresolved(c), resolved_at: at, answered_at: at };
  if (last) {
    out.answer = last.text;
    out.reached = last.reached ?? false;
    out.sent_to = last.sent_to ?? "";
  }
  return out;
}

export interface SayOptions {
  /** Alt+Enter: the agent is told a reply is wanted. */
  wantsReply?: boolean;
  /** Whether Corgi took it. */
  reached?: boolean;
  /** Where it went, for the screen. */
  sentTo?: string;
  /** Enter: the card moves to `resolved/`. */
  resolve?: boolean;
  /** Pictures the owner pasted with the words. */
  pictures?: string[];
}

export class CardStore {
  constructor(readonly dir: string) {}

  get openDir() {
    return join(this.dir, "open");
  }
  get resolvedDir() {
    return join(this.dir, "resolved");
  }
  get withdrawnDir() {
    return join(this.dir, "withdrawn");
  }
  private dirOf(w: Where) {
    return w === "open" ? this.openDir : w === "resolved" ? this.resolvedDir : this.withdrawnDir;
  }

  ensure(): void {
    for (const d of [this.openDir, this.resolvedDir, this.withdrawnDir]) mkdirSync(d, { recursive: true, mode: 0o700 });
  }

  private tmp(dir: string, id: string) {
    return join(dir, `.tmp-${id}-${randomBytes(4).toString("hex")}`);
  }

  /** Writes `card` whole to a temporary name in `dir` and renames it to `<id>.json`. */
  private writeWhole(dir: string, card: Card): void {
    const t = this.tmp(dir, card.id);
    writeFileSync(t, JSON.stringify(card, null, 1) + "\n", { mode: 0o600 });
    renameSync(t, join(dir, `${card.id}.json`));
  }

  private read(path: string): Card | null {
    try {
      return normalize(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      return null;
    }
  }

  private list(dir: string): Card[] {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    const out: Card[] = [];
    for (const n of names) {
      if (!n.endsWith(".json") || n.startsWith(".")) continue;
      const c = this.read(join(dir, n));
      if (c && `${c.id}.json` === n) out.push(c);
    }
    return out;
  }

  /** Files a new card and returns it with its id. The id is new in all three folders.
   * Fields new with cards default as an old item's would: `turn "owner"`. */
  file(input: NewCard, now = new Date()): Card {
    this.ensure();
    const base = normalize({ ...input, id: "x", messages: input.messages ?? [] });
    if (!base) throw Error("not a card");
    for (let attempt = 0; attempt < 50; attempt++) {
      const id = newId(now);
      if (existsSync(join(this.resolvedDir, `${id}.json`)) || existsSync(join(this.withdrawnDir, `${id}.json`))) continue;
      const { id: _, ...rest } = base;
      const full: Card = { id, ...rest };
      const t = this.tmp(this.openDir, id);
      writeFileSync(t, JSON.stringify(full, null, 1) + "\n", { mode: 0o600 });
      try {
        // link fails if the name exists: an exclusive create of a complete file.
        linkSync(t, join(this.openDir, `${id}.json`));
      } catch (e: any) {
        if (e?.code === "EEXIST") continue;
        throw e;
      } finally {
        try {
          unlinkSync(t);
        } catch {}
      }
      return full;
    }
    throw Error("could not find a free card id");
  }

  /** Every open card (ships-unless ones included). Unreadable files are skipped. */
  open(): Card[] {
    this.recoverStale();
    return this.list(this.openDir);
  }

  /** Every open card as it is on disk, for a reader that must write nothing (`whistle topic`): unlike
   * `open()`, a stale claim is not put back. */
  openAsIs(): Card[] {
    return this.list(this.openDir);
  }

  /** Closed cards still record when a topic's sessions filed or received words. */
  archived(): Card[] {
    return [...this.list(this.resolvedDir), ...this.list(this.withdrawnDir)];
  }

  /** A change that died between claiming a card and writing it leaves the
   * card under its claim name, where nothing lists it. A claim older than
   * `olderThanMs` (a change takes far less) whose card is in no folder is put
   * back under its own name. The age is the claim's ctime, which the claiming
   * rename set; its mtime is still the card's. Returns the ids put back. */
  recoverStale(olderThanMs = 10_000, now = Date.now()): string[] {
    const back: string[] = [];
    for (const w of ["open", "resolved", "withdrawn"] as const) {
      const dir = this.dirOf(w);
      let names: string[] = [];
      try {
        names = readdirSync(dir);
      } catch {}
      for (const n of names) {
        const m = /^\.claim-(.+?)(?:-[0-9a-f]{8})?\.json$/.exec(n);
        if (!m || !ID_RE.test(m[1])) continue;
        const id = m[1],
          claim = join(dir, n);
        try {
          if (now - statSync(claim).ctimeMs < olderThanMs) continue;
          if ((["open", "resolved", "withdrawn"] as const).some(x => existsSync(join(this.dirOf(x), `${id}.json`)))) continue;
          renameSync(claim, join(dir, `${id}.json`));
          back.push(id);
        } catch {}
      }
    }
    return back;
  }

  /** An open card. */
  get(id: string): Card | null {
    if (!ID_RE.test(id)) return null;
    return this.read(join(this.openDir, `${id}.json`));
  }

  /** A card wherever it is. A card in the middle of a change is waited for, briefly. */
  find(id: string): { card: Card; where: Where } | null {
    if (!ID_RE.test(id)) return null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const w = this.locate(id);
      if (!w) return null;
      const c = this.read(join(this.dirOf(w), `${id}.json`));
      if (c) return { card: c, where: w };
    }
    return null;
  }

  /** The folder a card is in. A card can move between two looks, so "nowhere"
   * is believed only when no file and no claim was seen several times in a
   * row; while a claim is held, this waits (up to about a second). */
  private locate(id: string): Where | null {
    let empty = 0;
    for (let attempt = 0; attempt < 60; attempt++) {
      for (const w of ["open", "resolved", "withdrawn"] as const) if (existsSync(join(this.dirOf(w), `${id}.json`))) return w;
      if (this.claimed(id)) {
        empty = 0;
        Bun.sleepSync(20);
      } else if (++empty >= 3) return null;
    }
    return null;
  }

  /** Where a closed card went, if it did. */
  closed(id: string): { card: Card; how: "resolved" | "withdrawn" } | null {
    const f = this.find(id);
    return f && f.where !== "open" ? { card: f.card, how: f.where } : null;
  }

  /** Resolved cards, newest first: those resolved at or after `sinceMs` (epoch ms), at most `limit`. */
  resolved(opts: { sinceMs?: number; limit?: number } = {}): Card[] {
    const since = opts.sinceMs ?? -Infinity;
    let names: string[];
    try {
      names = readdirSync(this.resolvedDir);
    } catch {
      return [];
    }
    const out: { card: Card; at: number }[] = [];
    for (const n of names) {
      if (!n.endsWith(".json") || n.startsWith(".")) continue;
      const p = join(this.resolvedDir, n);
      // A file is written when it is resolved: one older than `since` was resolved before it.
      try {
        if (statSync(p).mtimeMs < since) continue;
      } catch {
        continue;
      }
      const c = this.read(p);
      if (!c || `${c.id}.json` !== n) continue;
      const at = Date.parse(c.resolved_at ?? c.answered_at ?? "");
      const when = Number.isFinite(at) ? at : Date.parse(c.created);
      if (when >= since) out.push({ card: c, at: when });
    }
    out.sort((a, b) => b.at - a.at || (a.card.id < b.card.id ? 1 : -1));
    return out.slice(0, opts.limit ?? out.length).map(x => x.card);
  }

  private claimed(id: string): boolean {
    for (const d of [this.openDir, this.resolvedDir, this.withdrawnDir]) {
      let names: string[] = [];
      try {
        names = readdirSync(d);
      } catch {}
      if (names.some(n => n.startsWith(`.claim-${id}-`) || n === `.claim-${id}.json`)) return true;
    }
    return false;
  }

  /** The one way a card changes. The card is found, claimed under a name
   * only this change knows (so a second change waits, and a change that
   * lands in between cannot be lost), changed by `fn`, written whole to the
   * folder `fn` names, and the claim removed. A refusal puts it back as it was. */
  private change(id: string, fn: (c: Card, where: Where) => Step): ChangeResult {
    if (!ID_RE.test(id)) return { ok: false, why: "missing" };
    this.ensure();
    for (let attempt = 0; attempt < 40; attempt++) {
      const where = this.locate(id);
      if (!where) return { ok: false, why: this.claimed(id) ? "busy" : "missing" };
      const dir = this.dirOf(where),
        src = join(dir, `${id}.json`),
        claim = join(dir, `.claim-${id}-${randomBytes(4).toString("hex")}.json`);
      try {
        renameSync(src, claim);
      } catch (e: any) {
        if (e?.code === "ENOENT") continue; // moved or claimed in the meantime: look again
        throw e;
      }
      const back = () => {
        try {
          renameSync(claim, src);
        } catch {}
      };
      const card = this.read(claim);
      if (!card) {
        back();
        return { ok: false, why: "missing" };
      }
      let step: Step;
      try {
        step = fn(card, where);
      } catch (e) {
        back();
        throw e;
      }
      if ("refuse" in step) {
        back();
        return { ok: false, why: step.refuse };
      }
      const next = { ...step.card, id: card.id };
      try {
        this.writeWhole(this.dirOf(step.to), next);
      } catch (e) {
        back();
        throw e;
      }
      try {
        unlinkSync(claim);
      } catch {} // already gone: a stalled change's claim was put back, and the write above replaced it
      return { ok: true, card: next, was: where };
    }
    return { ok: false, why: "busy" };
  }

  /** Only on an open card: `fn` gives the changed card, or a refusal. */
  private changeOpen(id: string, fn: (c: Card) => Step): ChangeResult {
    return this.change(id, (c, where) => (where === "open" ? fn(c) : { refuse: where }));
  }

  /** The owner's message. With `resolve` the card moves to `resolved/`;
   * otherwise it stays open and the other party is to move. */
  say(id: string, text: string, o: SayOptions = {}, now = new Date()): ChangeResult {
    const at = now.toISOString();
    return this.changeOpen(id, c => {
      const m: Message = { at, from: "owner", text };
      if (o.pictures?.length) m.pictures = [...o.pictures];
      if (o.wantsReply !== undefined) m.wants_reply = o.wantsReply;
      if (o.reached !== undefined) m.reached = o.reached;
      if (o.sentTo !== undefined) m.sent_to = o.sentTo;
      const next: Card = { ...c, messages: [...c.messages, m] };
      if (o.resolve) return { card: resolvedAt(next, at), to: "resolved" };
      return { card: { ...next, turn: c.party === "dispatcher" ? "dispatcher" : "agent" }, to: "open" };
    });
  }

  /** The agent's message. A resolved card opens again with its history; the owner is to move.
   * Refused when `asker` is not the card's thread, when it was withdrawn, or when it is with the dispatcher. */
  reply(id: string, message: ReplyMessage, asker: Asker, now = new Date()): ChangeResult {
    const at = now.toISOString();
    return this.change(id, (c, where) => {
      if (where === "withdrawn") return { refuse: "withdrawn" };
      if (c.party === "dispatcher" || !c.from) return { refuse: "dispatcher" };
      if (!sameAsker(c.from, asker)) return { refuse: "not-yours" };
      const m: Message = { at, from: "agent", ...message };
      let next: Card = { ...c, messages: [...c.messages, m], turn: "owner" };
      if (where === "resolved") next = { ...unresolved(next), reopened_at: [...(c.reopened_at ?? []), at] };
      return { card: next, to: "open" };
    });
  }

  /** A line from the program itself, such as "the thread finished its turn without replying here". */
  note(id: string, text: string, now = new Date()): ChangeResult {
    return this.changeOpen(id, c => ({ card: { ...c, messages: [...c.messages, { at: now.toISOString(), from: "note", text }], turn: "owner" }, to: "open" }));
  }

  /** The dispatcher's message. */
  dispatcherSaid(id: string, message: Omit<Message, "at" | "from">, now = new Date()): ChangeResult {
    return this.changeOpen(id, c => ({ card: { ...c, messages: [...c.messages, { at: now.toISOString(), from: "dispatcher", ...message }], turn: "owner" }, to: "open" }));
  }

  /** A card goes to a thread: from now on its party is that thread. */
  handTo(id: string, asker: Asker, topic?: string): ChangeResult {
    return this.changeOpen(id, c => ({ card: { ...c, party: "thread", from: asker, topic }, to: "open" }));
  }

  /** A resolved card back to `open/`, the owner to move. An open card is left as it is. */
  reopen(id: string, now = new Date(), closedAt?: string): ChangeResult {
    return this.change(id, (c, where) => {
      if (where === "withdrawn") return { refuse: "withdrawn" };
      if (closedAt !== undefined && c.resolved_at !== closedAt) return { refuse: where };
      if (where === "open") return { card: c, to: "open" };
      return { card: { ...unresolved(c), turn: "owner", reopened_at: [...(c.reopened_at ?? []), now.toISOString()] }, to: "open" };
    });
  }

  /** An open card to `resolved/` with nothing sent. */
  resolve(id: string, now = new Date()): ChangeResult {
    return this.changeOpen(id, c => ({ card: resolvedAt(c, now.toISOString()), to: "resolved" }));
  }

  /** Check the latest card under its claim before marking a report seen or closing by hand. */
  closeWithNote(id: string, eligible: (c: Card) => boolean, note: string, now = new Date()): ChangeResult {
    const at = now.toISOString();
    return this.changeOpen(id, c => {
      if (!eligible(c)) return { refuse: "open" };
      const message: Message = { from: "note", at, text: note };
      return { to: "resolved", card: resolvedAt({ ...c, messages: [...c.messages, message], turn: "owner" }, at) };
    });
  }

  /** A card's offer, marked started as `title`, wherever the card is (open, resolved or withdrawn); nothing else on it
   * changes. Refused (`open`) when the card has no offer or it was started already. */
  startOffer(id: string, title: string, now = new Date()): ChangeResult {
    return this.change(id, (c, where) => {
      if (!c.offer || c.offer.started) return { refuse: "open" };
      return { card: { ...c, offer: { ...c.offer, started: { at: now.toISOString(), title } } }, to: where };
    });
  }

  /** The owner's priority tag, which an agent never changes. */
  retag(id: string, priority: Priority): ChangeResult {
    return this.changeOpen(id, c => ({ card: { ...c, priority, priority_by: "owner" }, to: "open" }));
  }

  move(id: string, destination: (card: Card) => { id: string; from: string }, now = new Date()): ChangeResult {
    return this.changeOpen(id, c => {
      if (c.party === "dispatcher") return { refuse: "dispatcher" };
      const target = destination(c);
      const note: Message = { from: "note", at: now.toISOString(), moved_from: target.from, text: `moved from "${target.from}"` };
      return { card: { ...c, topic: target.id, messages: [...c.messages, note] }, to: "open" };
    });
  }

  withdraw(id: string, now = new Date()): ChangeResult {
    return this.changeOpen(id, c => ({ card: { ...c, withdrawn_at: now.toISOString() }, to: "withdrawn" }));
  }

  /** Closes every ships-unless card older than `ageMs` as "no objection".
   * Nothing is sent: the thread already went ahead. Returns what it closed. */
  expireShipped(now = Date.now(), ageMs = SHIPPED_DAYS * 86_400_000): Card[] {
    const out: Card[] = [];
    const at = new Date(now).toISOString();
    const old = (c: Card) => {
      const t = Date.parse(c.created);
      return c.ships_unless && Number.isFinite(t) && now - t >= ageMs;
    };
    for (const c0 of this.open()) {
      if (!old(c0)) continue;
      const r = this.changeOpen(c0.id, c => {
        // Objected to in the meantime: it waits on the owner now.
        if (!old(c)) return { refuse: "open" };
        const noted: Card = { ...c, messages: [...c.messages, { at, from: "note", text: NO_OBJECTION }] };
        return { card: { ...resolvedAt(noted, at), answer: NO_OBJECTION, reached: false, sent_to: "" }, to: "resolved" };
      });
      if (r.ok) out.push(r.card);
    }
    return out;
  }

  /** @deprecated: use `say` with `resolve`. Kept because src/decisions_cli.indep.test.ts calls it. */
  answer(id: string, fields: { answer: string; reached: boolean; sent_to: string }, now = new Date()): ChangeResult {
    return this.say(id, fields.answer, { resolve: true, reached: fields.reached, sentTo: fields.sent_to }, now);
  }

  /** Changes an open card in place. The screen uses it for an objection to a
   * shipped pick (`ships_unless` off, `objected_at` set), which has no method of its own. */
  update(id: string, fn: (it: Card) => Card): Card | null {
    const r = this.changeOpen(id, c => ({ card: fn(c), to: "open" }));
    return r.ok ? r.card : null;
  }

  /** Today's count: filed today, closed (resolved or withdrawn) today, open
   * now and waiting on the owner (ships-unless cards and cards whose turn is
   * an agent's or the dispatcher's wait on nobody here), and when the oldest
   * of those was filed. */
  count(now = Date.now()): DailyCount {
    const midnight = startOfDay(now);
    const open = this.open();
    const waiting = open.filter(waitsOnOwner);
    let filed = open.filter(i => Date.parse(i.created) >= midnight).length;
    let closed = 0;
    for (const dir of [this.resolvedDir, this.withdrawnDir]) {
      let names: string[] = [];
      try {
        names = readdirSync(dir);
      } catch {}
      for (const n of names) {
        if (!n.endsWith(".json") || n.startsWith(".")) continue;
        const p = join(dir, n);
        // Closed today means written today: the stat rules out the rest without reading them.
        try {
          if (statSync(p).mtimeMs < midnight) continue;
        } catch {
          continue;
        }
        const it = this.read(p);
        if (!it) continue;
        const at = Date.parse((dir === this.withdrawnDir ? it.withdrawn_at : (it.resolved_at ?? it.answered_at)) ?? "");
        if (at >= midnight) closed++;
        if (Date.parse(it.created) >= midnight) filed++;
      }
    }
    const oldest = waiting.reduce<number | null>((m, i) => {
      const t = Date.parse(i.created);
      return Number.isFinite(t) && (m === null || t < m) ? t : m;
    }, null);
    const shipped = open.filter(i => i.ships_unless).length;
    return { filed, closed, open: waiting.length, oldest, shipped, theirs: open.length - waiting.length - shipped };
  }
}

export interface DailyCount {
  filed: number;
  closed: number;
  /** Open cards that wait on the owner. */
  open: number;
  /** When the oldest of those was filed, in ms. */
  oldest: number | null;
  /** Ships-unless cards in the digest. */
  shipped: number;
  /** Open cards whose turn is an agent's or the dispatcher's. */
  theirs: number;
}

// ---- what a thread receives ----

/** The line that tells the agent how to answer on the card. */
export function replyLine(id: string, wantsReply: boolean): string {
  return wantsReply
    ? `(Reply on the card, not here: whistle reply ${id} "…")`
    : `(Resolved, no reply needed. To come back on it: whistle reply ${id} "…")`;
}

/** The owner's words as a thread receives them: unchanged, then one
 * `Picture: PATH` line per picture. Every route to a thread goes through it. */
export function withPictures(words: string, pictures: readonly string[] = []): string {
  return [...(words ? [words] : []), ...pictures.map(p => `Picture: ${p}`)].join("\n");
}

/** Every picture the owner put on a card, each once: the card's own on a card
 * the owner opened (an agent's card's own are the agent's), then each owner message's. */
export function ownerPictures(card: Card): string[] {
  // The dispatcher also reads old item files as they are, without `messages` or `pictures`.
  const own = card.origin === "owner" ? (card.pictures ?? []) : [];
  return [...new Set([...own, ...(card.messages ?? []).flatMap(m => (m.from === "owner" ? (m.pictures ?? []) : []))])];
}

/** Every message a card sends to a thread: the label line, the owner's words
 * unchanged with their pictures (`withPictures`), and the line on how to
 * reply. The first owner message on an agent's card names the question or a
 * report's first line (or, after an objection to a shipped pick, says so); later ones, and an owner's
 * card handed to a thread, carry the words alone. Call it before the message
 * is recorded with `say`. */
export function cardMessage(card: Card, words: string, o: { wantsReply: boolean; pictures?: readonly string[] }): string {
  const first = card.origin === "agent" && !card.messages.some(m => m.from === "owner");
  let head = "";
  if (first)
    head =
      card.objected_at && card.pick
        ? `Objection to what you shipped for "${card.question}" (you went ahead with ${card.pick.label}): `
        : card.kind === "report"
          ? `On your report "${headline(card)}": `
          : `Answer to your question "${card.question}": `;
  const label = `[whistle card ${card.id}] ${head}`;
  // Pictures with no words: the label line ends there, and the pictures follow on their own lines.
  const body = words || !o.pictures?.length ? label + withPictures(words, o.pictures) : `${label.trimEnd()}\n${withPictures("", o.pictures)}`;
  return `${body}\n${replyLine(card.id, o.wantsReply)}`;
}

/** The live thread a card is with, or null when it no longer exists (or the
 * card is with the dispatcher). The conversation (provider and session)
 * decides when the card knows it; a pane whose session is not known (asleep,
 * or the list not read yet) counts. */
export function threadFor(card: Card, threads: Thread[]): Thread | null {
  const f = card.from;
  if (!f || card.party === "dispatcher") return null;
  if (f.session) {
    const same = threads.find(t => t.session === f.session && (!f.provider || !t.provider || t.provider === f.provider));
    if (same) return same;
  }
  const at =
    f.pane !== null && f.pane !== undefined
      ? threads.find(t => t.pane === f.pane)
      : f.headless !== null && f.headless !== undefined
        ? threads.find(t => t.headless === f.headless)
        : undefined;
  if (!at) return null;
  if (f.session && at.session && at.session !== f.session) return null;
  return at;
}

/** Whether two askers are the same thread: the same conversation when both
 * know it, else the same pane or headless session, else the same folder
 * outside Corgi. */
export function sameAsker(a: Asker, b: Asker): boolean {
  if (a.session && b.session) return a.session === b.session;
  if (a.pane !== null && b.pane !== null) return a.pane === b.pane;
  if (a.headless !== null && b.headless !== null) return a.headless === b.headless;
  if (a.pane === null && b.pane === null && a.headless === null && b.headless === null) return a.cwd === b.cwd;
  return false;
}

/** The owner's answer: the picked option, a typed note after it, or the typed text alone. */
export function composeAnswer(card: Card, pick: number | null, text: string): string {
  const o = pick !== null ? currentChoices(card).options[pick] : undefined;
  const chosen = o ? (o.line ? `${o.label}: ${o.line}` : o.label) : "";
  // Words added to a pick are joined to it, so the spaces around them go ("2", space, words).
  if (chosen) return text.trim() ? `${chosen} — ${text.trim()}` : chosen;
  // Words alone go exactly as typed; an input of nothing but spaces counts as empty.
  return text.trim() ? text : "";
}

/** Where a card came from, for the screen. */
export function askerPlace(f: Asker | null): string {
  if (!f) return "you";
  const where = f.pane !== null ? `pane ${f.pane}` : f.headless !== null ? `headless ${f.headless}` : f.cwd;
  const ws = f.workspace?.name;
  const title = f.title?.trim();
  return [ws, title].filter(Boolean).join(" · ") + (ws || title ? ` (${where})` : where);
}
