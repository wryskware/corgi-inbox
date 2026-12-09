#!/usr/bin/env bun
// Seeds a state folder and a fake-corgi plan for driving the tab by hand
// (test/pty_drive.py). usage: bun test/seed_screens.ts DIR
// Writes DIR/state (cards), DIR/plan.json (what the fake `corgi` answers) and
// DIR/env (the variables to run with).
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CardStore, type Asker, type NewCard } from "../src/cards";
import { BUILTIN } from "../src/presets";

const dir = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw Error("usage: bun test/seed_screens.ts DIR");
const state = join(dir, "state");
mkdirSync(state, { recursive: true });
const ws = { id: 1, name: "cubarium", cwd: join(dir, "cubarium") };
mkdirSync(ws.cwd, { recursive: true });

const threads = [
  { pane: 7, title: "Lake drawdown planning brief", status: "working", section: "working" },
  { pane: 8, title: "Weekly progress check-in", status: "idle", section: "idle" },
  { pane: 9, title: "Rig export", status: "done", section: "ready" },
  { pane: 10, title: "Shader cleanup", status: "working", section: "working" },
  { pane: 11, title: "Audio bus", status: "idle", section: "idle" },
  { pane: 12, title: "Old notes", status: "idle", section: "idle" },
];
const asker = (pane: number): Asker => ({
  pane,
  headless: null,
  provider: "claude",
  session: `s-${pane}`,
  workspace: { id: 1, name: ws.name },
  cwd: ws.cwd,
  title: threads.find(t => t.pane === pane)!.title,
});
const minutes = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const store = new CardStore(state);
const base = (over: Partial<NewCard>): NewCard => ({
  created: minutes(10),
  from: null,
  kind: null,
  question: "",
  options: [],
  pick: null,
  blocks: "",
  pictures: [],
  ships_unless: false,
  ...over,
});

store.file(
  base({
    created: minutes(12),
    from: asker(7),
    kind: "direction",
    priority: "high",
    blocks: "spillway sizing",
    question:
      "Should the drawdown stop at the old shoreline, or keep going until the inlet runs dry? The second gives a longer event but leaves the east marsh without water for a season.",
    options: [
      { label: "Shoreline", line: "stop at the old shoreline: short event, marsh stays wet" },
      { label: "Inlet", line: "run to the inlet: long event, marsh dries for one season" },
    ],
    pick: { label: "Inlet", why: "the dry marsh is what makes next season's regrowth visible" },
    pictures: [join(dir, "cubarium", "renders", "drawdown-east-marsh-at-dawn-with-the-long-path-name-v3.png")],
    messages: [
      { at: minutes(9), from: "owner", text: "Inlet, but does the marsh come back by itself or does it need the player?", wants_reply: true, reached: true, sent_to: "cubarium · Lake drawdown planning brief (pane:7)" },
      { at: minutes(6), from: "agent", text: "By itself after one wet season. The player can speed it up by reopening the north sluice. Should that be hinted, or left to find?" },
    ],
  }),
);
store.file(base({ created: minutes(40), from: asker(7), kind: "look", question: "Which of the three reed colours for the drained bed?", options: [{ label: "A", line: "ochre" }, { label: "B", line: "grey-green" }], pick: { label: "A", why: "reads as dry" } }));
store.file(base({ created: minutes(120), from: asker(7), kind: "look", priority: "low", question: "Fog over the dry bed at dawn: keep or drop?", options: [{ label: "keep", line: "" }, { label: "drop", line: "" }], pick: { label: "keep", why: "mood" } }));
store.file(base({ created: minutes(60), from: asker(8), kind: "direction", question: "Cut the second boss from the demo, or keep it unfinished?", options: [{ label: "cut", line: "" }, { label: "keep", line: "" }], pick: { label: "cut", why: "time" } }));
store.file(base({ created: minutes(180), from: asker(8), kind: "chore", question: "Close the editor so the asset bake can lock its files" }));
store.file(base({ created: minutes(300), from: asker(8), kind: "look", question: "Water tint: bluer?", options: [{ label: "bluer", line: "" }, { label: "as is", line: "" }], pick: { label: "bluer", why: "matches the sky" }, ships_unless: true }));
// An owner's card the dispatcher answered, with its proposals as a restart reads them.
store.file(
  base({
    created: minutes(3),
    origin: "owner",
    party: "dispatcher",
    turn: "owner",
    question: "we need a proper save system: slots plus autosave. where does that go?",
    messages: [
      {
        at: minutes(2),
        from: "dispatcher",
        text: "No running thread covers saving. The closest is Weekly progress check-in, which lists it as unplanned. I would start a thread for it.",
        model: "claude-sonnet-5-5",
        effort: "medium",
        proposals: [
          { kind: "new_thread", workspace: 1, workspace_name: ws.name, cwd: ws.cwd, preset: BUILTIN.presets[2], text: "we need a proper save system: slots plus autosave. where does that go?", verbatim: true, reason: "planning a new system" },
          { kind: "forward", thread: "pane:8", title: "Weekly progress check-in", text: "we need a proper save system: slots plus autosave. where does that go?", verbatim: true, reason: "it holds the unplanned list" },
        ] as any,
      },
    ],
  }),
);

const agent = (t: (typeof threads)[number]) => ({ pane: t.pane, headless: null, title: t.title, provider: "claude", section: t.section, needs_input: false, unread: false, status: t.status, detail: "" });
const watchLine = JSON.stringify({ running: true, workspaces: [{ id: 1, name: ws.name, agents: threads.map(agent) }] }) + "\n";
const list = JSON.stringify({
  ok: true,
  result: {
    panes: threads.map(t => ({ id: t.pane, tab: t.pane, workspace: 1, cwd: ws.cwd, agent: { provider: "claude", session: `s-${t.pane}`, name: t.title, state: t.status } })),
    workspaces: [ws],
    headless_sessions: [],
  },
  viewers: [{ id: 42, workspace: 1, pane: 1, active: 5 }],
});
const plan = {
  watch: { code: 0, stdout: watchLine, hold_ms: 60_000 },
  list: { code: 0, stdout: list },
  message: { code: 0, stdout: "delivered\n" },
};
writeFileSync(join(dir, "plan.json"), JSON.stringify(plan));
const corgi = resolve(import.meta.dir, "fake-corgi");
writeFileSync(
  join(dir, "env"),
  [
    `WHISTLE_STATE=${state}`,
    `WHISTLE_CORGI_BIN=${corgi}`,
    `WHISTLE_MODEL=fake`,
    `WHISTLE_PRESETS=${join(dir, "no-presets.json")}`,
    `FAKE_CORGI_PLAN=${join(dir, "plan.json")}`,
    `FAKE_CORGI_LOG=${join(dir, "corgi.log")}`,
    `CORGI_PANE=1`,
  ].join("\n") + "\n",
);
console.log(dir);
