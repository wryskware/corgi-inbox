import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CorgiRunner, RunResult } from "./corgi";
import { cleanup, listJson, tmpDir } from "../test/helpers";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, type Asker } from "./cards";
import { TopicStore } from "./topics";
import { callTool, tools } from "../mod/hooks/whistle";

const made: string[] = [];
afterEach(() => {
  while (made.length) {
    const d = made.pop()!;
    try { chmodSync(d, 0o700); chmodSync(join(d, "topics"), 0o700); } catch {}
    cleanup(d);
  }
});

const PANES = [7, 8, 9];
const LIST = listJson({
  panes: PANES.map(p => ({ id: p, tab: p, workspace: 1, cwd: `/w/${p}`, agent: { provider: "claude", session: `s-${p}`, name: `thread ${p}` } })),
  workspaces: [{ id: 1, name: "main", cwd: "/w" }],
});
const corgi: CorgiRunner = { run: async (): Promise<RunResult> => ({ code: 0, stdout: LIST, stderr: "" }) };
const asker = (p: number): Asker => ({ pane: p, headless: null, provider: "claude", session: `s-${p}`, workspace: { id: 1, name: "main" }, cwd: `/w/${p}`, title: `thread ${p}` });

const T0 = Date.parse("2026-12-09T09:00:00.000Z");
const at = (min: number) => new Date(T0 + min * 60_000);

function setup() {
  const d = tmpDir();
  made.push(d);
  const store = new CardStore(d);
  const topics = new TopicStore(d);
  const run = async (pane: number, cmd: string, argv: string[], min = 600, stdin?: string) => {
    let out = "",
      err = "";
    const io: CliIO = {
      env: { CORGI_PANE: String(pane) }, cwd: `/w/${pane}`, corgi, store, now: () => at(min),
      out: s => (out += s), err: s => (err += s), stdin: stdin === undefined ? undefined : async () => stdin,
    };
    const code = await runCardCommand(cmd, argv, io);
    return { code, out, err };
  };
  const ask = async (pane: number, question: string, min: number) =>
    (await run(pane, "ask", ["--kind", "direction", "--question", question, "--option", "A: one", "--option", "B: two", "--pick", "A", "--why", "w"], min)).out.trim();
  const report = async (pane: number, text: string, min: number) => (await run(pane, "report", [text], min)).out.trim();
  return { d, store, topics, run, ask, report };
}

/** A topic started from another one, worked on by pane 7 (gone) and then pane 8, with two open cards and three closed. */
async function scene() {
  const s = setup();
  const parent = s.topics.spawn(asker(9), "Whistle topics", {}, undefined, at(0));
  const fromCard = await s.ask(9, "Should parsing be its own topic?", 1);
  const topic = s.topics.spawn(asker(7), "Parser redesign", { topic: parent.id, card: fromCard }, undefined, at(10));
  const closed1 = await s.ask(7, "Which grammar?", 20);
  s.store.answer(closed1, { answer: "B, keep it small", reached: true, sent_to: "pane 7" }, at(30));
  const closed2 = await s.report(7, "Lexer done\nAll tests pass.", 40);
  s.store.answer(closed2, { answer: "Good.\nNow the parser.", reached: true, sent_to: "pane 7" }, at(50));
  const open1 = await s.ask(7, "Keep the old AST?", 60);
  s.topics.leave(topic.id, asker(7), at(70));
  s.topics.join(topic.id, asker(8), undefined, at(80));
  const closed3 = await s.report(8, "Took over from the last session", 90);
  s.store.withdraw(closed3, at(95));
  const open2 = await s.report(8, "Parser half done", 100);
  s.store.say(open2, "How far along?", { wantsReply: true }, at(110));
  return { ...s, parent, topic, fromCard, open1, open2, closed1, closed2, closed3 };
}

