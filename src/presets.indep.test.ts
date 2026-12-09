// Independent tests of the presets list (docs/design/PLAN-redesign.md, "Presets and starting a thread",
// and the owner's decisions: "New threads never start on default", the starting list, the
// dispatcher on Sonnet 5.5 at medium). Expectations come from the contract, not the code.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultPreset, loadPresets, presetsPath, type PresetFile } from "./presets";
import { cleanup, FAKE_CORGI, tmpDir } from "../test/helpers";

const dirs: string[] = [];
const dir = () => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach(cleanup));

const ROOT = resolve(import.meta.dir, "..");

/** A small good file of our own, so no test leans on the built-in ids. */
const good: PresetFile = {
  presets: [
    { name: "Alpha", agent: "claude", model: "m-alpha", effort: "high" },
    { name: "Beta", agent: "claude", model: "m-beta", effort: "xhigh" },
  ],
  default: "Beta",
  dispatcher: { model: "m-disp", effort: "medium" },
  escalate: { model: "m-esc", effort: "medium" },
};

function writePresets(content: string): string {
  const f = join(dir(), "presets.json");
  writeFileSync(f, content);
  return f;
}

describe("where the presets file is", () => {
  test("$XDG_CONFIG_HOME/whistle/presets.json", () => {
    expect(presetsPath({ XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/whistle/presets.json");
  });
});

describe("without a presets file", () => {
  test("the built-in list is used, with Opus at high effort as the default", () => {
    const l = loadPresets(join(dir(), "absent.json"));
    expect(l.source).toBe("builtin");
    expect(l.error).toBeNull();
    const d = defaultPreset(l.presets);
    expect(d.agent).toBe("claude");
    expect(d.model).toMatch(/opus/i);
    expect(d.effort).toBe("high");
  });

  test("the built-in list holds Opus high, Opus xhigh, Fable high and Fable xhigh, each naming a real model and an effort", () => {
    const { presets } = loadPresets(join(dir(), "absent.json")).presets;
    const has = (family: RegExp, effort: string) => presets.some(p => p.agent === "claude" && family.test(p.model) && p.effort === effort);
    expect(has(/opus/i, "high")).toBe(true);
    expect(has(/opus/i, "xhigh")).toBe(true);
    expect(has(/fable/i, "high")).toBe(true);
    expect(has(/fable/i, "xhigh")).toBe(true);
    for (const p of presets) {
      // "very important that we dont just use 'default'": every preset names its model and effort.
      expect(p.model).not.toMatch(/^(default)?$/i);
      expect(p.effort).not.toMatch(/^(default)?$/i);
    }
  });

  test("the dispatcher runs on Sonnet at medium; asking again uses Opus", () => {
    const pf = loadPresets(join(dir(), "absent.json")).presets;
    expect(pf.dispatcher.model).toMatch(/sonnet/i);
    expect(pf.dispatcher.effort).toBe("medium");
    expect(pf.escalate.model).toMatch(/opus/i);
  });
});

describe("a presets file", () => {
  test("a good file is used, and its own default is the default", () => {
    const l = loadPresets(writePresets(JSON.stringify(good)));
    expect(l.source).toBe("file");
    expect(l.error).toBeNull();
    expect(l.presets.presets.map(p => p.name)).toEqual(["Alpha", "Beta"]);
    expect(defaultPreset(l.presets)).toEqual(good.presets[1]);
  });

  const bad: [string, string][] = [
    ["text that is not JSON", "{ presets: [ oops"],
    ["a JSON array", "[]"],
    ["an empty list", JSON.stringify({ ...good, presets: [], default: "Beta" })],
    ["a default that names no preset in the list", JSON.stringify({ ...good, default: "Gamma" })],
    ["a preset with no effort", JSON.stringify({ ...good, presets: [{ name: "Beta", agent: "claude", model: "m-beta" }] })],
    ["a preset with an empty model", JSON.stringify({ ...good, presets: [{ name: "Beta", agent: "claude", model: "", effort: "high" }] })],
    ["a preset on an agent Whistle cannot start", JSON.stringify({ ...good, presets: [{ name: "Beta", agent: "opencode", model: "m", effort: "high" }] })],
    [
      "a model that would be read as an option",
      JSON.stringify({ ...good, presets: [{ name: "Beta", agent: "claude", model: "--dangerously-skip-permissions", effort: "high" }] }),
    ],
  ];
  for (const [what, content] of bad)
    test(`with ${what} is reported, and the built-in list is used`, () => {
      const builtin = loadPresets(join(dir(), "absent.json")).presets;
      const l = loadPresets(writePresets(content));
      expect(l.source).toBe("builtin");
      expect(typeof l.error).toBe("string");
      expect(l.error!.length).toBeGreaterThan(0);
      expect(l.presets).toEqual(builtin);
    });
});

describe("whistle presets", () => {
  test("names a bad file and why, and shows the built-in default in use", async () => {
    const cfg = dir();
    const file = join(cfg, "whistle", "presets.json");
    mkdirSync(join(cfg, "whistle"), { recursive: true });
    writeFileSync(file, "{ not json");
    const builtinDefault = defaultPreset(loadPresets(join(dir(), "absent.json")).presets);
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      XDG_CONFIG_HOME: cfg,
      WHISTLE_STATE: dir(),
      WHISTLE_CORGI_BIN: FAKE_CORGI,
      WHISTLE_MODEL: "fake",
      WHISTLE_CLAUDE: "/nonexistent/claude",
      FAKE_CORGI_LOG: join(cfg, "corgi.log"),
    };
    const p = Bun.spawn(["bun", join(ROOT, "src", "dispatch_cli.ts"), "presets"], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => p.kill(), 20_000);
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    await p.exited;
    clearTimeout(timer);
    const all = out + err;
    expect(all).toContain(file);
    expect(all).toContain(builtinDefault.model);
  }, 30_000);
});
