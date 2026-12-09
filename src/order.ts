//! Order and views: pure functions over cards, for the screen. Nothing here
//! reads a file or the clock.
//!
//! The queue supplies each card's topic key. Without topics the default,
//! `groupKey`, works from the card alone (`provider:session` when the asker's
//! conversation is known, else `pane:N`, `headless:N` or `cwd:PATH`). The screen
//! may also use the live thread's key for a session without a topic file.
import type { Asker, Card } from "./cards";

/** Ranks, best first. Only types are imported from cards.ts, which imports this file. */
const PRIORITY_RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };
const KIND_RANK: Record<string, number> = { approval: 0, chore: 1, direction: 2, look: 3, report: 4 };

/** The group of cards whose party is the dispatcher. */
export const YOU_ASKED = "you";

export type Sort = "thread" | "priority" | "kind" | "age" | "workspace";
export const SORTS: Sort[] = ["thread", "priority", "kind", "age", "workspace"];

export type CardView = { all: true } | { workspace: number } | { thread: string };

export interface Group {
  /** The thread's key, `YOU_ASKED`, `all` for a flat sort, or `WORKSPACE/THREAD` for the workspace sort. */
  key: string;
  /** The thread's title when it asked, "You asked", or "" for a flat sort. */
  label: string;
  workspace: { id: number; name: string } | null;
  cards: Card[];
}

export type KeyOf = (c: Card) => string;

/** Open, the owner's move, and not a shipped pick (those wait on nobody). */
export function waitsOnOwner(c: Card): boolean {
  return c.turn === "owner" && !c.ships_unless;
}

/** The card's group, from the card alone. */
export function groupKey(c: Card): string {
  const f = c.from;
  if (!f || c.party === "dispatcher") return YOU_ASKED;
  return askerKey(f);
}

export function askerKey(f: Asker): string {
  if (f.session) return `${f.provider ?? "?"}:${f.session}`;
  if (f.pane !== null && f.pane !== undefined) return `pane:${f.pane}`;
  if (f.headless !== null && f.headless !== undefined) return `headless:${f.headless}`;
  return `cwd:${f.cwd}`;
}

const created = (c: Card) => {
  const t = Date.parse(c.created);
  return Number.isFinite(t) ? t : Infinity;
};
const byId = (a: Card, b: Card) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const prio = (c: Card) => PRIORITY_RANK[c.priority] ?? 1;
const kindRank = (c: Card) => (c.kind ? (KIND_RANK[c.kind] ?? 5) : 5);

/** Priority (high, normal, low), then kind (approval, chore, direction, look, report, none), then the oldest, then id. */
export function rankCompare(a: Card, b: Card): number {
  return prio(a) - prio(b) || kindRank(a) - kindRank(b) || created(a) - created(b) || byId(a, b);
}

function kindCompare(a: Card, b: Card): number {
  return kindRank(a) - kindRank(b) || prio(a) - prio(b) || created(a) - created(b) || byId(a, b);
}

function ageCompare(a: Card, b: Card): number {
  return created(a) - created(b) || byId(a, b);
}

function label(c: Card): string {
  if (!c.from || c.party === "dispatcher") return "You asked";
  return askerTitle(c.from);
}

export function askerTitle(f: Asker): string {
  return f.title?.trim() || (f.pane !== null ? `pane ${f.pane}` : f.headless !== null ? `headless ${f.headless}` : f.cwd);
}

/** Cards grouped by `keyOf`, ranked within each group, groups ordered by their best card. */
function byThread(cards: Card[], keyOf: KeyOf, keyPrefix = ""): Group[] {
  const m = new Map<string, Card[]>();
  for (const c of cards) {
    const k = keyOf(c);
    m.set(k, [...(m.get(k) ?? []), c]);
  }
  const out: Group[] = [...m].map(([k, cs]) => {
    cs.sort(rankCompare);
    return { key: keyPrefix + k, label: label(cs[0]), workspace: cs[0].from?.workspace ?? null, cards: cs };
  });
  return out.sort((a, b) => rankCompare(a.cards[0], b.cards[0]));
}

/** The cards as the screen lists them. `thread` (the default) groups by
 * thread; `priority`, `kind` and `age` are one flat list; `workspace` groups
 * by workspace (by name, cards with none last), then by thread. No group is empty. */
export function groups(cards: Card[], sort: Sort = "thread", keyOf: KeyOf = groupKey, workspaceOf = (c: Card) => c.from?.workspace ?? null): Group[] {
  if (!cards.length) return [];
  const flat = (cmp: (a: Card, b: Card) => number): Group[] => [{ key: "all", label: "", workspace: null, cards: [...cards].sort(cmp) }];
  switch (sort) {
    case "priority":
      return flat(rankCompare);
    case "kind":
      return flat(kindCompare);
    case "age":
      return flat(ageCompare);
    case "workspace": {
      const ws = new Map<string, { ws: Group["workspace"]; cards: Card[] }>();
      for (const c of cards) {
        const w = workspaceOf(c);
        const k = w ? `ws:${w.id}` : "ws:none";
        if (!ws.has(k)) ws.set(k, { ws: w, cards: [] });
        ws.get(k)!.cards.push(c);
      }
      const order = [...ws].sort(([, a], [, b]) => {
        if (!a.ws || !b.ws) return a.ws ? -1 : b.ws ? 1 : 0;
        return a.ws.name.localeCompare(b.ws.name) || a.ws.id - b.ws.id;
      });
      return order.flatMap(([k, w]) => byThread(w.cards, keyOf, `${k}/`).map(g => ({ ...g, workspace: w.ws })));
    }
    default:
      return byThread(cards, keyOf);
  }
}

/** The card to focus after an answer: the current group's best card that
 * waits on the owner, unless a high card elsewhere outranks it; with nothing
 * left in the current group, the best card of the best group. */
export function nextCard(cards: Card[], currentGroup: string | null, keyOf: KeyOf = groupKey): Card | null {
  const waiting = cards.filter(waitsOnOwner).sort(rankCompare);
  const best = waiting[0];
  if (!best) return null;
  const mine = currentGroup === null ? undefined : waiting.find(c => keyOf(c) === currentGroup);
  if (!mine) return best;
  return best.priority === "high" && keyOf(best) !== currentGroup ? best : mine;
}

/** Whether a card is in the view: everything, one workspace, or one thread. */
export function inView(c: Card, view: CardView, keyOf: KeyOf = groupKey): boolean {
  if ("all" in view) return true;
  if ("workspace" in view) return c.from?.workspace?.id === view.workspace;
  return keyOf(c) === view.thread;
}