/** Every file under `dir` with its bytes and times, to see that nothing changed. */
function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) { out.push(`${p}/ ${st.mtimeMs}`); walk(p); }
      else out.push(`${p} ${st.mtimeMs} ${readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out.join("\n");
}

describe("whistle topic", () => {
  test("prints the caller's topic: title and id, where it came from, its sessions, its open cards and its history, in that order", async () => {
    const s = await scene();
    const r = await s.run(8, "topic", []);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const o = r.out;
    const order = [
      `topic: Parser redesign  (${s.topic.id})`,
      `started from the topic "Whistle topics" (${s.parent.id}), card ${s.fromCard}`,
      "sessions, oldest first:",
      "claude s-7",
      "left 2026-12-09T10:10:00.000Z",
      "claude s-8",
      "(this is you)",
      "open cards, oldest first:",
      `${s.open1}  direction  the user's turn`,
      `${s.open2}  report     your turn`,
      "`whistle show ID` prints one in full",
      "recent history, the last 3 closed cards, oldest first:",
      s.closed1, "Which grammar?", "the user: B, keep it small",
      s.closed2, "Lexer done", "the user: Good.\n      Now the parser.",
      s.closed3, "withdrawn", "the user: (no answer)",
    ];
    let from = 0;
    for (const words of order) {
      const i = o.indexOf(words, from);
      expect(i, `"${words}" after position ${from} in:\n${o}`).toBeGreaterThanOrEqual(from);
      from = i + words.length;
    }
    expect(o).toContain("open, since");
    expect(o.match(/this is you/g)).toHaveLength(1);
    expect(o).not.toContain("Should parsing be its own topic?"); // the parent topic's card
    expect(o).not.toMatch(/\b(he|she)\b/i);
  });

  test("the caller's own card shows as its turn, a gone session's as its agent's; another caller is not marked", async () => {
    const s = await scene();
    s.store.say(s.open1, "Why?", { wantsReply: true }, at(120));
    const seen = (await s.run(9, "topic", [s.topic.id])).out;
    expect(seen).toContain(`topic: Parser redesign  (${s.topic.id})`);
    expect(seen).toContain(`${s.open1}  direction  its agent's turn`);
    expect(seen).toContain(`${s.open2}  report     its agent's turn`);
    expect(seen).not.toContain("this is you");
  });

  test("a card filed before topics is placed by who asked, as everywhere", async () => {
    const s = await scene();
    const old = await s.report(8, "An old report", 130);
    const file = join(s.d, "open", `${old}.json`);
    const card = JSON.parse(readFileSync(file, "utf8"));
    delete card.topic;
    writeFileSync(file, JSON.stringify(card));
    expect((await s.run(8, "topic", [])).out).toContain(`${old}  report`);
    // Pane 9 is on the parent topic: its untagged card is not this topic's.
    const other = await s.report(9, "Elsewhere", 131);
    expect((await s.run(8, "topic", [])).out).not.toContain(other);
  });

  test("the history is the last 10 closed cards, oldest first, and a long answer is cut with a pointer to show", async () => {
    const s = setup();
    s.topics.spawn(asker(7), "Many", {}, undefined, at(0));
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const id = await s.report(7, `Step ${i}`, 10 + i);
      s.store.answer(id, { answer: i === 11 ? Array.from({ length: 20 }, (_, n) => `line ${n}`).join("\n") : `ok ${i}`, reached: true, sent_to: "pane 7" }, at(100 + i));
      ids.push(id);
    }
    const o = (await s.run(7, "topic", [])).out;
    expect(o).toContain("the last 10 closed cards");
    expect(o).not.toContain(ids[0]);
    expect(o).not.toContain(ids[1]);
    expect(o.indexOf(ids[2])).toBeLessThan(o.indexOf(ids[11]));
    expect(o).toContain("line 5");
    expect(o).not.toContain("line 6");
    expect(o).toContain(`(cut: \`whistle show ${ids[11]}\` prints it whole)`);
    const json = JSON.parse((await s.run(7, "topic", ["--json"])).out);
    expect(json.history.map((h: { card: { id: string } }) => h.card.id)).toEqual(ids.slice(2));
    expect(json.history.at(-1).answer.split("\n")).toHaveLength(20); // whole in the data
  });

  test("--json gives the same as data", async () => {
    const s = await scene();
    const j = JSON.parse((await s.run(8, "topic", ["--json"])).out);
    expect(j.topic.id).toBe(s.topic.id);
    expect(j.topic.title).toBe("Parser redesign");
    expect(j.topic.sessions.map((x: { session: string }) => x.session)).toEqual(["s-7", "s-8"]);
    expect(j.you).toBe(1);
    expect(j.from).toEqual({ topic: { id: s.parent.id, title: "Whistle topics" }, card: s.fromCard });
    expect(j.open.map((c: { id: string; turn: string }) => [c.id, c.turn])).toEqual([[s.open1, "owner"], [s.open2, "agent"]]);
    expect(j.history.map((h: { card: { id: string }; status: string; answer: string | null }) => [h.card.id, h.status, h.answer])).toEqual([
      [s.closed1, "resolved", "B, keep it small"],
      [s.closed2, "resolved", "Good.\nNow the parser."],
      [s.closed3, "withdrawn", null],
    ]);
  });

  test("a closed topic says since when", async () => {
    const s = await scene();
    s.topics.close(s.topic.id, [], at(200));
    expect((await s.run(8, "topic", [])).out).toContain("closed since 2026-12-09T12:20:00.000Z");
  });

  test("a caller on no topic is told so in one line, exit 0; also with no topics folder at all", async () => {
    const s = setup();
    const r = await s.run(7, "topic", []);
    expect(r).toEqual({ code: 0, out: "You are on no topic yet: your first card or report (whistle ask, whistle report) makes one.\n", err: "" });
    expect(JSON.parse((await s.run(7, "topic", ["--json"])).out)).toEqual({ topic: null });
    expect(readdirSync(s.d)).toEqual([]);
  });

  test("an unknown id and a malformed one are errors on stderr", async () => {
    const s = await scene();
    const unknown = await s.run(8, "topic", ["20990101-zzzzz"]);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toBe("");
    expect(unknown.err).toContain("no topic 20990101-zzzzz");
    const bad = await s.run(8, "topic", ["../x"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("not a topic id");
    expect((await s.run(8, "topic", ["a", "b"])).code).toBe(2);
    expect((await s.run(8, "topic", ["--nope"])).code).toBe(2);
    expect((await s.run(8, "topic", ["--help"])).out).toContain("whistle_topic");
  });

  test("it writes nothing: no topic made, no lock, no stale claim put back, and it works when nothing can be written", async () => {
    const s = await scene();
    // A session on no topic yet, and a claim left by a change that died.
    const claim = join(s.d, "open", `.claim-${s.open1}.json`);
    renameSync(join(s.d, "open", `${s.open1}.json`), claim);
    const before = snapshot(s.d);
    expect((await s.run(5, "topic", [])).out).toContain("no topic yet");
    await s.run(8, "topic", []);
    await s.run(8, "topic", ["--json"]);
    expect(snapshot(s.d)).toBe(before);
    chmodSync(join(s.d, "topics"), 0o500);
    for (const sub of ["open", "resolved", "withdrawn"]) chmodSync(join(s.d, sub), 0o500);
    chmodSync(s.d, 0o500);
    try {
      const r = await s.run(8, "topic", []);
      expect(r.code).toBe(0);
      expect(r.out).toContain("Parser redesign");
    } finally {
      for (const sub of ["open", "resolved", "withdrawn"]) chmodSync(join(s.d, sub), 0o700);
    }
  });
});

describe("the native tool", () => {
  test("whistle_topic is listed and passes the id through, or none", async () => {
    expect(tools.map(t => t.name)).toContain("whistle_topic");
    const runs: string[][] = [];
    const run = async (args: string[]) => { runs.push(args); return { ok: true as const, out: "x" }; };
    await callTool(run, "whistle_topic", {});
    await callTool(run, "whistle_topic", { id: "20261209-abcde" });
    await callTool(run, "whistle_topic", { id: "  " });
    const bad = await callTool(run, "whistle_topic", { id: "--json" });
    expect(bad).toMatchObject({ ok: false });
    expect(runs).toEqual([["topic"], ["topic", "20261209-abcde"], ["topic"]]);
  });
});
