// Independent tests of `whistle topic [ID] [--json]` and its native tool (TOPIC-CMD), from
// docs/design/PLAN-topics.md ("A topic with no agent on it (package 7)", "`whistle topic [ID]`") and docs/reference.md
// ("What an agent reads of its topic", "State folder"), not from the code:
// - what it prints of the caller's own topic and of another: title (cleaned), id, closed or not, where it was
//   started from, its sessions with the caller marked, its open cards (also one placed by who asked), its recent
//   closed cards with the user's answers as given, cut when very long; `--json` the same as data, answers whole;
// - a session on no topic yet (exit 0, `{ "topic": null }`), a malformed id (exit 2), an unknown id (exit 1);
// - read-only: after every run the state folder is byte for byte what it was, no topics/ made, no lock left; it
//   answers while another writer holds the lock, and on a folder it cannot write;
// - `whistle mcp` lists `whistle_topic`, which returns the command's text, and refuses an id that looks like a flag.
// The command runs in-process through `runCardCommand` with an explicit environment and a Corgi stand-in; the native
// tool runs as a `whistle mcp` child and is compared with a `whistle topic` child, both with HOME, XDG_STATE_HOME and
// WHISTLE_STATE in a temporary folder and the fake corgi.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runCardCommand, type CliIO } from "./ask";
import { CardStore, type Asker, type Card } from "./cards";
import type { CorgiRunner, RunResult } from "./corgi";
import { cleanup, FAKE_CORGI, listJson, tmpDir } from "../test/helpers";

const EXE = resolve(import.meta.dir, "..", "whistle");

const made: string[] = [];
const locked: string[] = [];
const children: { kill(sig?: number): void; exitCode: number | null }[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null) c.kill(9);
  for (const d of locked.splice(0)) chmodTree(d, true);
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

/** Control characters other than a new line and a tab. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

// Times well in the past, so that "how long ago" reads the same in two processes started a moment apart.
const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000);
const iso = (h: number) => hoursAgo(h).toISOString();

const MAIN = { id: 1, name: "main" };
const ME: Asker = { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: MAIN, cwd: "/w/main", title: "Gauge work" };
const OLD: Asker = { pane: 98, headless: null, provider: "claude", session: "gone-98", workspace: MAIN, cwd: "/w/main", title: "Old gauge work" };
const OTHER: Asker = { pane: 50, headless: null, provider: "claude", session: "gone-50", workspace: MAIN, cwd: "/w/main", title: "Origin work" };

const TOPIC = "20261202-topct";
const ORIGIN = "20261130-origi";
const FROM_CARD = "20261130-cardx";

/** The list Corgi gives: pane 7 runs session s-7; pane 9 runs s-9, a session that filed nothing. */
const LIST = listJson({
  panes: [
    { id: 7, tab: 7, workspace: 1, cwd: "/w/main", agent: { provider: "claude", session: "s-7" } },
    { id: 9, tab: 9, workspace: 1, cwd: "/w/main", agent: { provider: "claude", session: "s-9" } },
  ],
  workspaces: [{ id: 1, name: "main", cwd: "/w/main" }],
});
const corgi: CorgiRunner = { run: async (): Promise<RunResult> => ({ code: 0, stdout: LIST, stderr: "" }) };

function writeTopic(state: string, t: { id: string; [field: string]: unknown }) {
  mkdirSync(join(state, "topics"), { recursive: true });
  writeFileSync(join(state, "topics", t.id + ".json"), JSON.stringify(t, null, 2), { mode: 0o600 });
}
const entry = (a: Asker, joinedH: number, extra: object = {}) => ({ ...a, joined: iso(joinedH), ...extra });

function file(store: CardStore, from: Asker, hours: number, question: string, topic?: string): Card {
  return store.file({
    created: iso(hours), from, kind: "direction", question,
    options: [{ label: "A", line: "the first way" }, { label: "B", line: "the second way" }],
    pick: { label: "B", why: "it is simpler" }, blocks: "", pictures: [], ships_unless: false,
    ...(topic ? { topic } : {}),
  } as any, hoursAgo(hours));
}

const ANSWER = "use the `south` gauge, 50% of $HOME's *budget*\n  and go slowly";
const LONG = Array.from({ length: 30 }, (_, i) => `answer line ${String(i + 1).padStart(2, "0")}`).join("\n");

