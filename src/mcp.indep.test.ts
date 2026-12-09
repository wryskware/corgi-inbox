// Independent tests of `whistle mcp` (docs/reference.md "Native tools for Codex and Antigravity", the
// MCP stdio transport and JSON-RPC 2.0): a long-lived server process talked to the way a client does,
// one newline-delimited message at a time with its stdin left open, every reply awaited with a bound.
// Cards land in a temporary state folder; Corgi is the fake one. Expectations come from those documents
// and from the tools mod/hooks/whistle.ts exports, not from the server's code.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as mod from "../mod/hooks/whistle";
import { CardStore } from "./cards";
import { cleanup, FAKE_CORGI, listJson, tmpDir } from "../test/helpers";

const EXE = resolve(import.meta.dir, "..", "whistle");
const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) s.kill();
  dirs.splice(0).forEach(cleanup);
});

type Msg = { jsonrpc: string; id?: string | number | null; result?: any; error?: { code: number; message: string } };

/** A `whistle mcp` child. `next()` is the next stdout line, which must be one JSON-RPC message. */
class Server {
  readonly state: string;
  private p: ReturnType<typeof Bun.spawn>;
  private lines: string[] = [];
  private partial = "";
  private wake: (() => void) | null = null;
  private stderr = "";
  private ended = false;

