//! A new topic started from a card or an open topic (`/new` typed there). Whistle writes the new
//! session's brief itself, from the source's text, with no model call; the launch file carries the new
//! topic's title and where it came from, and `launch-new` makes the topic file in the new pane before it
//! becomes the agent. Text from agents is data here: it is cleaned of control characters and goes into
//! the prompt file, never through a shell.
import { basename } from "node:path";
import { headline, ID_RE, type Asker, type Card, type Message, type Offer } from "./cards";
import { isAgent, type Preset } from "./presets";
import { cleanTitle, readFrom, TopicStore, type Topic, type TopicFrom, type TopicSession } from "./topics";
import { sendable } from "./tui/text";
import type { Launch } from "./send";

/** What the launch file says of the topic it starts, or, with `join`, of the topic the new session continues. */
export interface LaunchTopic {
  title: string;
  from: TopicFrom;
  workspace: { id: number; name: string } | null;
  cwd: string;
  preset?: Preset;
  /** A topic whose sessions are gone, which the new session joins instead of making a topic (CONTINUE). */
  join?: string;
}

/** The longest title a new topic is given; the rest of the words are in the brief. */
const TITLE_CELLS = 80;

/** The new topic's title: the first line of your words, else `fallback`; one clean line, not too long. */
export function spawnTitle(words: string, fallback: string): string {
  const first = (s: string) => cleanTitle(s.split("\n").find(l => cleanTitle(l)) ?? "");
  const title = first(words) || first(fallback) || "a new topic";
  return [...title].length > TITLE_CELLS ? [...title].slice(0, TITLE_CELLS - 1).join("").trimEnd() + "…" : title;
}

/** The source card's first line, for a title. */
export function cardFirstLine(card: Card): string {
  return headline(card).split("\n").find(l => l.trim())?.trim() ?? "";
}

/** Where the new topic came from, for the brief. */
export interface SpawnSource {
  /** The source's topic: its title and id (none when no file could be named). */
  topic: { title: string; id?: string };
  /** The session the source belongs to. */
  session: Asker;
  /** The words you typed after `/new` and a preset, as typed; empty for none. */
  words: string;
}

const agentText = (s: string) => sendable(s);

function sessionLine(a: Asker): string {
  const where = a.pane !== null ? `pane ${a.pane}` : a.headless !== null ? `headless ${a.headless}` : "";
  const id = a.session ? `session ${a.session}` : "session id not known";
  return [a.provider || "an agent", id, where].filter(Boolean).join(", ");
}

function head(intro: string, s: SpawnSource, card?: Card): string[] {
  const lines = [
    intro,
    "",
    "Where it came from:",
    `- topic: "${agentText(s.topic.title)}"${s.topic.id ? ` (topic ${s.topic.id})` : ""}`,
    `- session: ${sessionLine(s.session)}`,
    `- folder: ${s.session.cwd}`,
  ];
  if (card) lines.push(`- card: ${card.id} (\`whistle show ${card.id}\` prints it)`);
  if (s.words.trim()) lines.push("", "The user's words:", s.words);
  return lines;
}

const WHO: Record<Message["from"], string> = { owner: "the user", agent: "the session", dispatcher: "the dispatcher", note: "a note from Whistle" };

