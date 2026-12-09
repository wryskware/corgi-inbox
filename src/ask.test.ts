import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TopicStore } from "./topics";
import type { CorgiRunner, RunResult } from "./corgi";
import { cleanup, listJson, tmpDir } from "../test/helpers";
import { runCardCommand, whoAsked, type CliIO } from "./ask";
import { CardStore } from "./cards";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});

const LIST = listJson({
  panes: [7, 8].map(p => ({ id: p, tab: p, workspace: 1, cwd: "/w", agent: { provider: "claude", session: `s-${p}`, name: `thread ${p}` } })),
  workspaces: [{ id: 1, name: "main", cwd: "/w" }],
});
const corgi: CorgiRunner = { run: async (): Promise<RunResult> => ({ code: 0, stdout: LIST, stderr: "" }) };

function setup() {
  const d = tmpDir();
  made.push(d);
  const store = new CardStore(d);
  const run = async (pane: number, cmd: string, argv: string[], stdin?: string) => {
    let out = "",
      err = "";
    const io: CliIO = { env: { CORGI_PANE: String(pane) }, cwd: "/w", corgi, store, out: s => (out += s), err: s => (err += s), stdin: stdin === undefined ? undefined : async () => stdin };
    const code = await runCardCommand(cmd, argv, io);
    return { code, out, err };
  };
  return { store, run };
}

const ASK = ["--kind", "look", "--question", "Which sky?", "--option", "A: dark", "--option", "B: violet", "--pick", "B", "--why", "logo"];

test("identifies an Antigravity thread and its session outside a Corgi pane", async () => {
  const env = { ANTIGRAVITY_CONVERSATION_ID: "agy-session", CODEX_THREAD_ID: "inherited" };
  expect(await whoAsked(env, "/w", null)).toMatchObject({ pane: null, provider: "antigravity", session: "agy-session" });
  expect(await whoAsked({ ANTIGRAVITY_AGENT: "1" }, "/w", null)).toMatchObject({ pane: null, provider: "antigravity", session: null });
});

describe("ask, reply, show, mine", () => {
  test("a reply from the asker turns the card to the owner; another thread's reply is refused and changes nothing", async () => {
    const { store, run } = setup();
    const id = (await run(7, "ask", [...ASK, "--priority", "low"])).out.trim();
    expect(store.get(id)?.priority).toBe("low");
    store.say(id, "why violet?", { wantsReply: true });

    const mine = await run(7, "mine", []);
    expect(mine.out).toContain(id);
    expect(mine.out).toContain("your turn");
    expect(JSON.parse((await run(7, "mine", ["--json"])).out)[0]).toMatchObject({ id, turn: "agent" });

    const r = await run(7, "reply", [id, "It matches the logo.\nAnd the dusk scene."]);
    expect(r).toEqual({ code: 0, out: `${id} turn: owner\n`, err: "" });
    const refused = await run(8, "reply", [id, "me too"]);
    expect(refused.code).toBe(1);
    expect(refused.out).toBe("");
    expect(refused.err).toMatch(/another thread's card.*whistle ask/);
    expect(store.get(id)?.messages.map(m => m.text)).toEqual(["why violet?", "It matches the logo.\nAnd the dusk scene."]);

    const shown = JSON.parse((await run(8, "show", [id, "--json"])).out);
    expect(shown.status).toBe("open");
    expect(shown.card).toMatchObject({ id, turn: "owner" });
    const text = (await run(8, "show", [id])).out;
    expect(text).toContain("why violet?");
    expect(text).toContain("And the dusk scene.");
  });

  test("a reply to a resolved card opens it again; --stdin and choices are taken", async () => {
    const { store, run } = setup();
    const id = (await run(7, "ask", ASK)).out.trim();
    store.say(id, "B", { resolve: true, reached: true });
    expect((await run(7, "show", [id, "--json"])).out).toContain('"status": "resolved"');
    const r = await run(7, "reply", [id, "--stdin", "--option", "C: dusk", "--option", "D: dawn", "--pick", "C", "--why", "w"], "a follow-up\n");
    expect(r.out).toBe(`${id} turn: owner (reopened)\n`);
    const c = store.get(id)!;
    expect(c.messages.map(m => m.from)).toEqual(["owner", "agent"]);
    expect(c.messages[1]).toMatchObject({ text: "a follow-up", options: [{ label: "C" }, { label: "D" }], pick: { label: "C" } });
  });

  test("reply's refusals say what to do instead", async () => {
    const { store, run } = setup();
    const id = (await run(7, "ask", ASK)).out.trim();
    const cases: [string[], RegExp][] = [
      [[], /id is missing/],
      [[id], /empty.*--stdin/],
      [[id, "a", "b"], /quote the whole text/],
      [[id, "x", "--option", "A: a"], /--pick is required/],
      [["20261208-zzzzz", "x"], /no card .*whistle mine/],
    ];
    for (const [argv, re] of cases) {
      const r = await run(7, "reply", argv);
      expect(r.code).not.toBe(0);
      expect(r.err).toMatch(re);
    }
    store.withdraw(id);
    expect((await run(7, "reply", [id, "x"])).err).toMatch(/withdrawn.*whistle ask/);
    expect((await run(7, "show", ["nope"])).code).toBe(1);
  });

  test("ask refuses --priority high without --blocks", async () => {
    const { run } = setup();
    const r = await run(7, "ask", [...ASK, "--priority", "high"]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--blocks/);
    expect((await run(7, "ask", [...ASK, "--priority", "high", "--blocks", "the title render"])).code).toBe(0);
  });
});

test("ask and report share a topic, and show and mine use its current title", async () => {
  const { store, run } = setup();
  const ask = store.get((await run(7, "ask", ASK)).out.trim())!;
  const report = store.get((await run(7, "report", ["done"])).out.trim())!;
  const topics = new TopicStore(store.dir);
  expect(ask.topic).toBe(report.topic);
  expect(topics.get(ask.topic!)?.title).toBe("thread 7");
  topics.rename(ask.topic!, "Flaky test");
  expect((await run(7, "show", [ask.id])).out).toContain("topic: Flaky test");
  expect((await run(7, "mine", [])).out.match(/topic: Flaky test/g)).toHaveLength(2);
});

test("ask and report still file when the topics directory cannot be created", async () => {
  const { store, run } = setup();
  writeFileSync(join(store.dir, "topics"), "");
  for (const [cmd, args] of [["ask", ASK], ["report", ["done"]]] as const) {
    const r = await run(7, cmd, [...args]);
    expect(r.code).toBe(0);
    expect(store.get(r.out.trim())).not.toHaveProperty("topic");
  }
  expect(store.open()).toHaveLength(2);
});
