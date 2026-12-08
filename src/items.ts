//! Declared decisions: one JSON file per item an agent files for the owner.
//! Open items live in `items/<id>.json`; answered ones move to `answered/`,
//! withdrawn ones to `withdrawn/`. Every write goes to a temporary name and is
//! renamed into place, so a reader never sees half a file. Closing an item
//! starts with the rename out of `items/`, so two closers cannot both win.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Thread } from "./threads";

/** The kinds, in the order the tab brings them. */
export const KINDS = ["approval", "chore", "direction", "look"] as const;
export type Kind = (typeof KINDS)[number];

/** Who filed the item, from the environment `ask` ran in; never typed by the agent. */
export interface Asker {
  pane: number | null;
  headless: number | null;
  provider: string | null;
  session: string | null;
  workspace: { id: number; name: string } | null;
  cwd: string;
  /** The thread's title when it asked, for showing it after the thread is gone. */
  title: string | null;
}

export interface ItemOption {
  label: string;
  /** What the owner would see or get. */
  line: string;
}

export interface Item {
  id: string;
  /** ISO time. */
  created: string;
  from: Asker;
  kind: Kind;
  question: string;
  options: ItemOption[];
  pick: { label: string; why: string } | null;
  blocks: string;
  pictures: string[];
  /** The agent already went ahead with its pick; the owner only needs to object. */
  ships_unless: boolean;
  /** Set when the owner objected to a ships-unless item, which made it a normal item. */
  objected_at?: string;
  answer?: string;
  answered_at?: string;
  /** Whether the answer reached a thread. */
  reached?: boolean;
  /** Where the answer went. */
  sent_to?: string;
  withdrawn_at?: string;
}

export const MAX_OPTIONS = 9;

/** Wrysk, 2026-12-08: a shipped item with no objection leaves the list after 3 days. */
export const SHIPPED_DAYS = 3;
export const NO_OBJECTION = `no objection: left the shipped list after ${SHIPPED_DAYS} days`;

// ---- making an item ----

export interface AskInput {
  kind?: string;
  question?: string;
  options?: string[];
  pick?: string;
  why?: string;
  blocks?: string;
  pictures?: string[];
  shipsUnless?: boolean;
}

const oneLine = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** `"A: dark sky"` → label A, line "dark sky". Without a colon the whole text is the label. */
export function parseOption(s: string): ItemOption {
  const t = oneLine(s);
  const m = /^([^:]{1,40}?)\s*:\s*(.*)$/.exec(t);
  return m ? { label: m[1].trim(), line: m[2].trim() } : { label: t, line: "" };
}

/** Checks what an agent asked for and builds the item, or says what is wrong. */
export function buildItem(
  input: AskInput,
  from: Asker,
  now: Date,
  exists: (path: string) => boolean = existsSync,
): { ok: true; item: Omit<Item, "id"> } | { ok: false; error: string } {
  const kind = oneLine(input.kind);
  if (!kind) return { ok: false, error: `--kind is required: one of ${KINDS.join(", ")}` };
  if (!(KINDS as readonly string[]).includes(kind)) return { ok: false, error: `unknown kind "${kind}": use one of ${KINDS.join(", ")}` };
  const question = oneLine(input.question);
  if (!question) return { ok: false, error: "--question is required: one plain sentence, readable with no other context" };
  if (question.length > 500) return { ok: false, error: "the question is over 500 characters: keep it to one sentence" };
  const options = (input.options ?? []).map(parseOption);
  if (options.some(o => !o.label)) return { ok: false, error: "an --option is empty" };
  if (options.length > MAX_OPTIONS) return { ok: false, error: `at most ${MAX_OPTIONS} options (the owner picks with one digit)` };
  const labels = options.map(o => o.label.toLowerCase());
  if (new Set(labels).size !== labels.length) return { ok: false, error: "two options have the same label" };
  if (kind !== "chore" && options.length === 0) return { ok: false, error: `a ${kind} needs --option "LABEL: what the owner would see or get" (only a chore may have none)` };
  let pick: Item["pick"] = null;
  const pickLabel = oneLine(input.pick);
  if (pickLabel) {
    const o = options.find(x => x.label.toLowerCase() === pickLabel.toLowerCase());
    if (!o) return { ok: false, error: `--pick "${pickLabel}" is not one of the option labels (${options.map(x => x.label).join(", ") || "none given"})` };
    const why = oneLine(input.why);
    if (!why) return { ok: false, error: "--pick needs --why: one line on why" };
    pick = { label: o.label, why };
  } else if (options.length) return { ok: false, error: "--pick is required: your own recommendation, one of the option labels" };
  else if (oneLine(input.why)) return { ok: false, error: "--why goes with --pick" };
  const shipsUnless = !!input.shipsUnless;
  if (shipsUnless && kind === "approval") return { ok: false, error: "--ships-unless is not allowed on an approval: an approval waits for the owner" };
  if (shipsUnless && kind === "chore") return { ok: false, error: "--ships-unless is not allowed on a chore: only the owner can do it" };
  // Wrysk, 2026-12-08: only a look call may ship without Wrysk; every other question waits.
  if (shipsUnless && kind !== "look") return { ok: false, error: `--ships-unless is only for a look call: a ${kind} waits for the owner` };
  if (shipsUnless && !pick) return { ok: false, error: "--ships-unless needs --pick: what you went ahead with" };
  const pictures: string[] = [];
  for (const p0 of input.pictures ?? []) {
    const p = p0.trim();
    if (!p.startsWith("/")) return { ok: false, error: `--picture must be an absolute path: ${p}` };
    if (!exists(p)) return { ok: false, error: `--picture does not exist: ${p}` };
    pictures.push(p);
  }
  return {
    ok: true,
    item: {
      created: now.toISOString(),
      from,
      kind: kind as Kind,
      question,
      options,
      pick,
      blocks: oneLine(input.blocks),
      pictures,
      ships_unless: shipsUnless,
    },
  };
}

