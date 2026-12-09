import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN, defaultPreset, initPresets, loadPresets, presetArgs, presetsPath, validatePresets } from "./presets";
import { cleanup, tmpDir } from "../test/helpers";

const dirs: string[] = [];
const dir = () => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach(cleanup));

describe("the presets file", () => {
  test("is WHISTLE_PRESETS, else under XDG_CONFIG_HOME", () => {
    expect(presetsPath({ WHISTLE_PRESETS: "/x/p.json", XDG_CONFIG_HOME: "/c" })).toBe("/x/p.json");
    expect(presetsPath({ XDG_CONFIG_HOME: "/c" })).toBe("/c/whistle/presets.json");
  });

  test("without a file the built-in list is used: Opus high first and default, each naming a model and an effort", () => {
    const l = loadPresets(join(dir(), "none.json"));
    expect(l).toMatchObject({ source: "builtin", error: null });
    expect(defaultPreset(l.presets)).toEqual({ name: "Opus high", agent: "claude", model: "claude-opus-5-5", effort: "high" });
    const names = l.presets.presets.map(p => p.name);
    for (const n of ["Opus high", "Opus xhigh", "Fable high", "Fable xhigh"]) expect(names).toContain(n);
    for (const p of l.presets.presets) {
      expect(p.model).not.toBe("default");
      expect(p.effort).toMatch(/^(high|xhigh)$/);
    }
    expect(l.presets.dispatcher).toEqual({ model: "claude-sonnet-5-5", effort: "medium" });
    expect(l.presets.escalate.model).toBe("claude-opus-5-5");
  });

  const bad: [string, string][] = [
    ["not JSON", "{"],
    ["no presets", JSON.stringify({ presets: [] })],
    ["an unknown agent", JSON.stringify({ presets: [{ name: "x", agent: "gemini", model: "m", effort: "high" }] })],
    ["a model with a quote", JSON.stringify({ presets: [{ name: "x", agent: "codex", model: 'm" -c x', effort: "high" }] })],
    ["an effort that is not a word", JSON.stringify({ presets: [{ name: "x", agent: "claude", model: "m", effort: "hi gh" }] })],
    ["a default that is not a preset", JSON.stringify({ presets: [{ name: "x", agent: "claude", model: "m", effort: "high" }], default: "y" })],
    ["two presets with one name", JSON.stringify({ presets: [{ name: "x", agent: "claude", model: "m", effort: "high" }, { name: "x", agent: "claude", model: "n", effort: "low" }] })],
  ];
  for (const [what, text] of bad)
    test(`a file with ${what} is reported and the built-in list is used`, () => {
      const f = join(dir(), "p.json");
      writeFileSync(f, text);
      const l = loadPresets(f);
      expect(l.source).toBe("builtin");
      expect(l.error).toBeTruthy();
      expect(l.presets).toBe(BUILTIN);
    });

  test("a good file is used; a missing dispatcher or escalate takes the built-in one", () => {
    const f = join(dir(), "p.json");
    writeFileSync(f, JSON.stringify({ presets: [{ name: "Haiku low", agent: "claude", model: "claude-haiku-5-5", effort: "low" }] }));
    const l = loadPresets(f);
    expect(l).toMatchObject({ source: "file", error: null });
    expect(l.presets.default).toBe("Haiku low");
    expect(l.presets.dispatcher).toEqual(BUILTIN.dispatcher);
  });

  test("--init writes the built-in list once and will not overwrite", () => {
    const f = join(dir(), "sub", "presets.json");
    expect(initPresets(f)).toEqual({ ok: true });
    expect(validatePresets(JSON.parse(readFileSync(f, "utf8")))).toEqual(BUILTIN);
    writeFileSync(f, "{ edited }");
    expect(initPresets(f).ok).toBe(false);
    expect(readFileSync(f, "utf8")).toBe("{ edited }");
  });

  test("rejects an Antigravity model id whose effort differs from the preset", () => {
    const p = { name: "Neon low", agent: "antigravity", model: "gemini-4-neon-high", effort: "low" };
    expect(() => validatePresets({ presets: [p] })).toThrow("model id must end in the named effort (low)");
  });
});

describe("a preset's flags", () => {
  test("Claude takes --model and --effort; Codex takes -m and the model_reasoning_effort config key", () => {
    expect(presetArgs({ name: "a", agent: "claude", model: "claude-fable-5-2", effort: "xhigh" })).toEqual(["--model", "claude-fable-5-2", "--effort", "xhigh"]);
    expect(presetArgs({ name: "b", agent: "codex", model: "gpt-6.2-sol", effort: "high" })).toEqual(["-m", "gpt-6.2-sol", "-c", 'model_reasoning_effort="high"']);
  });
  test("Antigravity passes the effort as part of the model id", () => {
    expect(presetArgs({ name: "Neon high", agent: "antigravity", model: "gemini-4-neon-high", effort: "high" })).toEqual(["--model", "gemini-4-neon-high"]);
  });
  test("refuses a model or effort that is not a plain word", () => {
    expect(() => presetArgs({ name: "a", agent: "codex", model: "x", effort: 'high"\nsandbox="danger' })).toThrow("UnsafePreset");
  });
});
