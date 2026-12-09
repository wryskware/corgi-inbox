import { homedir } from "node:os";
import { join, resolve } from "node:path";

type Env = Record<string, string | undefined>;

/** A setting: `WHISTLE_<name>` first, then the old `CORGI_INBOX_<oldName>`
 * (the program was called corgi-inbox), else undefined. Empty counts as unset. */
export function setting(name: string, oldName: string = name, env: Env = process.env): string | undefined {
  return env[`WHISTLE_${name}`] || env[`CORGI_INBOX_${oldName}`] || undefined;
}

/** `WHISTLE_STATE`, else `CORGI_INBOX_STATE`, else `$XDG_STATE_HOME/whistle` (`~/.local/state/whistle`). */
export function stateDir(env: Env = process.env): string {
  return setting("STATE", "STATE", env) || join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "whistle");
}

/** This repo's `whistle` executable. */
export function selfExe(): string {
  return resolve(import.meta.dir, "..", "whistle");
}