// ---- the store ----

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** Local midnight before `now`, in ms. */
export function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function isItem(v: any): v is Item {
  return (
    v &&
    typeof v === "object" &&
    typeof v.id === "string" &&
    typeof v.question === "string" &&
    typeof v.created === "string" &&
    (KINDS as readonly string[]).includes(v.kind) &&
    Array.isArray(v.options) &&
    v.from &&
    typeof v.from === "object"
  );
}

/** A valid item file name, which is also a valid id. */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export type CloseResult = { ok: true; item: Item } | { ok: false; why: "not-open" | "answered" | "withdrawn" };

export class ItemStore {
  constructor(readonly dir: string) {}

  get openDir() {
    return join(this.dir, "items");
  }
  get answeredDir() {
    return join(this.dir, "answered");
  }
  get withdrawnDir() {
    return join(this.dir, "withdrawn");
  }

  ensure(): void {
    for (const d of [this.openDir, this.answeredDir, this.withdrawnDir]) mkdirSync(d, { recursive: true, mode: 0o700 });
  }

  private tmp(dir: string, id: string) {
    return join(dir, `.tmp-${id}-${randomBytes(4).toString("hex")}`);
  }

  /** Writes `item` whole to a temporary name in `dir` and renames it to `<id>.json`. */
  private writeWhole(dir: string, item: Item): void {
    const t = this.tmp(dir, item.id);
    writeFileSync(t, JSON.stringify(item, null, 1) + "\n", { mode: 0o600 });
    renameSync(t, join(dir, `${item.id}.json`));
  }

