//! `whistle migrate --from DIR`: brings the corgi-inbox state folder across
//! to Whistle's. Each file moves to its new folder (`items/` → `open/`,
//! `answered/` → `resolved/`, `cards/` → `summaries/`, the rest under their own
//! names); a name already there is skipped and left behind. The old folder is
//! then replaced by a symlink to the new one (what was left behind is kept
//! beside it, renamed). A second run finds the symlink and changes nothing.
//! Files are moved, never rewritten: old items load as cards as they are.
import {
  copyFileSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  linkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, dirname, isAbsolute } from "node:path";

/** Old folder name → new folder name. Anything else keeps its name. */
export const RENAMED: Record<string, string> = {
  items: "open",
  answered: "resolved",
  cards: "summaries",
};

/** `$XDG_STATE_HOME/corgi-inbox` (`~/.local/state/corgi-inbox`). */
export function oldStateDir(env: Record<string, string | undefined> = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "corgi-inbox");
}

export interface MigrateReport {
  from: string;
  to: string;
  /** Nothing was there to move. */
  nothing: boolean;
  /** `from` already was a symlink to `to`. */
  already: boolean;
  /** New folder (relative to `to`) → files moved into it. */
  moved: Record<string, number>;
  /** Paths (relative to `from`) not moved because the name was taken. */
  skipped: string[];
  /** Where the old folder went when something was left in it. */
  leftAt: string | null;
}

const inside = (a: string, b: string) => {
  const r = relative(b, a);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** Moves one file to `dest` unless that name exists. True when moved. */
function moveFile(src: string, dest: string): boolean {
  const st = lstatSync(src);
  if (st.isSymbolicLink()) {
    try {
      symlinkSync(readlinkSync(src), dest);
    } catch (e: any) {
      if (e?.code === "EEXIST") return false;
      throw e;
    }
    unlinkSync(src);
    return true;
  }
  try {
    // A hard link fails if the name exists: an exclusive move that keeps the file as it is.
    linkSync(src, dest);
  } catch (e: any) {
    if (e?.code === "EEXIST") return false;
    if (e?.code !== "EXDEV" && e?.code !== "EPERM") throw e;
    try {
      copyFileSync(src, dest, constants.COPYFILE_EXCL);
    } catch (e2: any) {
      if (e2?.code === "EEXIST") return false;
      throw e2;
    }
    utimesSync(dest, st.atime, st.mtime);
  }
  unlinkSync(src);
  return true;
}

function moveTree(src: string, dest: string, rel: string, toRel: string, r: MigrateReport): void {
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const n of readdirSync(src)) {
    const s = join(src, n),
      d = join(dest, n);
    const st = lstatSync(s);
    if (st.isDirectory()) {
      if (existsSync(d) && !statSync(d).isDirectory()) {
        r.skipped.push(join(rel, n) + "/");
        continue;
      }
      moveTree(s, d, join(rel, n), join(toRel, n), r);
      continue;
    }
    if (moveFile(s, d)) r.moved[toRel] = (r.moved[toRel] ?? 0) + 1;
    else r.skipped.push(join(rel, n));
  }
  try {
    rmdirSync(src);
  } catch {}
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Moves the state in `from` into `to` and leaves a symlink at `from`. */
export function migrate(from0: string, to0: string, now = new Date()): MigrateReport {
  const from = resolve(from0),
    to = resolve(to0);
  const r: MigrateReport = { from, to, nothing: false, already: false, moved: {}, skipped: [], leftAt: null };
  let st;
  try {
    st = lstatSync(from);
  } catch {
    r.nothing = true;
    return r;
  }
  if (st.isSymbolicLink()) {
    const target = resolve(dirname(from), readlinkSync(from));
    const real = existsSync(to) ? realpathSync(to) : to;
    if (target === to || (existsSync(target) && realpathSync(target) === real)) {
      r.already = true;
      return r;
    }
    throw Error(`${from} is a link to ${target}, not to the state folder ${to}: nothing was moved`);
  }
  if (!st.isDirectory()) throw Error(`${from} is not a folder: nothing was moved`);
  const realFrom = realpathSync(from);
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const realTo = realpathSync(to);
  if (inside(realTo, realFrom) || inside(realFrom, realTo))
    throw Error(`the state folder ${to} and the old folder ${from} overlap: set WHISTLE_STATE to another folder`);
  for (const n of readdirSync(from)) {
    const s = join(from, n);
    const newName = RENAMED[n] ?? n;
    const d = join(to, newName);
    if (lstatSync(s).isDirectory()) {
      if (existsSync(d) && !statSync(d).isDirectory()) {
        r.skipped.push(n + "/");
        continue;
      }
      moveTree(s, d, n, newName, r);
    } else if (moveFile(s, d)) r.moved["."] = (r.moved["."] ?? 0) + 1;
    else r.skipped.push(n);
  }
  try {
    rmdirSync(from);
  } catch {
    // Something was left behind: keep it beside the link, under a dated name.
    let left = `${from}.left-${stamp(now)}`;
    for (let i = 2; existsSync(left); i++) left = `${from}.left-${stamp(now)}-${i}`;
    renameSync(from, left);
    r.leftAt = left;
  }
  symlinkSync(to, from);
  return r;
}

export function migrateText(r: MigrateReport): string {
  if (r.nothing) return `nothing to migrate: ${r.from} does not exist\n`;
  if (r.already) return `already migrated: ${r.from} is a link to ${r.to}\n`;
  const out: string[] = [];
  for (const [d, n] of Object.entries(r.moved).sort()) out.push(`moved ${n} file${n === 1 ? "" : "s"} into ${d === "." ? r.to : join(r.to, d)}`);
  if (!Object.keys(r.moved).length) out.push("moved nothing");
  if (r.skipped.length) out.push(`skipped ${r.skipped.length} already there: ${r.skipped.join(", ")}`);
  if (r.leftAt) out.push(`what was skipped is kept at ${r.leftAt}`);
  out.push(`linked ${r.from} -> ${r.to}`);
  return out.join("\n") + "\n";
}

export const migrateUsage = `whistle migrate --from DIR
    Moves the corgi-inbox state folder DIR (usually ~/.local/state/corgi-inbox) into
    Whistle's state folder and leaves a symlink at DIR. Safe to run twice.
    DIR is always named: nothing is moved by default.`;