/** A state folder with the caller's topic, an older one it was started from, and cards of every kind on them. */
function fixture(root = dir()) {
  const state = join(root, "state");
  const store = new CardStore(state);
  writeTopic(state, {
    id: ORIGIN, created: iso(200), title: "Origin topic", title_by: "owner", closed_at: iso(100),
    sessions: [entry(OTHER, 200, { left: iso(150) })],
  });
  writeTopic(state, {
    id: TOPIC, created: iso(90), title: "Gauge \x1b[31mwork\x1b[0m\x07 plan", title_by: "owner",
    sessions: [entry(OLD, 90, { left: iso(60) }), entry(ME, 50)],
    from: { topic: ORIGIN, card: FROM_CARD },
  });
  const mineOpen = file(store, ME, 40, "My own open question?\nmy-second-line", TOPIC);
  const oldOpen = file(store, OLD, 80, "Old \x1b]0;evil\x07question about the weir?\nold-second-line", TOPIC);
  // Filed before topics: no topic field, placed by who asked.
  const legacy = file(store, ME, 45, "Legacy card without a topic?");
  const answered = file(store, ME, 30, "Which gauge should I trust?", TOPIC);
  store.say(answered.id, ANSWER, { reached: true, resolve: true }, hoursAgo(29));
  const withdrawn = file(store, ME, 28, "Withdrawn question?", TOPIC);
  store.withdraw(withdrawn.id, hoursAgo(27));
  const long = file(store, ME, 26, "A question with a long answer?", TOPIC);
  store.say(long.id, LONG, { reached: true, resolve: true }, hoursAgo(25));
  const originCard = file(store, OTHER, 190, "Origin topic's own question?", ORIGIN);
  store.say(originCard.id, "origin answer", { reached: true, resolve: true }, hoursAgo(180));
  return { root, state, store, cards: { mineOpen, oldOpen, legacy, answered, withdrawn, long, originCard } };
}

/** Every file and folder under `d`: its mode, and a file's bytes. */
function snapshot(d: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(d)) return out;
  const walk = (p: string, rel: string) => {
    const st = lstatSync(p);
    if (st.isDirectory()) {
      out[rel + "/"] = st.mode.toString(8);
      for (const n of readdirSync(p).sort()) walk(join(p, n), rel + "/" + n);
    } else out[rel] = st.mode.toString(8) + ":" + readFileSync(p).toString("base64");
  };
  walk(d, "");
  return out;
}

function chmodTree(d: string, writable: boolean) {
  const walk = (p: string) => {
    if (!lstatSync(p).isDirectory()) return;
    if (writable) chmodSync(p, 0o700);
    for (const n of readdirSync(p)) walk(join(p, n));
    if (!writable) chmodSync(p, 0o500);
  };
  walk(d);
}

async function topicCmd(state: string, argv: string[], pane = 7) {
  let out = "", err = "";
  const io: CliIO = { env: { CORGI_PANE: String(pane) }, cwd: "/w/main", corgi, store: new CardStore(state), out: s => (out += s), err: s => (err += s), now: () => new Date(NOW) };
  const before = snapshot(state);
  const code = await runCardCommand("topic", argv, io);
  // Read-only, after every run.
  expect(snapshot(state)).toEqual(before);
  return { code, out, err };
}
const lineWith = (text: string, needle: string) => text.split("\n").find(l => l.includes(needle)) ?? "";

