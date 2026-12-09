import { describe, expect, test } from "bun:test";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeMessages, codexMessages, lastAssistantMessage, formatExcerpt, parserFor, pickParts, transcriptExcerpt, transcriptModel, EXCERPT_CAP } from "./transcript";
import { cleanup, tmpDir } from "../test/helpers";

const cu = (content: unknown, extra = {}) => JSON.stringify({ type: "user", message: { role: "user", content }, ...extra });
const ca = (text: string) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }, { type: "tool_use", name: "Bash" }] } });
const xu = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
const xa = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });

describe("Claude transcripts", () => {
  test("keeps typed prompts and assistant text; drops tool results, meta, sidechains and command noise", () => {
    const msgs = claudeMessages([
      JSON.stringify({ type: "summary" }),
      cu("<local-command-caveat>x</local-command-caveat>"),
      cu("<command-name>/clear</command-name>"),
      cu("first prompt"),
      ca("working on it"),
      cu([{ type: "tool_result", content: "ls output" }]),
      cu("meta", { isMeta: true }),
      cu("side", { isSidechain: true }),
      cu([{ type: "text", text: "second prompt" }, { type: "image" }]),
      ca("Which option, A or B?"),
    ]);
    expect(msgs).toEqual([
      { role: "user", text: "first prompt" },
      { role: "assistant", text: "working on it" },
      { role: "user", text: "second prompt" },
      { role: "assistant", text: "Which option, A or B?" },
    ]);
  });
});

describe("Codex transcripts", () => {
  test("keeps typed prompts and assistant text; drops injected context", () => {
    const msgs = codexMessages([
      JSON.stringify({ type: "session_meta", payload: { id: "x" } }),
      xu("# AGENTS.md instructions\n<INSTRUCTIONS>..."),
      xu("<environment_context>cwd</environment_context>"),
      xu("fix the pcb"),
      JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec" } }),
      xa("Done. Should I also reroute?"),
      JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "dev" }] } }),
    ]);
    expect(msgs).toEqual([
      { role: "user", text: "fix the pcb" },
      { role: "assistant", text: "Done. Should I also reroute?" },
    ]);
  });
  test("older rollouts: event_msg user_message / agent_message", () => {
    const msgs = codexMessages([
      JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "hello" } }),
      JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "hi" } }),
    ]);
    expect(msgs.map(m => m.text)).toEqual(["hello", "hi"]);
  });
});

test("Antigravity keeps the user request and visible planner response", async () => {
  const file = join(import.meta.dir, "..", "test", "fixtures", "antigravity.jsonl");
  const lines = (await Bun.file(file).text()).split("\n");
  expect(parserFor("antigravity")!(lines)).toEqual([
    { role: "user", text: "Draw the sky.\nUse blue." },
    { role: "assistant", text: "The sky is ready." },
  ]);
  expect(await transcriptModel("antigravity", file)).toBe("gemini-4-neon-high");
});

describe("the excerpt", () => {
  test("first prompt, the last three prompts and the last assistant message, in that order", () => {
    const msgs = ["p1", "p2", "p3", "p4", "p5"].flatMap((p, i) => [
      { role: "user" as const, text: p },
      { role: "assistant" as const, text: `a${i + 1}` },
    ]);
    const parts = pickParts(msgs, msgs);
    expect(parts).toEqual({ first: "p1", recent: ["p3", "p4", "p5"], lastAssistant: "a5" });
    const text = formatExcerpt(parts);
    const order = ["p1", "p3", "p4", "p5", "a5"].map(s => text.indexOf(`\n${s}\n`));
    expect(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1]))).toBe(true);
    expect(text).not.toContain("\np2\n");
  });
  test("the first prompt is not repeated among the recent ones", () => {
    const msgs = [{ role: "user" as const, text: "only" }, { role: "assistant" as const, text: "ok" }];
    expect(pickParts(msgs, msgs).recent).toEqual([]);
  });
  test("huge messages stay within the cap, and the assistant's ending is what is kept", () => {
    const big = "x".repeat(50_000);
    const text = formatExcerpt({ first: big, recent: [big, big, big], lastAssistant: big + " FINAL QUESTION?" });
    expect(text.length).toBeLessThanOrEqual(EXCERPT_CAP);
    expect(text).toContain("FINAL QUESTION?");
  });
  test("from files, for both providers", async () => {
    const d = tmpDir();
    try {
      const c = join(d, "c.jsonl"),
        x = join(d, "x.jsonl");
      writeFileSync(c, [cu("build a tool"), ca("ok"), cu("now smooth it"), ca("Done; want curves too?")].join("\n") + "\n");
      writeFileSync(x, [xu("<environment_context/>"), xu("fix layout"), xa("Fixed. Merge?")].join("\n") + "\n");
      const ec = (await transcriptExcerpt("claude", c))!;
      expect(ec.text).toContain("build a tool");
      expect(ec.text).toContain("now smooth it");
      expect(ec.text).toContain("Done; want curves too?");
      const ex = (await transcriptExcerpt("codex", x))!;
      expect(ex.text).toContain("fix layout");
      expect(ex.text).toContain("Fixed. Merge?");
      expect(await transcriptExcerpt("gemini", x)).toBeNull();
      expect(await transcriptExcerpt("claude", join(d, "missing"))).toBeNull();
    } finally {
      cleanup(d);
    }
  });
});

describe("the last assistant message", () => {
  test("returns the whole latest message and file version for each provider", async () => {
    const dir = tmpDir();
    try {
      const text = "first line\n" + "z".repeat(EXCERPT_CAP) + "\nlast line";
      const file = join(dir, "transcript");
      for (const [provider, lines] of [
        ["claude", [ca("earlier"), ca(text), cu("a later prompt")]],
        ["codex", [xa("earlier"), xa(text), xu("a later prompt")]],
        ["antigravity", ["earlier", text].map(content => JSON.stringify({ type: "PLANNER_RESPONSE", source: "MODEL", content }))],
      ] as const) {
        writeFileSync(file, lines.join("\n"));
        const { size, mtimeMs } = statSync(file);
        expect(await lastAssistantMessage(provider, file)).toEqual({ text, size, mtimeMs });
      }
      writeFileSync(file, cu("still waiting"));
      expect(await lastAssistantMessage("claude", file)).toBeNull();
      expect(await lastAssistantMessage("other", file)).toBeNull();
      expect(await lastAssistantMessage("claude", join(dir, "missing"))).toBeNull();
    } finally {
      cleanup(dir);
    }
  });

  test("grows the tail when later records fill the first window", async () => {
    const dir = tmpDir();
    try {
      const file = join(dir, "transcript");
      writeFileSync(file, ca("behind tool output") + "\n" + "x".repeat(2 << 20));
      expect((await lastAssistantMessage("claude", file))?.text).toBe("behind tool output");
    } finally {
      cleanup(dir);
    }
  });
});
