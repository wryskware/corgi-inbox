import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, tmpDir } from "../test/helpers";
import { migrate } from "./migrate";
import { CardStore } from "./cards";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};
const item = (id: string, extra: object = {}) =>
  JSON.stringify({
    id,
    created: "2026-12-01T10:00:00.000Z",
    from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: null, cwd: "/w", title: null },
    kind: "look",
    question: `q ${id}`,
    options: [{ label: "A", line: "a" }],
    pick: { label: "A", why: "w" },
    blocks: "",
    pictures: [],
    ships_unless: false,
    ...extra,
  });

/** An old corgi-inbox folder: 2 open, 1 answered, 1 withdrawn, a summary, an empty outbox. */
function oldFolder(root: string) {
  const old = join(root, "corgi-inbox");
  for (const d of ["items", "answered", "withdrawn", "cards", "outbox", "empty"]) mkdirSync(join(old, d), { recursive: true });
  writeFileSync(join(old, "items", "a1.json"), item("a1"));
  writeFileSync(join(old, "items", "a2.json"), item("a2"));
  writeFileSync(join(old, "answered", "r1.json"), item("r1", { answer: "yes", answered_at: "2026-12-02T10:00:00.000Z", reached: true }));
  writeFileSync(join(old, "withdrawn", "w1.json"), item("w1", { withdrawn_at: "2026-12-02T10:00:00.000Z" }));
  writeFileSync(join(old, "cards", "claude_s-7.json"), "{}");
  return old;
}

describe("whistle migrate", () => {
  test("moves each file to its new folder unchanged, leaves a link, and a second run changes nothing", () => {
    const root = dir();
    const old = oldFolder(root);
    const before = readFileSync(join(old, "answered", "r1.json"), "utf8");
    const to = join(root, "whistle");
    const r = migrate(old, to);
    expect(r.moved).toEqual({ open: 2, resolved: 1, withdrawn: 1, summaries: 1 });
    expect(r.skipped).toEqual([]);
    expect(r.leftAt).toBeNull();
    expect(lstatSync(old).isSymbolicLink()).toBe(true);
    expect(readlinkSync(old)).toBe(to);
    expect(readFileSync(join(to, "resolved", "r1.json"), "utf8")).toBe(before);
    expect(existsSync(join(to, "outbox"))).toBe(true);

    const store = new CardStore(to);
    expect(store.open().map(c => c.id).sort()).toEqual(["a1", "a2"]);
    expect(store.find("r1")?.card.messages).toMatchObject([{ from: "owner", text: "yes" }]);
    expect(store.find("w1")?.where).toBe("withdrawn");

    const again = migrate(old, to);
    expect(again.already).toBe(true);
    expect(readdirSync(join(to, "open")).sort()).toEqual(["a1.json", "a2.json"]);
  });

  test("a name already there is skipped, and what was skipped is kept beside the link", () => {
    const root = dir();
    const old = oldFolder(root);
    const to = join(root, "whistle");
    mkdirSync(join(to, "open"), { recursive: true });
    writeFileSync(join(to, "open", "a1.json"), "newer");
    const r = migrate(old, to, new Date(2026, 11, 8, 9, 30, 0));
    expect(r.skipped).toEqual(["items/a1.json"]);
    expect(r.moved.open).toBe(1);
    expect(readFileSync(join(to, "open", "a1.json"), "utf8")).toBe("newer");
    expect(r.leftAt).toBe(`${old}.left-20261208-093000`);
    expect(existsSync(join(r.leftAt!, "items", "a1.json"))).toBe(true);
    expect(lstatSync(old).isSymbolicLink()).toBe(true);
  });

  test("nothing there, a link elsewhere, or overlapping folders: nothing is moved", () => {
    const root = dir();
    expect(migrate(join(root, "missing"), join(root, "whistle")).nothing).toBe(true);
    const other = join(root, "other");
    mkdirSync(other);
    symlinkSync(other, join(root, "linked"));
    expect(() => migrate(join(root, "linked"), join(root, "whistle"))).toThrow(/not to the state folder/);
    const old = oldFolder(root);
    expect(() => migrate(old, join(old, "inside"))).toThrow(/overlap/);
    expect(existsSync(join(old, "items", "a1.json"))).toBe(true);
  });
});

// 2026-12-08: `whistle migrate --help` once ran a real migration from the default
// folder. The folder to move is now always named, and nothing else moves anything.
describe("whistle migrate never moves a folder it was not given", () => {
  const { spawnSync } = require("node:child_process");
  const { existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } = require("node:fs");
  const { join, resolve } = require("node:path");
  const exe = resolve(import.meta.dir, "..", "whistle");

  for (const args of [["--help"], [], ["-h"], ["--from"], ["--from", "--help"], ["somewhere"], ["--from", "a", "b"]]) {
    test(`migrate ${args.join(" ") || "(no arguments)"} prints the usage and leaves the default folder alone`, () => {
      const root = tmpDir();
      try {
        // What the default would have been: $XDG_STATE_HOME/corgi-inbox, with one open item in it.
        const old = join(root, "xdg", "corgi-inbox");
        mkdirSync(join(old, "items"), { recursive: true });
        writeFileSync(join(old, "items", "20261208-abcde.json"), "{}");
        const r = spawnSync(exe, ["migrate", ...args], {
          cwd: root,
          env: { PATH: process.env.PATH, HOME: join(root, "home"), XDG_STATE_HOME: join(root, "xdg"), WHISTLE_STATE: join(root, "state") },
          encoding: "utf8",
        });
        expect(r.status).toBe(2);
        expect(r.stderr).toContain("whistle migrate --from DIR");
        expect(lstatSync(old).isSymbolicLink()).toBe(false);
        expect(readdirSync(join(old, "items"))).toEqual(["20261208-abcde.json"]);
        expect(existsSync(join(root, "state"))).toBe(false);
      } finally {
        cleanup(root);
      }
    });
  }
});
