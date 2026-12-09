//! Carry unsent input across exec in a private file. Only this tab knows its token.
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Screen } from "./screen";

type Drafts = ReturnType<Screen["restartDrafts"]>;
export type Exec = (path: string, argv: string[], env: NodeJS.ProcessEnv) => void;
const marker = "WHISTLE_RESTART_DRAFTS";
const file = (dir: string, token: string) => join(dir, "restart-" + token + ".json");

export function restartTab(dir: string, drafts: Drafts, leave: () => void, exec: Exec) {
  const env = { ...process.env };
  let saved: string | undefined;
  if (drafts.bottom || drafts.pictures.length || drafts.cards.length) {
    const token = randomUUID();
    saved = file(dir, token);
    writeFileSync(saved, JSON.stringify(drafts), { mode: 0o600, flag: "wx" });
    env[marker] = token;
  }
  try {
    leave();
    exec(process.execPath, [process.argv[0], ...process.execArgv, ...process.argv.slice(1)], env);
  } catch (e) {
    if (saved) unlinkSync(saved);
    throw e;
  }
}

export function readRestartDrafts(dir: string, env = process.env): Drafts | null {
  const token = env[marker];
  delete env[marker];
  if (!token || !/^[0-9a-f-]{36}$/.test(token)) return null;
  const path = file(dir, token);
  const raw = readFileSync(path, "utf8");
  unlinkSync(path); // single use, even when the file turns out to be corrupt
  return JSON.parse(raw);
}
