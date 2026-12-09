// Independent tests of the one-time reply reminder for Codex and Antigravity (docs/reference.md
// "Native tools for Codex and Antigravity", README "Teach your agents", and each provider's hook
// contract: Codex UserPromptSubmit `session_id`/`turn_id`/`prompt` and Stop `stop_hook_active`, answered
// by `{"decision":"block","reason":…}`; Antigravity PreInvocation `conversationId`/`lastUserInput` and Stop
// `continuationActive`/`executionNum`/`terminationReason`/`error`, answered by `{"decision":"continue",…}`).
// Every run is the real `whistle hook …` process against a temporary state folder and the fake Corgi; the
// user's side of a card is played through the store, as the tab would. Expectations come from those
// documents, not the code.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CardStore, type Asker, type Card } from "./cards";
import { cleanup, FAKE_CORGI, listJson, tmpDir } from "../test/helpers";

const EXE = resolve(import.meta.dir, "..", "whistle");
const dirs: string[] = [];
const dir = () => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach(cleanup));

type Agent = "codex" | "antigravity";

/** One isolated home: its state folder, its store, and `whistle hook ACTION --agent AGENT` runs in it. */
function home() {
  const h = dir();
  const state = join(h, "state");
  const plan = join(h, "plan.json");
  writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: listJson({}), stderr: "" } }));
  const store = new CardStore(state);
  async function hook(args: string[], stdin: string, o: { state?: string } = {}) {
    const p = Bun.spawn([EXE, "hook", ...args], {
      cwd: h,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: h,
        XDG_STATE_HOME: join(h, "xdg-state"),
        XDG_CONFIG_HOME: join(h, "xdg-config"),
        WHISTLE_STATE: o.state ?? state,
        WHISTLE_CORGI_BIN: FAKE_CORGI,
        FAKE_CORGI_PLAN: plan,
        FAKE_CORGI_LOG: join(h, "corgi.log"),
      },
      stdin: new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => p.kill(9), 15_000);
    try {
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { stdout, stderr, code };
    } finally {
      clearTimeout(timer);
    }
  }
  return { state, store, hook };
}

/** A card this thread filed, on which the user's last message asks for a reply. */
function waitingCard(store: CardStore, from: Asker): Card {
  const card = store.file({
    created: new Date(Date.now() - 60_000).toISOString(),
    from,
    kind: "direction",
    question: "Which map style?",
    options: [
      { label: "A", line: "flat colours" },
      { label: "B", line: "shaded relief" },
    ],
    pick: { label: "B", why: "it reads better" },
    blocks: "",
    pictures: [],
    ships_unless: false,
  } as any);
  expect(store.say(card.id, "Why not flat colours?", { wantsReply: true }, new Date(Date.now() - 30_000)).ok).toBe(true);
  return card;
}

/** The card's message as it reaches the thread, its last line asking for a reply on the card. */
const message = (id: string) => `[whistle card ${id}] Why not flat colours?\n(Reply on the card, not here: whistle reply ${id} "…")`;

const asker = (provider: Agent, session: string): Asker => ({ pane: null, headless: null, provider, session, workspace: null, cwd: "/w", title: null });

/** The provider's hook events, as its documentation gives them. Antigravity omits false and zero fields. */
const events = {
  codex: {
    prompt: (session: string, prompt: string, turn = "turn-1") => ({ session_id: session, turn_id: turn, hook_event_name: "UserPromptSubmit", cwd: "/w", prompt }),
    stop: (session: string, over: object = {}, turn = "turn-1") => ({ session_id: session, turn_id: turn, hook_event_name: "Stop", cwd: "/w", stop_hook_active: false, ...over }),
  },
  antigravity: {
    prompt: (session: string, prompt: string) => ({ conversationId: session, workspacePaths: ["/w"], invocationNum: 0, lastUserInput: prompt }),
    stop: (session: string, over: object = {}) => ({ conversationId: session, workspacePaths: ["/w"], terminationReason: "NO_TOOL_CALL", fullyIdle: true, ...over }),
  },
};
const decision = { codex: "block", antigravity: "continue" } as const;

describe("a card's message that asks for a reply", () => {
  for (const agent of ["codex", "antigravity"] as const)
    test(`${agent}: the turn's stop prints exactly one ${decision[agent]} decision naming the card, and the next stop prints nothing`, async () => {
      const { store, hook } = home();
      const card = waitingCard(store, asker(agent, "sess-A"));
      const ev = events[agent];

      const remembered = await hook(["prompt", "--agent", agent], JSON.stringify(ev.prompt("sess-A", message(card.id))));
      expect(remembered).toEqual({ stdout: "", stderr: "", code: 0 });

      const first = await hook(["stop", "--agent", agent], JSON.stringify(ev.stop("sess-A")));
      expect(first.code).toBe(0);
      const lines = first.stdout.trimEnd().split("\n");
      expect(lines.length).toBe(1);
      const out = JSON.parse(lines[0]);
      expect(Object.keys(out).sort()).toEqual(["decision", "reason"]);
      expect(out.decision).toBe(decision[agent]);
      expect(out.reason).toContain(card.id);

      const second = await hook(["stop", "--agent", agent], JSON.stringify(ev.stop("sess-A")));
      expect(second).toMatchObject({ stdout: "", code: 0 });
    }, 30_000);
});

