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