describe("whistle topic, the caller's own topic (R10, R12)", () => {
  test("prints the title cleaned, the id, where it was started from, the sessions with the caller marked, the open cards by their first line (one placed by who asked included) and the closed ones with the user's answers as given, cut when very long; nothing of another topic", async () => {
    const { state, cards } = fixture();
    const r = await topicCmd(state, []);
    expect([r.code, r.err]).toEqual([0, ""]);
    const o = r.out;
    expect(o).toContain(TOPIC);
    expect(o).toMatch(/Gauge\s*work\s*plan/);
    // Where it was started from.
    expect(o).toContain(ORIGIN);
    expect(o).toContain("Origin topic");
    expect(o).toContain(FROM_CARD);
    // Sessions, oldest first, the caller's entry (which may run over more than one line) marked and no other.
    const [older, mine] = [o.indexOf("gone-98"), o.indexOf("s-7")];
    expect(older).toBeGreaterThan(-1);
    expect(mine).toBeGreaterThan(older);
    expect(o.slice(older, mine)).not.toMatch(/\byou\b/i);
    const myEntry = o.slice(mine, o.indexOf("\n\n", mine) < 0 ? undefined : o.indexOf("\n\n", mine));
    expect(myEntry).toMatch(/\byou\b/i);
    // Open cards, each by its first line.
    for (const c of [cards.mineOpen, cards.oldOpen, cards.legacy]) expect([c.id, o.includes(c.id)]).toEqual([c.id, true]);
    expect(lineWith(o, cards.oldOpen.id)).toContain("question about the weir?");
    expect(o).not.toContain("old-second-line");
    expect(o).not.toContain("my-second-line");
    expect(lineWith(o, cards.legacy.id)).toContain("Legacy card without a topic?");
    // Closed cards with the user's answers.
    for (const c of [cards.answered, cards.withdrawn, cards.long]) expect([c.id, o.includes(c.id)]).toEqual([c.id, true]);
    expect(o).toContain("use the `south` gauge, 50% of $HOME's *budget*");
    expect(o).toContain("and go slowly");
    expect(o).toContain("answer line 01");
    expect(o).not.toContain("answer line 30");
    // Nothing of the topic it was started from.
    expect(o).not.toContain(cards.originCard.id);
    expect(o).not.toContain("origin answer");
    // Agents' text (the title, the other session's question) reaches the output with no control character.
    expect(o).not.toMatch(CONTROL);
  });

  test("--json gives the same as data: the topic, the caller's index, the link, the open cards and the history with each answer whole", async () => {
    const { state, cards } = fixture();
    const r = await topicCmd(state, ["--json"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    const v = JSON.parse(r.out);
    expect(v.topic.id).toBe(TOPIC);
    expect(v.topic.sessions[v.you].session).toBe("s-7");
    expect(v.from.topic).toEqual({ id: ORIGIN, title: "Origin topic" });
    expect(v.from.card).toBe(FROM_CARD);
    expect(v.open.map((c: Card) => c.id).sort()).toEqual([cards.mineOpen.id, cards.oldOpen.id, cards.legacy.id].sort());
    const h = (id: string) => v.history.find((x: any) => x.card.id === id);
    expect(v.history.map((x: any) => x.card.id).sort()).toEqual([cards.answered.id, cards.withdrawn.id, cards.long.id].sort());
    expect(h(cards.answered.id).status).toBe("resolved");
    expect(h(cards.answered.id).answer).toBe(ANSWER);
    expect(h(cards.long.id).answer).toBe(LONG);
    expect(h(cards.withdrawn.id).status).toBe("withdrawn");
    // Oldest first by when they closed.
    expect(v.history.map((x: any) => x.card.id)).toEqual([cards.answered.id, cards.withdrawn.id, cards.long.id]);
  });
});

describe("whistle topic ID (R10)", () => {
  test("prints that topic, says it is closed, with its own cards and none of the caller's", async () => {
    const { state, cards } = fixture();
    const r = await topicCmd(state, [ORIGIN]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out).toContain("Origin topic");
    expect(r.out).toContain(ORIGIN);
    expect(r.out).toMatch(/closed/i);
    expect(r.out).toContain(cards.originCard.id);
    expect(r.out).toContain("origin answer");
    for (const c of [cards.mineOpen, cards.answered]) expect(r.out).not.toContain(c.id);
    expect(lineWith(r.out, "gone-50")).not.toMatch(/\byou\b/i);
    const j = await topicCmd(state, [ORIGIN, "--json"]);
    expect(j.code).toBe(0);
    const v = JSON.parse(j.out);
    expect(v.topic.id).toBe(ORIGIN);
    expect(v.you).toBeNull();
  });
});

describe("no topic, bad ids, and read-only (R11)", () => {
  test("a session on no topic yet is told so, exit 0, and --json gives a null topic; with no topics/ folder none is made", async () => {
    const state = join(dir(), "state");
    new CardStore(state).ensure();
    for (const [argv, pane] of [[[], 9], [["--json"], 9]] as const) {
      const r = await topicCmd(state, [...argv], pane);
      expect([r.code, r.err]).toEqual([0, ""]);
      if (argv.length) expect(JSON.parse(r.out)).toEqual({ topic: null });
      else expect(r.out).toMatch(/no topic|not on a topic/i);
    }
    expect(existsSync(join(state, "topics"))).toBe(false);
    // In a folder that has topics, the same for a session on none of them.
    const { state: full } = fixture();
    const r = await topicCmd(full, ["--json"], 9);
    expect([r.code, JSON.parse(r.out)]).toEqual([0, { topic: null }]);
  });

  test("a malformed id is a usage error (exit 2), an unknown id an error (exit 1), both on stderr only", async () => {
    const { state } = fixture();
    for (const bad of [["../" + TOPIC], ["a b"], [`${TOPIC}/x`], ["-x"], [TOPIC, ORIGIN]]) {
      const r = await topicCmd(state, bad);
      expect([bad, r.code, r.out]).toEqual([bad, 2, ""]);
      expect(r.err.trim()).not.toBe("");
    }
    const r = await topicCmd(state, ["20200101-zzzzz"]);
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err.trim()).not.toBe("");
  });

  test("it answers at once while another writer holds the topics lock, leaves that lock as it was, and works on a state folder it cannot write", async () => {
    const { state, cards } = fixture();
    writeFileSync(join(state, "topics", ".lock"), "held by another writer");
    const t0 = performance.now();
    const r = await topicCmd(state, []);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r.code).toBe(0);
    expect(r.out).toContain(cards.answered.id);
    expect(readFileSync(join(state, "topics", ".lock"), "utf8")).toBe("held by another writer");

    locked.push(state);
    chmodTree(state, false);
    const ro = await topicCmd(state, ["--json"]);
    expect([ro.code, ro.err]).toEqual([0, ""]);
    expect(JSON.parse(ro.out).topic.id).toBe(TOPIC);
  });
});

