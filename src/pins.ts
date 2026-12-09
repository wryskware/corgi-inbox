//! Pinned threads: the threads you keep in the list even when nothing waits,
//! so there is always a row to write to them from. Kept in the state folder as
//! `pins.json`. A thread is remembered by its provider and session when Corgi
//! gives them (it stays pinned when it comes back in another pane), else by its
//! key. A pin whose thread is not there is kept, and one not seen for 30 days
//! is dropped.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { summaryKey, type Thread } from "./threads";

export const PIN_DAYS = 30;
const DAY = 86_400_000;
/** How stale a pin's `seen` may get before it is written again, so the file is not rewritten on every watch event. */
const SEEN_STEP = 3_600_000;

export interface Pin {
  /** `provider:session`, when it was known. */
  session: string | null;
  /** `pane:N` or `headless:N`, when it was pinned or last seen. */
  key: string;
  /** The thread's title when last seen, for reading the file by hand. */
  title: string;
  /** When its thread was last seen, ms. */
  seen: number;
}

/** Whether pin `p` stands for thread `t`: by session when the pin has one, else by key. */
export function pinMatches(p: Pin, t: Thread): boolean {
  if (p.session) return summaryKey(t) === p.session;
  return p.key === t.key;
}

function valid(x: unknown): x is Pin {
  const p = x as Pin;
  return !!p && typeof p === "object" && typeof p.key === "string" && (p.session === null || typeof p.session === "string") && typeof p.seen === "number";
}

/** Reads `pins.json` from `state`. No file is no pins; a file that cannot be read or parsed is no pins and an error. */
export function readPins(state: string): { pins: Pin[]; error: string | null } {
  let text: string;
  try {
    text = readFileSync(join(state, "pins.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { pins: [], error: null };
    return { pins: [], error: `pins.json could not be read (${(e as Error).message}); no threads are pinned` };
  }
  try {
    const j = JSON.parse(text);
    const list = Array.isArray(j?.pins) ? j.pins : null;
    if (!list) throw Error("no pins list");
    return { pins: list.filter(valid).map((p: Pin) => ({ session: p.session, key: p.key, title: typeof p.title === "string" ? p.title : "", seen: p.seen })), error: null };
  } catch (e) {
    return { pins: [], error: `pins.json is not readable (${(e as Error).message}); no threads are pinned` };
  }
}

/** Writes `pins.json` whole to a temporary name and renames it; owner-only, as the other state files. */
export function writePins(state: string, pins: Pin[]) {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const f = join(state, "pins.json");
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pins }, null, 1) + "\n", { mode: 0o600 });
  renameSync(tmp, f);
}

/** The pins, in memory and (with a state folder) on disk. */
export class Pins {
  private pins: Pin[] = [];
  /** Why the file could not be read or written, once, for the status line. */
  error: string | null = null;

  constructor(
    private readonly state: string | undefined,
    private readonly now: () => number,
  ) {
    if (!state) return;
    const r = readPins(state);
    this.pins = r.pins;
    this.error = r.error;
  }

  get list(): readonly Pin[] {
    return this.pins;
  }

  has(t: Thread): boolean {
    return this.pins.some(p => pinMatches(p, t));
  }

  /** Pins `t`, or unpins it when it is pinned. Returns whether it is pinned now. */
  toggle(t: Thread): boolean {
    const before = this.pins.length;
    this.pins = this.pins.filter(p => !pinMatches(p, t));
    const pinned = this.pins.length === before;
    if (pinned) this.pins.push({ session: summaryKey(t), key: t.key, title: t.title, seen: this.now() });
    this.save();
    return pinned;
  }

  /** After the threads are known: each pin seen now is stamped (and given its session once known), and a pin unseen for 30 days dropped. */
  touch(threads: Thread[]) {
    const now = this.now();
    let changed = false;
    const keep: Pin[] = [];
    for (const p of this.pins) {
      const t = threads.find(x => pinMatches(p, x));
      if (t) {
        const session = p.session ?? summaryKey(t);
        if (session !== p.session || t.key !== p.key || t.title !== p.title || now - p.seen >= SEEN_STEP) {
          keep.push({ session, key: t.key, title: t.title, seen: now });
          changed = true;
        } else keep.push(p);
      } else if (now - p.seen > PIN_DAYS * DAY) changed = true;
      else keep.push(p);
    }
    this.pins = keep;
    if (changed) this.save();
  }

  private save() {
    if (!this.state) return;
    try {
      writePins(this.state, this.pins);
    } catch (e) {
      this.error = `pins could not be saved: ${(e as Error).message}`;
    }
  }
}
