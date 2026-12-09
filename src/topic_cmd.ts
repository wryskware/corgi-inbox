//! `whistle topic [ID] [--json]`: a topic, printed to the agent that asks. Read-only: it makes no topic,
//! takes no lock, puts back no stale claim and changes no card, so it works on a state folder it cannot write.
//!
//! JSON (`--json`):
//!   on no topic yet  →  { "topic": null }
//!   otherwise        →  { "topic": Topic, "you": number | null, "from": { "topic": { "id", "title" } | null, "card": string | null } | null,
//!                         "open": Card[], "history": [{ "status", "closed_at", "answer", "card" }] }
//!   `topic` is the file as read (`Topic` in topics.ts, its title cleaned); `you` is the index in
//!   `topic.sessions` of the caller's session; `from.topic.title` is null when that topic's file cannot
//!   be read. `open` is the topic's open cards, oldest first, as `mine --json` prints them. `history` is
//!   its last 10 closed cards, oldest first by when they closed; `status` is "resolved" or "withdrawn",
//!   `answer` the user's last words on the card, whole, or null.
import { ID_RE, headline, sameAsker, type Asker, type Card } from "./cards";
import { cleanTitle, TopicStore, topicForCard, type Topic, type TopicSession } from "./topics";
import { ago } from "./threads";
import type { CliIO } from "./ask";
import { sendable } from "./tui/text";

/** How many closed cards the history shows. */
export const HISTORY = 10;
/** An answer longer than this many lines, or characters, is cut. */
const ANSWER_LINES = 6;
const ANSWER_CHARS = 800;

export const topicUsage = `whistle topic [ID] [--json]
    Prints a topic: its title and id, whether it is closed, the topic it was started
    from, its sessions (which one is you), its open cards and whose turn each is, and
    its recent history: the last ${HISTORY} closed cards with the user's answer on each.
    With no ID it is this session's own topic, the one its cards are filed on.
    Use it when you were started on a topic that existed before you, or to see what
    the user already answered on your topic before you ask again. It changes nothing.
    Claude threads have it as the native tool whistle_topic.
    --json         the same as data`;

const NO_TOPIC = "You are on no topic yet: your first card or report (whistle ask, whistle report) makes one.";

export async function topicCommand(argv: string[], io: CliIO, whoAsked: () => Promise<Asker>, now: number): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    io.out(topicUsage + "\n");
    return 0;
  }
  const json = argv.includes("--json");
  const ids = argv.filter(a => a !== "--json");
  if (ids.length > 1 || ids.some(a => a.startsWith("-"))) {
    io.err(`usage: whistle topic [ID] [--json]\n`);
    return 2;
  }
  const id = ids[0];
  if (id !== undefined && !ID_RE.test(id)) {
    io.err(`whistle topic: "${cleanTitle(id)}" is not a topic id\n`);
    return 2;
  }
  const store = new TopicStore(io.store.dir);
  const topics = store.all();
  const me = await whoAsked();
  let topic: Topic | null;
  if (id !== undefined) {
    topic = topics.find(t => t.id === id) ?? null;
    if (!topic) {
      io.err(`whistle topic: no topic ${id}: \`whistle topic\` prints this session's own\n`);
      return 1;
    }
  } else topic = store.filingTopic(me);
  if (!topic) {
    io.out(json ? JSON.stringify({ topic: null }, null, 1) + "\n" : NO_TOPIC + "\n");
    return 0;
  }
  const on = (c: Card) => topicForCard(c, topics).topic?.id === topic.id;
  const open = io.store
    .openAsIs()
    .filter(on)
    .sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
  const history = io.store
    .archived()
    .filter(on)
    .map(card => ({ card, status: card.withdrawn_at ? ("withdrawn" as const) : ("resolved" as const), closed_at: closedAt(card) }))
    .sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at))
    .slice(-HISTORY);
  const you = topic.sessions.findIndex(s => sameAsker(s, me));
  const fromTopic = topic.from?.topic ? (topics.find(t => t.id === topic.from!.topic) ?? null) : null;
  if (json) {
    io.out(
      JSON.stringify(
        {
          topic,
          you: you < 0 ? null : you,
          from: topic.from
            ? { topic: topic.from.topic ? { id: topic.from.topic, title: fromTopic?.title ?? null } : null, card: topic.from.card ?? null }
            : null,
          open,
          history: history.map(h => ({ status: h.status, closed_at: h.closed_at, answer: answerOf(h.card), card: h.card })),
        },
        null,
        1,
      ) + "\n",
    );
    return 0;
  }
  const out: string[] = [];
  out.push(`topic: ${topic.title}  (${topic.id})`);
  out.push(topic.closed_at ? `closed since ${when(topic.closed_at, now)}` : `open, since ${when(topic.created, now)}`);
  if (topic.from) {
    const parts: string[] = [];
    if (topic.from.topic) parts.push(fromTopic ? `the topic "${fromTopic.title}" (${topic.from.topic})` : `the topic ${topic.from.topic}`);
    if (topic.from.card) parts.push(`card ${topic.from.card}`);
    out.push(`started from ${parts.join(", ")}`);
  }

  out.push("", `sessions, oldest first:`);
  if (!topic.sessions.length) out.push("  none");
  topic.sessions
    .map((s, i) => ({ s, i }))
    .sort((a, b) => Date.parse(a.s.joined) - Date.parse(b.s.joined))
    .forEach(({ s, i }) => out.push(sessionLine(s, now, i === you)));

  out.push("", open.length ? `open cards, oldest first:` : "open cards: none");
  for (const c of open) out.push(openLine(c, me));
  if (open.length) out.push("  `whistle show ID` prints one in full, with its messages.");

  out.push("", history.length ? `recent history, the last ${history.length === 1 ? "closed card" : `${history.length} closed cards`}, oldest first:` : "recent history: no closed cards");
  for (const h of history) {
    out.push(`  ${h.card.id}  ${kindOf(h.card)}  ${h.status} ${when(h.closed_at, now)}`);
    out.push(`    ${firstLine(h.card)}`);
    const answer = answerOf(h.card);
    out.push(answer === null ? `    the user: (no answer)` : `    the user: ${cutAnswer(answer, h.card.id)}`);
  }
  io.out(out.join("\n") + "\n");
  return 0;
}

