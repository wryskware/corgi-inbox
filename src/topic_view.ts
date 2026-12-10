//! The open topic reads its timeline from closed cards and session membership.
//! Line keys survive a reload, so a new arrival cannot inherit the selection.
import type { Card } from "./cards";
import type { Thread } from "./threads";
import { cleanTitle, type Topic } from "./topics";

export interface TopicContent {
  /** A thread was started on this topic and its pane has yet to appear. */
  starting?: boolean;
  key: string;
  title: string;
  topic?: Topic;
  lead: Thread | null;
  liveCount: number;
  cards: Card[];
}

/** `link`: the key of the topic an event opens (a topic started from this one, or the one it was started from); none
 * when that topic cannot be found, and the line is plain. */
export type HistoryLine =
  | { key: string; at: string; card: Card }
  | { key: string; at: string; event: string; link?: string };

/** One side of a link between two topics, as the open topic's history shows it. */
export interface TopicLink {
  /** "from": this topic was started from `title`; "to": a topic, `title`, was started from this one. */
  side: "from" | "to";
  /** The topic file that holds the link: the one started from the other. */
  id: string;
  at: string;
  title: string;
  /** The other topic's key, when it can be found. */
  open?: string;
}

export function linkLine(l: TopicLink): HistoryLine {
  const event = l.side === "from" ? `started from ${l.title}` : `started a topic: ${l.title}`;
  return { key: `link:${l.side}:${l.id}`, at: l.at, event, ...(l.open && { link: l.open }) };
}

export function topicHistory(cards: Card[], topic?: Topic, links: TopicLink[] = []): HistoryLine[] {
  const lines: HistoryLine[] = cards.map(card => ({
    key: "history:" + card.id,
    at: card.withdrawn_at ?? card.resolved_at ?? card.answered_at ?? card.created,
    card,
  }));
  for (const s of topic?.sessions.slice(1) ?? []) {
    const name = s.preset?.name || s.title || s.provider || "session";
    const key = `session:${s.provider}:${s.session ?? s.pane ?? s.headless}:${s.joined}`;
    lines.push({ key: key + ":join", at: s.joined, event: name + " joined" });
    if (s.left) lines.push({ key: key + ":leave", at: s.left, event: name + " left" });
  }
  lines.push(...links.map(linkLine));
  for (const m of topic?.merged ?? []) {
    lines.push({ key: "merged:" + m.id, at: m.at, event: `"${cleanTitle(m.title)}" merged in` });
  }
  // Where the topic was started from is its first line, whatever its time says.
  const first = (l: HistoryLine) => Number(!l.key.startsWith("link:from:"));
  return lines.sort((a, b) => first(a) - first(b) || Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key));
}

export interface TopicReading {
  title: string;
  showInput: boolean;
  selected: string | null;
  earlier: boolean;
  expanded: Set<string>;
  /** Bring the selection into view on the next draw after a navigation key. */
  reveal: boolean;
  /** The last message is shown whole. Until you ask for it, a long one is cut to what leaves the cards that wait in sight. */
  fullMessage: boolean;
}

export function topicLines(history: HistoryLine[], cards: Card[], earlier: boolean): string[] {
  const visible = earlier ? history : history.slice(-5);
  return [
    ...(history.length > 5 ? ["earlier"] : []),
    ...visible.filter(line => "card" in line || ("link" in line && line.link)).map(line => line.key),
    ...cards.map(c => "card:" + c.id),
  ];
}