/** Everything the card holds, as text: its kind, its question or report, its options, its pictures and its back-and-forth. */
export function cardText(card: Card): string[] {
  const lines: string[] = [];
  const kind = card.origin === "owner" ? "words the user sent to the session" : card.kind ?? "message";
  lines.push(`kind: ${kind} · priority ${card.priority} · filed ${card.created}`);
  if (card.blocks) lines.push(`blocks: ${agentText(card.blocks)}`);
  if (card.origin === "owner") lines.push("", "The user's first words:", card.question);
  else lines.push("", card.kind === "report" ? "The report:" : "The question:", agentText(card.question));
  if (card.options.length) {
    lines.push("", "Options:");
    for (const o of card.options) {
      const pick = card.pick?.label === o.label ? ` (its pick${card.pick.why ? `, because: ${agentText(card.pick.why)}` : ""})` : "";
      lines.push(`  ${agentText(o.label)}: ${agentText(o.line)}${pick}`);
    }
  }
  if (card.pictures.length) {
    lines.push("", "Pictures:");
    for (const p of card.pictures) lines.push(`  ${agentText(p)}`);
  }
  const messages = card.messages.filter(m => !(m.from === "note" && m.moved_from !== undefined));
  if (messages.length) {
    lines.push("", "The back-and-forth, oldest first:");
    for (const m of messages) {
      const extra = [m.wants_reply && "a reply wanted", m.from === "owner" && m.reached === false && "did not reach the session"].filter(Boolean);
      lines.push("", `[${WHO[m.from] ?? m.from}, ${m.at}${extra.length ? ", " + extra.join(", ") : ""}]`);
      // Your words are as you typed them; the others' are cleaned of control characters.
      if (m.text) lines.push(m.from === "owner" ? m.text : agentText(m.text));
      if (m.options?.length) {
        lines.push("Options:");
        for (const o of m.options) {
          const pick = m.pick?.label === o.label ? ` (its pick${m.pick.why ? `, because: ${agentText(m.pick.why)}` : ""})` : "";
          lines.push(`  ${agentText(o.label)}: ${agentText(o.line)}${pick}`);
        }
      }
      for (const p of m.pictures ?? []) lines.push(`Picture: ${agentText(p)}`);
    }
  }
  return lines;
}

/** The offer a card's session made, for the brief: its title, the doc to read first and its words, all as data. */
export function offerText(offer: Offer): string[] {
  const lines = [
    "The session that filed the card offered this as a new topic, and the user took the offer:",
    `- its title: "${agentText(offer.title)}"`,
  ];
  if (offer.doc) lines.push(`- the doc to read first, which that session wrote for whoever picks this up: ${agentText(offer.doc)}`);
  if (offer.brief) lines.push("- its words, as written:", agentText(offer.brief));
  return lines;
}

/** The new session's brief for a topic started from a card; with `offer`, the card's offer the user took, after the
 * user's words and before the card's text. */
export function cardBrief(card: Card, s: SpawnSource, offer?: Offer): string {
  return [
    ...head("This is a new topic. The user started it in Whistle, the user's inbox for agent sessions, from a card on another topic, and it is yours to work on.", s, card),
    ...(offer ? ["", ...offerText(offer)] : []),
    "",
    "The card, in full, as it stands:",
    "",
    ...cardText(card),
  ].join("\n");
}

/** The new session's brief for a topic started from an open topic: its lead session's last message, or,
 * when that cannot be read, the topic's title and what it is about. */
export function topicBrief(s: SpawnSource, message: string | null, about: string | null): string {
  const tail = message !== null
    ? ["That session's last message, in full:", "", agentText(message)]
    : [
        "That session's last message could not be read.",
        `The topic is "${agentText(s.topic.title)}"${about ? `; what it is about: ${agentText(about)}` : "."}`,
      ];
  return [
    ...head("This is a new topic. The user started it in Whistle, the user's inbox for agent sessions, from the last message of a session working on another topic, and it is yours to work on.", s),
    "",
    ...tail,
  ].join("\n");
}

// ---- a topic with no agent on it, continued by a new session (CONTINUE) ----

/** What the brief of a new session on a topic whose sessions are gone is written from. */
export interface ContinueSource {
  topic: { title: string; id: string };
  /** What the topic was about (the last session's summary), when it is known. */
  about: string | null;
  /** The folder the new session starts in. */
  cwd: string;
  /** The topic's sessions so far, oldest first. */
  sessions: Pick<TopicSession, "provider" | "session" | "joined" | "left">[];
  /** Your words, as typed; empty for none. */
  words: string;
  /** The card your words answer, when they are an answer. */
  card?: Card;
  /** The topic's other open cards. */
  others: Card[];
}

/** One open card in a line: its id, its kind and its first line. */
function openCardLine(c: Card): string {
  const kind = c.origin === "owner" ? "words the user sent" : c.kind ?? "message";
  const first = cardFirstLine(c);
  // Your own words go as typed; an agent's are data.
  return `- ${c.id} · ${kind} · ${c.origin === "owner" ? first : agentText(first)}`;
}