  constructor(env: Record<string, string> = {}) {
    const home = tmpDir();
    dirs.push(home);
    this.state = join(home, "state");
    const plan = join(home, "plan.json");
    writeFileSync(plan, JSON.stringify({ list: { code: 0, stdout: listJson({}), stderr: "" } }));
    this.p = Bun.spawn([EXE, "mcp"], {
      cwd: home,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: home,
        XDG_STATE_HOME: join(home, "xdg-state"),
        XDG_CONFIG_HOME: join(home, "xdg-config"),
        WHISTLE_STATE: this.state,
        WHISTLE_CORGI_BIN: FAKE_CORGI,
        FAKE_CORGI_PLAN: plan,
        FAKE_CORGI_LOG: join(home, "corgi.log"),
        ...env,
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    servers.push(this);
    void this.pump();
    void this.readStderr();
  }

  private async readStderr() {
    this.stderr = await new Response(this.p.stderr as ReadableStream).text();
  }

  private async pump() {
    const dec = new TextDecoder();
    for await (const chunk of this.p.stdout as ReadableStream<Uint8Array>) {
      const parts = (this.partial + dec.decode(chunk, { stream: true })).split("\n");
      this.partial = parts.pop()!;
      this.lines.push(...parts);
      this.wake?.();
    }
    this.ended = true;
    this.wake?.();
  }

  /** Writes these messages in one chunk, each on its own line. */
  send(...msgs: object[]) {
    const stdin = this.p.stdin as import("bun").FileSink;
    stdin.write(msgs.map(m => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n") + "\n");
    stdin.flush();
  }

  async next(ms = 10_000): Promise<Msg> {
    const end = Date.now() + ms;
    while (!this.lines.length) {
      if (this.ended) throw Error(`the server closed stdout without a reply; stderr: ${this.stderr}`);
      const left = end - Date.now();
      if (left <= 0) throw Error(`no reply within ${ms} ms; stderr: ${this.stderr}`);
      await new Promise<void>(r => {
        const t = setTimeout(r, left);
        this.wake = () => {
          clearTimeout(t);
          r();
        };
      });
      this.wake = null;
    }
    const line = this.lines.shift()!;
    let msg: Msg;
    try {
      msg = JSON.parse(line);
    } catch {
      throw Error(`stdout held a line that is not JSON-RPC: ${JSON.stringify(line)}`);
    }
    expect(msg.jsonrpc).toBe("2.0");
    return msg;
  }

  /** Sends one request and returns its reply, which must carry the same id. */
  async call(id: number | string, method: string, params?: object): Promise<Msg> {
    this.send({ id, method, ...(params ? { params } : {}) });
    const reply = await this.next();
    expect(reply.id).toBe(id);
    return reply;
  }

  tool(id: number, name: string, args: object) {
    return this.call(id, "tools/call", { name, arguments: args });
  }

  /** Closes stdin as a client does on shutdown; the server must exit by itself, with nothing more on stdout. */
  async close(ms = 5_000) {
    (this.p.stdin as import("bun").FileSink).end();
    const exited = await Promise.race([this.p.exited, Bun.sleep(ms).then(() => "still running" as const)]);
    expect(exited).toBe(0);
    const end = Date.now() + ms;
    while (!this.ended && Date.now() < end) await new Promise<void>(r => ((this.wake = r), setTimeout(r, 50)));
    expect(this.ended).toBe(true);
    expect([...this.lines, this.partial].filter(Boolean)).toEqual([]);
  }

  kill() {
    if (this.p.exitCode === null) this.p.kill(9);
  }
}

const init = (version: string) => ({ protocolVersion: version, capabilities: {}, clientInfo: { name: "test-client", version: "1" } });

describe("the handshake", () => {
  test("a version the server knows is answered with that version; an unknown one with a version the server then accepts", async () => {
    const known = new Server();
    const r = await known.call(1, "initialize", init("2025-06-18"));
    expect(r.result.protocolVersion).toBe("2025-06-18");
    expect(r.result.capabilities.tools).toBeDefined();
    expect(typeof r.result.serverInfo.name).toBe("string");

    const unknown = new Server();
    const offered = (await unknown.call(1, "initialize", init("1999-01-01"))).result.protocolVersion;
    expect(offered).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(offered).not.toBe("1999-01-01");
    const again = new Server();
    expect((await again.call(1, "initialize", init(offered))).result.protocolVersion).toBe(offered);
  }, 30_000);

  test("a notification gets no reply, and tools/list then gives exactly the mod's six tools", async () => {
    const s = new Server();
    await s.call(1, "initialize", init("2025-06-18"));
    s.send({ method: "notifications/initialized" });
    const list = await s.call(2, "tools/list");
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    expect([...list.result.tools].sort(byName)).toEqual(
      [
        { name: "whistle_ask", description: mod.ASK_DESCRIPTION, inputSchema: mod.ASK_SCHEMA },
        { name: "whistle_report", description: mod.REPORT_DESCRIPTION, inputSchema: mod.REPORT_SCHEMA },
        { name: "whistle_reply", description: mod.REPLY_DESCRIPTION, inputSchema: mod.REPLY_SCHEMA },
        { name: "whistle_mine", description: mod.MINE_DESCRIPTION, inputSchema: mod.MINE_SCHEMA },
        { name: "whistle_withdraw", description: mod.WITHDRAW_DESCRIPTION, inputSchema: mod.WITHDRAW_SCHEMA },
        { name: "whistle_topic", description: mod.TOPIC_DESCRIPTION, inputSchema: mod.TOPIC_SCHEMA },
      ].sort(byName),
    );
    await s.close();
  }, 30_000);
});

describe("tool calls", () => {
  test("file real cards from the calling thread, and text sent to the program never touches the client's stream", async () => {
    const s = new Server({ CODEX_THREAD_ID: "codex-thread-1" });
    await s.call(1, "initialize", init("2025-06-18"));
    const store = new CardStore(s.state);

    const asked = await s.tool(2, "whistle_ask", { kind: "chore", question: "Plug in the board?" });
    expect(asked.result.isError).toBe(false);
    const [card] = store.open();
    expect(card).toMatchObject({ question: "Plug in the board?", from: { provider: "codex", session: "codex-thread-1" } });
    expect(asked.result.content).toEqual([{ type: "text", text: expect.stringContaining(card.id) }]);

    // The report's and the reply's text go to the program as its standard input; requests behind them
    // in the same chunk must still be read from the client's stream and answered.
    const report = "-Build finished\nAll 12 boards flashed.";
    s.send(
      { id: 3, method: "tools/call", params: { name: "whistle_report", arguments: { text: report } } },
      { id: 4, method: "tools/call", params: { name: "whistle_mine", arguments: {} } },
    );
    const [filed, mine] = [await s.next(), await s.next()];
    expect([filed.id, mine.id]).toEqual([3, 4]);
    expect(filed.result.isError).toBe(false);
    const reportCard = store.open().find(c => c.id !== card.id)!;
    expect(reportCard.question).toBe(report);
    expect(filed.result.content[0].text).toContain(reportCard.id);
    expect(mine.result.isError).toBe(false);
    expect(mine.result.content[0].text).toContain(card.id);

    expect(store.say(card.id, "Which port?", { wantsReply: true }, new Date(Date.now() - 1000)).ok).toBe(true);
    const words = "-The left one.\nIt is marked USB-C.";
    const replied = await s.tool(5, "whistle_reply", { id: card.id, text: words });
    expect(replied.result.isError).toBe(false);
    expect(store.get(card.id)!.messages.at(-1)).toMatchObject({ from: "agent", text: words });
    await s.close();
  }, 30_000);

  test("a wrongly typed argument or the program's own refusal is a tool result with isError, and files nothing", async () => {
    const s = new Server({ CODEX_THREAD_ID: "codex-thread-1" });
    await s.call(1, "initialize", init("2025-06-18"));
    const calls: [string, object][] = [
      ["whistle_ask", { kind: "chore", question: 42 }],
      ["whistle_ask", { kind: "look", question: "Which sky?", options: ["A: dark", "B: light"], pick: "A", why: "calm", ships_unless: "yes" }],
      ["whistle_ask", { kind: "direction", question: "Which way?", options: ["A: left", 3], pick: "A", why: "short" }],
      ["whistle_ask", { kind: "bogus", question: "Which way?" }],
      ["whistle_report", { text: "" }],
      ["whistle_reply", { id: "../../etc", text: "hello" }],
      ["whistle_withdraw", { id: "20990101-nocard" }],
    ];
    // All in one chunk: every request is answered, in order.
    s.send(...calls.map(([name, args], i) => ({ id: 10 + i, method: "tools/call", params: { name, arguments: args } })));
    for (let i = 0; i < calls.length; i++) {
      const r = await s.next();
      expect(r.id).toBe(10 + i);
      expect(r.error).toBeUndefined();
      expect(r.result.isError).toBe(true);
      expect(r.result.content[0].type).toBe("text");
      expect(r.result.content[0].text.trim()).not.toBe("");
    }
    expect(new CardStore(s.state).open()).toEqual([]);
    await s.close();
  }, 30_000);

  test("an unknown tool and an unknown method are JSON-RPC errors carrying the request's id", async () => {
    const s = new Server();
    await s.call(1, "initialize", init("2025-06-18"));
    const tool = await s.tool(2, "whistle_delete_everything", {});
    expect(tool.result).toBeUndefined();
    expect(typeof tool.error!.code).toBe("number");
    const method = await s.call(3, "resources/frobnicate");
    expect(method.result).toBeUndefined();
    expect(method.error!.code).toBe(-32601);
    await s.close();
  }, 30_000);
});