describe("the native tool whistle_topic (R13)", () => {
  /** A child's environment: everything in `root`, the fake corgi listing pane 7 as the caller. */
  function childEnv(root: string, extra: Record<string, string> = {}) {
    const plan = join(root, "plan.json");
    writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: LIST, stderr: "" } }));
    return {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      XDG_STATE_HOME: join(root, "xdg-state"),
      XDG_CONFIG_HOME: join(root, "xdg-config"),
      WHISTLE_STATE: join(root, "state"),
      WHISTLE_CORGI_BIN: FAKE_CORGI,
      FAKE_CORGI_PLAN: plan,
      FAKE_CORGI_LOG: join(root, "corgi.log"),
      CORGI_PANE: "7",
      ...extra,
    };
  }

  async function runCli(root: string, args: string[]) {
    const p = Bun.spawn([EXE, ...args], { cwd: root, env: childEnv(root), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    children.push(p);
    const killer = setTimeout(() => p.kill(9), 20_000);
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    clearTimeout(killer);
    return { out, err, code };
  }

  /** One `whistle mcp` child: sends the requests in one chunk, closes stdin, and reads every reply (bounded). */
  async function mcp(root: string, requests: object[]) {
    const p = Bun.spawn([EXE, "mcp"], { cwd: root, env: childEnv(root), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    children.push(p);
    const killer = setTimeout(() => p.kill(9), 20_000);
    const stdin = p.stdin as import("bun").FileSink;
    stdin.write(requests.map(m => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n") + "\n");
    stdin.flush();
    // Read until every request with an id has its reply, then close stdin so the server ends.
    const want = requests.filter((r: any) => r.id !== undefined).length;
    const replies: any[] = [];
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of p.stdout as ReadableStream<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      const parts = buf.split("\n");
      buf = parts.pop()!;
      for (const l of parts.filter(Boolean)) replies.push(JSON.parse(l));
      if (replies.length >= want) break;
    }
    stdin.end();
    await Promise.race([p.exited, Bun.sleep(5_000)]);
    clearTimeout(killer);
    expect(replies).toHaveLength(want);
    return new Map(replies.map(r => [r.id, r]));
  }

  test("is listed with an optional id, returns the same text as the command for the caller's topic and for an id, and refuses an id that looks like a flag; nothing in the state changes", async () => {
    const { root, state } = fixture();
    const before = snapshot(state);
    const own = await runCli(root, ["topic"]);
    const byId = await runCli(root, ["topic", ORIGIN]);
    expect([own.code, own.err]).toEqual([0, ""]);
    expect([byId.code, byId.err]).toEqual([0, ""]);
    expect(own.out).toContain(TOPIC);

    const call = (id: number, args: object) => ({ id, method: "tools/call", params: { name: "whistle_topic", arguments: args } });
    const r = await mcp(root, [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "1" } } },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      call(3, {}),
      call(4, { id: ORIGIN }),
      call(5, { id: "--json" }),
      call(6, { id: "-h" }),
    ]);
    const tool = r.get(2).result.tools.find((t: any) => t.name === "whistle_topic");
    expect(tool).toBeDefined();
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(["id"]);
    expect(tool.inputSchema.required ?? []).toEqual([]);

    const text = (id: number) => r.get(id).result.content.map((c: any) => c.text).join("");
    expect(r.get(3).result.isError).toBe(false);
    expect(text(3).trim()).toBe(own.out.trim());
    expect(r.get(4).result.isError).toBe(false);
    expect(text(4).trim()).toBe(byId.out.trim());
    for (const id of [5, 6]) {
      expect(r.get(id).result.isError).toBe(true);
      expect(text(id)).not.toContain(TOPIC);
    }
    expect(snapshot(state)).toEqual(before);
  }, 60_000);
});
