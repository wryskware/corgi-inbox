//! Drive the stdio protocol and both providers' hooks through the installed CLI entry point.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import * as mod from "../mod/hooks/whistle";
import { cleanup, FAKE_CORGI, tmpDir } from "../test/helpers";
import { CardStore } from "./cards";
import { selfExe } from "./paths";

let dir: string;
beforeEach(() => { dir = tmpDir(); });
afterEach(() => cleanup(dir));

async function cli(args: string[], stdin: string) {
  const child = Bun.spawn([selfExe(), ...args], {
    env: {
      PATH: process.env.PATH, HOME: dir, XDG_STATE_HOME: join(dir, "xdg"), WHISTLE_STATE: join(dir, "state"),
      CORGI_BIN: FAKE_CORGI, CORGI_PANE: "7", CODEX_THREAD_ID: "test-thread",
    },
    stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ err, code }).toEqual({ err: "", code: 0 });
  return out;
}

async function rpc(...requests: object[]) {
  const lines = requests.map(r => JSON.stringify({ jsonrpc: "2.0", ...r })).join("\n") + "\n";
  const out = await cli(["mcp"], lines);
  return out.trimEnd().split("\n").map(line => JSON.parse(line));
}

test("initialize and list expose the mod's six tools, without an acknowledgement for notifications", async () => {
  const version = "2025-06-18";
  const replies = await rpc(
    { id: "init", method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
  );
  expect(replies).toHaveLength(2);
  expect(replies[0]).toMatchObject({ id: "init", result: { protocolVersion: version, capabilities: { tools: {} } } });
  expect(replies[1].result.tools).toEqual([
    { name: "whistle_ask", description: mod.ASK_DESCRIPTION, inputSchema: mod.ASK_SCHEMA },
    { name: "whistle_report", description: mod.REPORT_DESCRIPTION, inputSchema: mod.REPORT_SCHEMA },
    { name: "whistle_reply", description: mod.REPLY_DESCRIPTION, inputSchema: mod.REPLY_SCHEMA },
    { name: "whistle_mine", description: mod.MINE_DESCRIPTION, inputSchema: mod.MINE_SCHEMA },
    { name: "whistle_withdraw", description: mod.WITHDRAW_DESCRIPTION, inputSchema: mod.WITHDRAW_SCHEMA },
    { name: "whistle_topic", description: mod.TOPIC_DESCRIPTION, inputSchema: mod.TOPIC_SCHEMA },
  ]);
});

const ask = { id: 1, method: "tools/call", params: { name: "whistle_ask", arguments: { kind: "chore", question: "Check the preview?" } } };

test("ask files under the calling pane and session, and a failed call returns the CLI error", async () => {
  const [filed, failed] = await rpc(ask, { id: 2, method: "tools/call", params: { name: "whistle_report", arguments: { text: "" } } });
  const [card] = new CardStore(join(dir, "state")).open();
  expect(card).toMatchObject({ question: "Check the preview?", from: { pane: 7, session: "test-thread" } });
  expect(filed.result.content[0].text).toContain(card.id);
  expect(failed.result.isError).toBe(true);
  expect(failed.result.content[0].text).toContain("whistle report:");
});

test.each(["codex", "antigravity"])("%s consumes a requested reply exactly once", async agent => {
  await rpc(ask);
  const store = new CardStore(join(dir, "state"));
  const [card] = store.open();
  expect(store.say(card.id, "What did it show?", { wantsReply: true }).ok).toBe(true);
  const prompt = `[whistle card ${card.id}] What did it show?\n(Reply on the card, not here: whistle reply ${card.id} "…")`;
  const codex = agent === "codex";
  const session = codex ? { session_id: "s", turn_id: "t" } : { conversationId: "s" };
  const hook = (event: string, fields: object) => cli(["hook", event, "--agent", agent], JSON.stringify({ ...session, ...fields }));
  const submit = () => hook("prompt", codex ? { prompt } : { lastUserInput: prompt });
  const stop = (active: boolean) => hook("stop", codex ? { stop_hook_active: active } : { continuationActive: active });
  await submit();
  expect(JSON.parse(await stop(false))).toEqual({ decision: codex ? "block" : "continue", reason: mod.reminder([card.id]) });
  expect(await stop(false)).toBe("");
  await submit();
  expect(await stop(true)).toBe("");
  expect(await stop(false)).toBe("");
});
