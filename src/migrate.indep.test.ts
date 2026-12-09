// Independent tests of `whistle migrate --from DIR` (docs/design/PLAN-redesign.md, "# Build
// contract" → "State folder"): each file moves to its new folder (items → open,
// answered → resolved, cards → summaries, the rest under their own names) with
// its bytes unchanged, a name already there is skipped, a symlink is left at the
// old path, a second run does no harm, and nothing outside the two folders is
// touched. Run as a child process; HOME and XDG_STATE_HOME point into the test's
// own temporary folder, so the live state is out of reach.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { cleanup, tmpDir } from "../test/helpers";
import { CardStore } from "./cards";

const EXE = resolve(import.meta.dir, "..", "whistle");
const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

async function migrate(root: string, from: string, to: string) {
  const env: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: join(root, "home"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    WHISTLE_STATE: to,
    WHISTLE_READONLY: "1",
  };
  const p = Bun.spawn([EXE, "migrate", "--from", from], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const killer = setTimeout(() => p.kill(), 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(killer);
  }
}

function put(base: string, rel: string, text: string, mode?: number) {
  const p = join(base, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text, mode === undefined ? undefined : { mode });
  return p;
}

/** Every regular file under `d`, following no links, as path → content. */
function tree(d: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (x: string) => {
    for (const n of readdirSync(x)) {
      const p = join(x, n);
      const s = lstatSync(p);
      if (s.isDirectory()) walk(p);
      else if (s.isFile()) out[relative(d, p)] = readFileSync(p, "utf8");
    }
  };
  if (existsSync(d)) walk(d);
  return out;
}

const OLD_OPEN = JSON.stringify({
  id: "20261201-aaaaa",
  created: "2026-12-01T09:00:00.000Z",
  from: { pane: 7, headless: null, provider: "claude", session: "s-7", workspace: { id: 1, name: "main" }, cwd: "/w", title: "t" },
  kind: "approval",
  question: "Delete the old saves?",
  options: [{ label: "A", line: "delete" }],
  pick: { label: "A", why: "unused" },
  blocks: "",
  pictures: [],
  ships_unless: false,
});
const OLD_ANSWERED = JSON.stringify({ ...JSON.parse(OLD_OPEN), id: "20261201-bbbbb", kind: "look", answer: "A", answered_at: "2026-12-02T09:00:00.000Z", reached: true, sent_to: "main" });
const OLD_WITHDRAWN = JSON.stringify({ ...JSON.parse(OLD_OPEN), id: "20261201-ccccc", withdrawn_at: "2026-12-02T09:00:00.000Z" });

/** The old layout: items, answered, withdrawn, cards (summaries) and an outbox file. */
function oldState(from: string) {
  put(from, "items/20261201-aaaaa.json", OLD_OPEN);
  put(from, "answered/20261201-bbbbb.json", OLD_ANSWERED);
  put(from, "withdrawn/20261201-ccccc.json", OLD_WITHDRAWN);
  put(from, "cards/pane_7.json", '{"summary":"working on saves"}');
  put(from, "outbox/start-1.json", '{"prompt":"hi"}', 0o600);
}

describe("whistle migrate --from DIR", () => {
  test("moves every file to its new folder unchanged and leaves a symlink at the old path", async () => {
    const root = dir();
    const from = join(root, "old"),
      to = join(root, "new");
    oldState(from);
    const r = await migrate(root, from, to);
    expect(r.code).toBe(0);

    expect(tree(to)).toEqual({
      "open/20261201-aaaaa.json": OLD_OPEN,
      "resolved/20261201-bbbbb.json": OLD_ANSWERED,
      "withdrawn/20261201-ccccc.json": OLD_WITHDRAWN,
      "summaries/pane_7.json": '{"summary":"working on saves"}',
      "outbox/start-1.json": '{"prompt":"hi"}',
    });
    expect(statSync(join(to, "outbox/start-1.json")).mode & 0o777).toBe(0o600);
    expect(lstatSync(from).isSymbolicLink()).toBe(true);
    expect(realpathSync(from)).toBe(realpathSync(to));

    // The moved old items load as cards, as they are.
    const store = new CardStore(to);
    expect(store.get("20261201-aaaaa")).toMatchObject({ origin: "agent", party: "thread", turn: "owner", priority: "high" });
    expect(store.find("20261201-bbbbb")?.where).toBe("resolved");
    expect(store.find("20261201-ccccc")?.where).toBe("withdrawn");
  });

  test("a second run does no harm: it succeeds and changes nothing", async () => {
    const root = dir();
    const from = join(root, "old"),
      to = join(root, "new");
    oldState(from);
    expect((await migrate(root, from, to)).code).toBe(0);
    const once = tree(root);
    const again = await migrate(root, from, to);
    expect(again.code).toBe(0);
    expect(tree(root)).toEqual(once);
    expect(realpathSync(from)).toBe(realpathSync(to));
  });

  test("a name already in the new folder is skipped: the new file is kept, the old one is not lost, the rest still move", async () => {
    const root = dir();
    const from = join(root, "old"),
      to = join(root, "new");
    oldState(from);
    const NEWER = '{"id":"20261201-aaaaa","note":"already here"}';
    put(to, "open/20261201-aaaaa.json", NEWER);
    put(to, "open/20261208-zzzzz.json", '{"id":"20261208-zzzzz"}'); // a card the new folder already had

    const r = await migrate(root, from, to);
    expect(r.code).toBe(0);
    const t = tree(to);
    expect(t["open/20261201-aaaaa.json"]).toBe(NEWER);
    expect(t["open/20261208-zzzzz.json"]).toBe('{"id":"20261208-zzzzz"}');
    expect(t["resolved/20261201-bbbbb.json"]).toBe(OLD_ANSWERED);
    expect(t["summaries/pane_7.json"]).toBe('{"summary":"working on saves"}');
    // The skipped old file still exists somewhere under the test's folder.
    expect(Object.values(tree(root))).toContain(OLD_OPEN);
  });

  test("never touches a folder it was not given: a neighbour of DIR and the default old folder stay as they were", async () => {
    const root = dir();
    const from = join(root, "old"),
      to = join(root, "new");
    oldState(from);
    put(root, "neighbour/items/20261201-nnnnn.json", '{"id":"20261201-nnnnn"}');
    put(root, "xdg-state/corgi-inbox/items/20261201-ddddd.json", '{"id":"20261201-ddddd"}');
    const before = { ...tree(join(root, "neighbour")), ...tree(join(root, "xdg-state")) };

    expect((await migrate(root, from, to)).code).toBe(0);
    expect({ ...tree(join(root, "neighbour")), ...tree(join(root, "xdg-state")) }).toEqual(before);
    expect(lstatSync(join(root, "neighbour")).isDirectory()).toBe(true);
    expect(lstatSync(join(root, "xdg-state/corgi-inbox")).isDirectory()).toBe(true);
    expect(existsSync(join(root, "xdg-state/whistle"))).toBe(false);
  });
});