/** The brief of a new session on a topic whose sessions are gone, written by Whistle, not by a model. */
export function continueBrief(s: ContinueSource): string {
  const lines = [
    "The user is continuing a topic in Whistle, the user's inbox for agent sessions. The session that worked on it is gone, and the topic is now yours.",
    "",
    "The topic:",
    `- title: "${agentText(s.topic.title)}" (topic ${s.topic.id})`,
  ];
  if (s.about?.trim()) lines.push(`- what it was about: ${agentText(s.about.trim())}`);
  lines.push(`- folder: ${s.cwd}`);
  if (s.sessions.length) {
    lines.push("", "The sessions before you, oldest first:");
    for (const x of s.sessions) {
      const id = x.session ? `session ${x.session}` : "session id not known";
      lines.push(`- ${x.provider || "an agent"}, ${id}: joined ${x.joined}, ${x.left ? `left ${x.left}` : "no longer running"}`);
    }
  }
  if (s.card) {
    lines.push("", "The user's words answer a card that is still open on the topic. The user's answer, as typed:", s.words || "(no words: pictures only)");
    lines.push("", `The card it answers, in full (card ${s.card.id}):`, "", ...cardText(s.card));
  } else if (s.words.trim()) lines.push("", "The user's words:", s.words);
  if (s.others.length) {
    lines.push("", s.card ? "The topic's other open cards:" : "The topic's open cards:");
    for (const c of s.others) lines.push(openCardLine(c));
    lines.push("Whistle hands them to you once it sees this session: the user's answers on them come to you, and you can reply on them with `whistle reply ID \"…\"`.");
  }
  lines.push("", "`whistle topic` prints this topic with its recent history and the user's answers, and `whistle show ID` prints one card in full.");
  return lines.join("\n");
}

// ---- the launch file's topic, and the topic file made in the new pane ----

const str = (v: unknown) => typeof v === "string";

/** The launch file's topic, or undefined when it has none or it is not one this program wrote. */
export function readLaunchTopic(v: unknown): LaunchTopic | undefined {
  if (!v || typeof v !== "object") return undefined;
  const t = v as Record<string, any>;
  // A topic with no way to name where it came from is still made, with no link.
  const from = readFrom(t.from) ?? {};
  if (!str(t.title) || !str(t.cwd)) return undefined;
  const ws = t.workspace;
  const workspace = ws && Number.isInteger(ws.id) && str(ws.name) ? { id: ws.id as number, name: ws.name as string } : null;
  const p = t.preset;
  const preset = p && str(p.name) && isAgent(p.agent) && str(p.model) && str(p.effort)
    ? { name: p.name, agent: p.agent, model: p.model, effort: p.effort } : undefined;
  // A join that is not a plain id is no join, and no topic: a new topic made in its place would be the same topic twice.
  if (t.join !== undefined && !(str(t.join) && ID_RE.test(t.join))) return undefined;
  return { title: t.title, from, workspace, cwd: t.cwd, ...(preset && { preset }), ...(t.join !== undefined && { join: t.join as string }) };
}

/** In the new pane, before it becomes the agent: the new topic's file, with this pane as its session (the
 * session id completes it when the session is seen, as for any session). Best effort and short: the store's
 * lock is waited on for `waitMs` at most, and the caller starts the agent whatever this does. */
export function makeLaunchTopic(state: string, launch: Launch, pane: number, now = new Date(), waitMs = 400): Topic | null {
  const t = launch.topic;
  if (!t) return null;
  const asker: Asker = { pane, headless: null, provider: launch.agent, session: null, workspace: t.workspace, cwd: t.cwd, title: null };
  // A topic continued: this pane joins its file, and the sessions before it are marked as having left.
  if (t.join) return new TopicStore(state).continueOn(t.join, asker, t.preset, now, waitMs);
  return new TopicStore(state).spawn(asker, t.title || basename(t.cwd), t.from, t.preset, now, waitMs);
}