  private read(path: string): Item | null {
    try {
      const v = JSON.parse(readFileSync(path, "utf8"));
      return isItem(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** Files a new item and returns it with its id. The id is new in all three folders. */
  file(item: Omit<Item, "id">, now = new Date()): Item {
    this.ensure();
    for (let attempt = 0; attempt < 50; attempt++) {
      const bytes = randomBytes(5);
      const suffix = [...bytes].map(b => ALPHABET[b % ALPHABET.length]).join("");
      const id = `${localDate(now)}-${suffix}`;
      if (existsSync(join(this.answeredDir, `${id}.json`)) || existsSync(join(this.withdrawnDir, `${id}.json`))) continue;
      const full: Item = { id, ...item };
      const t = this.tmp(this.openDir, id);
      writeFileSync(t, JSON.stringify(full, null, 1) + "\n", { mode: 0o600 });
      try {
        // link fails if the name exists: an exclusive create of a complete file.
        linkSync(t, join(this.openDir, `${id}.json`));
      } catch (e: any) {
        if (e?.code === "EEXIST") continue;
        throw e;
      } finally {
        try {
          unlinkSync(t);
        } catch {}
      }
      return full;
    }
    throw Error("could not find a free item id");
  }

  /** Every open item (ships-unless ones included). Unreadable files are skipped. */
  open(): Item[] {
    let names: string[];
    try {
      names = readdirSync(this.openDir);
    } catch {
      return [];
    }
    const out: Item[] = [];
    for (const n of names) {
      if (!n.endsWith(".json") || n.startsWith(".")) continue;
      const it = this.read(join(this.openDir, n));
      if (it && `${it.id}.json` === n) out.push(it);
    }
    return out;
  }

  get(id: string): Item | null {
    if (!ID_RE.test(id)) return null;
    return this.read(join(this.openDir, `${id}.json`));
  }

  /** Where a closed item went, if it did. */
  closed(id: string): { item: Item; how: "answered" | "withdrawn" } | null {
    if (!ID_RE.test(id)) return null;
    const a = this.read(join(this.answeredDir, `${id}.json`));
    if (a) return { item: a, how: "answered" };
    const w = this.read(join(this.withdrawnDir, `${id}.json`));
    return w ? { item: w, how: "withdrawn" } : null;
  }

  /** Moves an open item to `dir` with `fields` added. It is first claimed
   * (renamed to a claim name in `items/`), so if someone else closed it in
   * the meantime this one fails cleanly; then the whole closed item is
   * written to a temporary name in `dir` and renamed into place, so a closed
   * file always holds its answer. */
  private closeInto(dir: string, id: string, fields: Partial<Item>): CloseResult {
    if (!ID_RE.test(id)) return { ok: false, why: "not-open" };
    this.ensure();
    const src = join(this.openDir, `${id}.json`),
      claim = this.claimPath(id);
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(src, claim);
        break;
      } catch (e: any) {
        if (e?.code !== "ENOENT") throw e;
        // Another change holds the item under the claim name for a moment.
        if (attempt < 20 && existsSync(claim)) {
          Bun.sleepSync(25);
          continue;
        }
        const c = this.closed(id);
        return { ok: false, why: c ? c.how : "not-open" };
      }
    }
    const it = this.read(claim);
    if (!it) {
      renameSync(claim, src);
      return { ok: false, why: "not-open" };
    }
    const next = { ...it, ...fields };
    try {
      this.writeWhole(dir, next);
    } catch (e) {
      renameSync(claim, src);
      throw e;
    }
    unlinkSync(claim);
    return { ok: true, item: next };
  }

  answer(id: string, fields: { answer: string; reached: boolean; sent_to: string }, now = new Date()): CloseResult {
    return this.closeInto(this.answeredDir, id, { ...fields, answered_at: now.toISOString() });
  }

  /** Closes every ships-unless item older than `ageMs` as "no objection".
   * Nothing is sent: the thread already went ahead. Returns what it closed. */
  expireShipped(now = Date.now(), ageMs = SHIPPED_DAYS * 86_400_000): Item[] {
    const out: Item[] = [];
    for (const it of this.open()) {
      if (!it.ships_unless) continue;
      const t = Date.parse(it.created);
      if (!Number.isFinite(t) || now - t < ageMs) continue;
      const r = this.answer(it.id, { answer: NO_OBJECTION, reached: false, sent_to: "" }, new Date(now));
      if (r.ok) out.push(r.item);
    }
    return out;
  }

  withdraw(id: string, now = new Date()): CloseResult {
    return this.closeInto(this.withdrawnDir, id, { withdrawn_at: now.toISOString() });
  }

  private claimPath(id: string) {
    return join(this.openDir, `.claim-${id}.json`);
  }

  /** Changes an open item in place. While it changes it sits under a claim
   * name, so a withdraw at the same moment cannot be undone by this write. */
  update(id: string, fn: (it: Item) => Item): Item | null {
    if (!ID_RE.test(id)) return null;
    const src = join(this.openDir, `${id}.json`),
      claim = this.claimPath(id);
    try {
      renameSync(src, claim);
    } catch {
      return null;
    }
    try {
      const it = this.read(claim);
      if (!it) {
        renameSync(claim, src);
        return null;
      }
      const next = { ...fn(it), id: it.id };
      this.writeWhole(this.openDir, next);
      unlinkSync(claim);
      return next;
    } catch (e) {
      try {
        if (!existsSync(src)) renameSync(claim, src);
      } catch {}
      throw e;
    }
  }

  /** Today's count: filed today, closed (answered or withdrawn) today, open now
   * (ships-unless items are not counted as open: they wait on nobody), and
   * when the oldest open one was filed. */
  count(now = Date.now()): DailyCount {
    const midnight = startOfDay(now);
    const open = this.open();
    const waiting = open.filter(i => !i.ships_unless);
    let filed = open.filter(i => Date.parse(i.created) >= midnight).length;
    let closed = 0;
    for (const [dir, field] of [
      [this.answeredDir, "answered_at"],
      [this.withdrawnDir, "withdrawn_at"],
    ] as const) {
      let names: string[] = [];
      try {
        names = readdirSync(dir);
      } catch {}
      for (const n of names) {
        if (!n.endsWith(".json") || n.startsWith(".")) continue;
        const p = join(dir, n);
        // Closed today means written today: the stat rules out the rest without reading them.
        try {
          if (statSync(p).mtimeMs < midnight) continue;
        } catch {
          continue;
        }
        const it = this.read(p);
        if (!it) continue;
        const at = Date.parse(it[field] ?? "");
        if (at >= midnight) closed++;
        if (Date.parse(it.created) >= midnight) filed++;
      }
    }
    const oldest = waiting.reduce<number | null>((m, i) => {
      const t = Date.parse(i.created);
      return Number.isFinite(t) && (m === null || t < m) ? t : m;
    }, null);
    return { filed, closed, open: waiting.length, oldest, shipped: open.length - waiting.length };
  }
}

export interface DailyCount {
  filed: number;
  closed: number;
  /** Open items that wait on the owner. */
  open: number;
  /** When the oldest of those was filed, in ms. */
  oldest: number | null;
  /** Ships-unless items in the digest. */
  shipped: number;
}

// ---- the tab's view of items ----

/** The order the tab brings normal items in: approval and chore, then
 * direction, then look; within a kind, items that block something first,
 * then the oldest. Items put to the back come after all others, in the order
 * they were put there. */
export function decisionOrder(items: Item[], later: string[] = []): Item[] {
  const normal = items.filter(i => !i.ships_unless);
  const rank = (k: Kind) => (k === "approval" || k === "chore" ? 0 : k === "direction" ? 1 : 2);
  const laterAt = new Map(later.map((id, i) => [id, i]));
  return normal.sort((a, b) => {
    const la = laterAt.get(a.id) ?? -1,
      lb = laterAt.get(b.id) ?? -1;
    if (la !== lb) return la - lb;
    if (rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
    const ba = a.blocks ? 0 : 1,
      bb = b.blocks ? 0 : 1;
    if (ba !== bb) return ba - bb;
    const ca = Date.parse(a.created),
      cb = Date.parse(b.created);
    if (ca !== cb) return ca - cb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** The ships-unless digest, newest first. */
export function shippedItems(items: Item[]): Item[] {
  return items.filter(i => i.ships_unless).sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.id < b.id ? 1 : -1));
}

/** The live thread that asked, or null when it no longer exists. The
 * conversation (provider and session) decides when the item knows it; a pane
 * whose session is not known (asleep, or the list not read yet) counts. */
export function threadFor(item: Item, threads: Thread[]): Thread | null {
  const f = item.from;
  if (f.session) {
    const same = threads.find(t => t.session === f.session && (!f.provider || !t.provider || t.provider === f.provider));
    if (same) return same;
  }
  const at =
    f.pane !== null && f.pane !== undefined
      ? threads.find(t => t.pane === f.pane)
      : f.headless !== null && f.headless !== undefined
        ? threads.find(t => t.headless === f.headless)
        : undefined;
  if (!at) return null;
  if (f.session && at.session && at.session !== f.session) return null;
  return at;
}

/** Whether two askers are the same thread: the same conversation when both
 * know it, else the same pane or headless session, else the same folder
 * outside Corgi. */
export function sameAsker(a: Asker, b: Asker): boolean {
  if (a.session && b.session) return a.session === b.session;
  if (a.pane !== null && b.pane !== null) return a.pane === b.pane;
  if (a.headless !== null && b.headless !== null) return a.headless === b.headless;
  if (a.pane === null && b.pane === null && a.headless === null && b.headless === null) return a.cwd === b.cwd;
  return false;
}

/** The owner's answer: the picked option, a typed note after it, or the typed text alone. */
export function composeAnswer(item: Item, pick: number | null, text: string): string {
  const note = text.trim();
  const o = pick !== null ? item.options[pick] : undefined;
  const chosen = o ? (o.line ? `${o.label}: ${o.line}` : o.label) : "";
  if (chosen && note) return `${chosen} — ${note}`;
  return chosen || note;
}

/** What the asking thread receives. */
export function messageFor(item: Item, answer: string): string {
  if (item.objected_at && item.pick) return `Objection to what you shipped for "${item.question}" (you went ahead with ${item.pick.label}): ${answer}`;
  return `Answer to your question "${item.question}": ${answer}`;
}

/** Where an item came from, for the screen. */
export function askerPlace(f: Asker): string {
  const where = f.pane !== null ? `pane ${f.pane}` : f.headless !== null ? `headless ${f.headless}` : f.cwd;
  const ws = f.workspace?.name;
  const title = f.title?.trim();
  return [ws, title].filter(Boolean).join(" · ") + (ws || title ? ` (${where})` : where);
}
