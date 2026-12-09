import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { CorgiCli } from "../src/corgi";
import type { Thread } from "../src/threads";

export const FAKE_CORGI = resolve(import.meta.dir, "fake-corgi");
const root = process.env.WHISTLE_TEST_TMP || process.env.CORGI_INBOX_TEST_TMP || resolve(import.meta.dir, "..", ".test-tmp");

export function tmpDir(): string {
  const d = join(root, randomUUID());
  mkdirSync(d, { recursive: true });
  return d;
}
export function cleanup(d: string) {
  rmSync(d, { recursive: true, force: true });
}

/** A fake `corgi` with a plan; `calls()` reads back what it was asked, stdin as bytes. */
export function fakeCorgi(plan: Record<string, unknown>) {
  const dir = tmpDir();
  const log = join(dir, "log.jsonl"),
    planFile = join(dir, "plan.json");
  writeFileSync(planFile, JSON.stringify(plan));
  process.env.FAKE_CORGI_LOG = log;
  process.env.FAKE_CORGI_PLAN = planFile;
  return {
    dir,
    runner: new CorgiCli(FAKE_CORGI),
    calls(): { args: string[]; stdin: Buffer }[] {
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(l => {
          const v = JSON.parse(l);
          return { args: v.args, stdin: Buffer.from(v.stdin_b64, "base64") };
        });
    },
  };
}

export function thread(over: Partial<Thread> = {}): Thread {
  return {
    key: "pane:7",
    pane: 7,
    headless: null,
    title: "A thread",
    provider: "claude",
    section: "idle",
    needsInput: false,
    unread: false,
    status: "idle",
    detail: "",
    workspace: { id: 1, name: "ws" },
    session: "s-7",
    transcript: null,
    cwd: "/w",
    dormant: false,
    changedAt: null,
    ...over,
  };
}

export function listJson(o: { panes?: unknown[]; viewers?: unknown[]; workspaces?: unknown[] }) {
  return JSON.stringify({ ok: true, result: { panes: o.panes ?? [], workspaces: o.workspaces ?? [], headless_sessions: [] }, viewers: o.viewers ?? [] });
}

/** A stand-in for `wl-paste`, following its contract: `--list-types`/`-l` prints the offered
 * MIME types one per line; `--type T`/`-t T`/`--type=T` prints that type's bytes (a text type
 * gets a trailing newline unless `--no-newline`/`-n`); nothing copied: "Nothing is copied" on
 * stderr, exit 1; a type not offered: "not available" on stderr, exit 1. Flags in any order.
 * `fail(stderr)` makes every call fail with that message; `hang()` makes every call sleep. */
export function fakeWlPaste() {
  const dir = tmpDir();
  const bin = join(dir, "wl-paste");
  const name = (mime: string) => mime.replace(/[^A-Za-z0-9]/g, "_");
  writeFileSync(
    bin,
    `#!/bin/sh
D='${dir}'
echo "$*" >> "$D/calls"
if [ -f "$D/hang" ]; then echo $$ > "$D/pid"; exec sleep 10; fi
if [ -f "$D/fail" ]; then cat "$D/fail" >&2; exit 1; fi
list=0; type=; nl=1
while [ $# -gt 0 ]; do
  case "$1" in
    --list-types|-l) list=1 ;;
    --type|-t) shift; type="$1" ;;
    --type=*) type="\${1#--type=}" ;;
    --no-newline|-n) nl=0 ;;
    *) echo "wl-paste stand-in: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
if [ ! -f "$D/types" ]; then echo "Nothing is copied" >&2; exit 1; fi
if [ $list = 1 ]; then cat "$D/types"; exit 0; fi
f="$D/data/$(printf '%s' "$type" | tr -c 'A-Za-z0-9' '_')"
if [ ! -f "$f" ]; then echo "Clipboard content is not available as requested type \\"$type\\"" >&2; exit 1; fi
cat "$f"
case "$type" in text/*|UTF8_STRING|STRING|TEXT) [ $nl = 1 ] && echo ;; esac
exit 0
`,
    { mode: 0o755 },
  );
  mkdirSync(join(dir, "data"));
  return {
    dir,
    bin,
    /** Offers these types, in this order, each with these bytes. */
    offer(types: [mime: string, bytes: string | Uint8Array][]) {
      writeFileSync(join(dir, "types"), types.map(([m]) => `${m}\n`).join(""));
      for (const [m, b] of types) writeFileSync(join(dir, "data", name(m)), b);
    },
    /** The file holding a type's bytes, to size it cheaply (e.g. with truncate). */
    dataFile: (mime: string) => join(dir, "data", name(mime)),
    fail(stderr: string) {
      writeFileSync(join(dir, "fail"), `${stderr}\n`);
    },
    hang() {
      writeFileSync(join(dir, "hang"), "");
    },
    /** The pid of a hung call, once it started. */
    pid: (): number | null => (existsSync(join(dir, "pid")) ? Number(readFileSync(join(dir, "pid"), "utf8").trim()) : null),
    calls: (): string[] => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean) : []),
  };
}
