import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `~/.local/state/corgi-inbox`, or `CORGI_INBOX_STATE` (tests). */
export function stateDir(): string {
  return process.env.CORGI_INBOX_STATE || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "corgi-inbox");
}

/** This repo's `corgi-inbox` executable. */
export function selfExe(): string {
  return resolve(import.meta.dir, "..", "corgi-inbox");
}