function when(iso: string, now: number): string {
  return `${iso} (${ago(now - Date.parse(iso))} ago)`;
}

function closedAt(c: Card): string {
  const at = c.withdrawn_at ?? c.resolved_at ?? c.answered_at;
  return at && Number.isFinite(Date.parse(at)) ? at : c.created;
}

function kindOf(c: Card): string {
  return (c.kind ?? (c.origin === "owner" ? "user's" : "-")).padEnd(9);
}

/** A card's first line. An agent's card is another session's text: data here, cleaned of control characters and
 * escape sequences as a brief's is. A card the user opened is the user's own words, which go as given. */
function firstLine(c: Card): string {
  const first = headline(c).split("\n")[0];
  return c.origin === "owner" ? first : sendable(first);
}

/** The user's last words on a card, or null. */
function answerOf(c: Card): string | null {
  const last = c.messages.filter(m => m.from === "owner").at(-1);
  return last ? last.text : (c.answer ?? null);
}

/** An answer as `show` prints a message's text, cut to a few lines. */
function cutAnswer(text: string, id: string): string {
  let lines = text.split("\n");
  let cut = false;
  if (lines.length > ANSWER_LINES) {
    lines = lines.slice(0, ANSWER_LINES);
    cut = true;
  }
  let body = lines.join("\n");
  if (body.length > ANSWER_CHARS) {
    body = body.slice(0, ANSWER_CHARS) + "…";
    cut = true;
  }
  if (cut) body += `\n(cut: \`whistle show ${id}\` prints it whole)`;
  return body
    .split("\n")
    .map((l, i) => (i ? "      " + l : l))
    .join("\n");
}

function sessionLine(s: TopicSession, now: number, isYou: boolean): string {
  const who = `${cleanTitle(s.provider ?? "") || "an agent"} ${cleanTitle(s.session ?? "") || "(no session id yet)"}`;
  const where = s.pane !== null ? `pane ${s.pane}` : s.headless !== null ? `headless ${s.headless}` : null;
  const named = [cleanTitle(s.workspace?.name ?? ""), cleanTitle(s.title ?? "") && `"${cleanTitle(s.title ?? "")}"`, where].filter(Boolean).join(" · ");
  const time = `joined ${when(s.joined, now)}${s.left ? `, left ${when(s.left, now)}` : ""}`;
  return `  ${who}${named ? `  ${named}` : ""}\n    in ${cleanTitle(s.cwd)} · ${time}${isYou ? "  (this is you)" : ""}`;
}

function openLine(c: Card, me: Asker): string {
  const turn =
    c.turn === "owner"
      ? "the user's turn"
      : c.turn === "agent"
        ? c.from && c.party === "thread" && sameAsker(c.from, me)
          ? "your turn"
          : "its agent's turn"
        : "with the dispatcher";
  const shipped = c.ships_unless ? "  (shipped unless the user objects)" : "";
  return `  ${c.id}  ${kindOf(c)}  ${turn.padEnd(16)} ${firstLine(c)}${shipped}`;
}