describe("nothing is printed, and the card is forgotten, when", () => {
  type Case = { agent: Agent; before?: (store: CardStore, card: Card) => void; stop?: object; stopTurn?: string; after?: (store: CardStore, card: Card) => void };
  const again = (store: CardStore, card: Card) => expect(store.say(card.id, "And the legend?", { wantsReply: true }).ok).toBe(true);
  const cases: Record<string, Case> = {
    "Codex is already continuing the turn for a stop hook": { agent: "codex", stop: { stop_hook_active: true } },
    "Antigravity is already continuing the turn for a stop hook": { agent: "antigravity", stop: { continuationActive: true, executionNum: 1 } },
    "the user cancelled the Antigravity turn": { agent: "antigravity", stop: { terminationReason: "USER_CANCELED" } },
    "the Antigravity turn failed": { agent: "antigravity", stop: { terminationReason: "ERROR", error: "model unavailable" } },
    "the Codex stop belongs to a later turn than the prompt": { agent: "codex", stopTurn: "turn-2" },
    "the thread already replied on the card": {
      agent: "codex",
      before: (store, card) => expect(store.reply(card.id, { text: "Flat colours lose the hills." }, card.from!, new Date()).ok).toBe(true),
      after: again,
    },
    "the card was resolved": { agent: "antigravity", before: (store, card) => expect(store.resolve(card.id).ok).toBe(true) },
    "the card was withdrawn": { agent: "codex", before: (store, card) => expect(store.withdraw(card.id).ok).toBe(true) },
  };
  for (const [what, c] of Object.entries(cases))
    test(what, async () => {
      const { store, hook } = home();
      const card = waitingCard(store, asker(c.agent, "sess-A"));
      const prompt = c.agent === "codex" ? events.codex.prompt("sess-A", message(card.id)) : events.antigravity.prompt("sess-A", message(card.id));
      expect((await hook(["prompt", "--agent", c.agent], JSON.stringify(prompt))).stdout).toBe("");
      c.before?.(store, card);

      const stop = c.agent === "codex" ? events.codex.stop("sess-A", c.stop, c.stopTurn) : events.antigravity.stop("sess-A", c.stop);
      expect(await hook(["stop", "--agent", c.agent], JSON.stringify(stop))).toMatchObject({ stdout: "", code: 0 });

      // Whatever the card does next, it was forgotten at that stop: an ordinary stop now says nothing.
      c.after?.(store, card);
      const plain = c.agent === "codex" ? events.codex.stop("sess-A") : events.antigravity.stop("sess-A");
      expect(await hook(["stop", "--agent", c.agent], JSON.stringify(plain))).toMatchObject({ stdout: "", code: 0 });
    }, 30_000);
});

describe("sessions", () => {
  test("do not see each other's remembered cards, across sessions or across providers", async () => {
    const { store, hook } = home();
    const card = waitingCard(store, asker("codex", "same-id"));
    expect((await hook(["prompt", "--agent", "codex"], JSON.stringify(events.codex.prompt("same-id", message(card.id))))).stdout).toBe("");

    expect(await hook(["stop", "--agent", "codex"], JSON.stringify(events.codex.stop("other-session")))).toMatchObject({ stdout: "", code: 0 });
    expect(await hook(["stop", "--agent", "antigravity"], JSON.stringify(events.antigravity.stop("same-id")))).toMatchObject({ stdout: "", code: 0 });

    // Neither of those consumed it: its own session's stop still reminds.
    const own = await hook(["stop", "--agent", "codex"], JSON.stringify(events.codex.stop("same-id")));
    expect(JSON.parse(own.stdout).reason).toContain(card.id);
  }, 30_000);
});

describe("the hook stays quiet and exits 0", () => {
  test("on input that is not JSON, an unknown agent, a missing --agent, and a stop with nothing remembered or no state folder", async () => {
    const { store, state, hook } = home();
    const card = waitingCard(store, asker("codex", "sess-A"));
    const prompt = JSON.stringify(events.codex.prompt("sess-A", message(card.id)));
    const runs = [
      await hook(["prompt", "--agent", "codex"], "{not json"),
      await hook(["stop", "--agent", "codex"], "{not json"),
      await hook(["prompt", "--agent", "gemini"], prompt),
      await hook(["stop", "--agent", "gemini"], JSON.stringify(events.codex.stop("sess-A"))),
      await hook(["prompt"], prompt),
      await hook(["stop"], JSON.stringify(events.codex.stop("sess-A"))),
      await hook(["stop", "--agent", "codex"], JSON.stringify(events.codex.stop("sess-A"))),
      await hook(["stop", "--agent", "antigravity"], JSON.stringify(events.antigravity.stop("sess-A")), { state: join(state, "never-made") }),
    ];
    for (const r of runs) expect(r).toMatchObject({ stdout: "", code: 0 });
  }, 60_000);
});
