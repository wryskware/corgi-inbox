// Small cards and threads for the screen's tests.
import type { Asker, Card } from "../src/cards";
import { thread } from "./helpers";
import type { Thread } from "../src/threads";

export function askerFor(t: Thread): Asker {
  return { pane: t.pane, headless: t.headless, provider: t.provider, session: t.session, workspace: t.workspace, cwd: t.cwd ?? "", title: t.title };
}

let n = 0;
export function agentCard(t: Thread, over: Partial<Card> = {}): Card {
  n++;
  return {
    id: `c${n}`,
    created: new Date(Date.parse("2026-12-08T09:00:00Z") + n * 1000).toISOString(),
    origin: "agent",
    party: "thread",
    from: askerFor(t),
    kind: "direction",
    priority: "normal",
    priority_by: "agent",
    question: `question ${n}?`,
    options: [
      { label: "A", line: "first" },
      { label: "B", line: "second" },
    ],
    pick: { label: "B", why: "because" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    messages: [],
    turn: "owner",
    ...over,
  };
}

export function ownerCard(over: Partial<Card> = {}): Card {
  n++;
  return {
    id: `o${n}`,
    created: new Date(Date.parse("2026-12-08T09:00:00Z") + n * 1000).toISOString(),
    origin: "owner",
    party: "dispatcher",
    from: null,
    kind: null,
    priority: "normal",
    priority_by: "agent",
    question: "where does this go?",
    options: [],
    pick: null,
    blocks: "",
    pictures: [],
    ships_unless: false,
    messages: [],
    turn: "owner",
    ...over,
  };
}

export const t7 = thread({ key: "pane:7", pane: 7, session: "s-7", title: "Lake drawdown" });
export const t8 = thread({ key: "pane:8", pane: 8, session: "s-8", title: "Weekly check-in", workspace: { id: 2, name: "other" } });
export const t9 = thread({ key: "pane:9", pane: 9, session: "s-9", title: "Rig export", section: "ready" });
export const t10 = thread({ key: "pane:10", pane: 10, session: "s-10", title: "Shader", status: "working", section: "working" });
