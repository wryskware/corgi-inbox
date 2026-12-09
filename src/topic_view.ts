//! The open topic reads its timeline from closed cards and session membership.
//! Line keys survive a reload, so a new arrival cannot inherit the selection.
import type { Card } from "./cards";
import type { Thread } from "./threads";
import type { Topic } from "./topics";

export interface TopicContent {
  key: string;
  title: string;
  topic?: Topic;
  lead: Thread | null;
  liveCount: number;
  cards: Card[];
}

export type HistoryLine =
  | { key: string; at: string; card: Card }
  | { key: string; at: string; event: string };

export function topicHistory(cards: Card[], topic?: Topic): HistoryLine[] {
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
  return lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key));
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
    ...visible.filter(line => "card" in line).map(line => line.key),
    ...cards.map(c => "card:" + c.id),
  ];
}
