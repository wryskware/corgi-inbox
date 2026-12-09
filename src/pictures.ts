//! Pictures pasted into an input. The terminal delivers a pasted image as the
//! absolute path of a file it saved (Corgi deletes those after a while), and a
//! file dragged in as its path, maybe quoted, with escaped spaces, or as a
//! `file://` URL. A paste that is nothing but such paths, one per line, each an
//! existing image file, is a picture; anything else stays text. The file is
//! copied into the state folder, named by its bytes, and the copy is what a
//! message carries.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

export const PICTURE_EXTS = ["png", "jpg", "jpeg", "gif", "webp"] as const;
/** A larger file is refused, with a note, and nothing is attached. */
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;

/** `STATE/pictures`. */
export const picturesDir = (state: string) => join(state, "pictures");

const isPicture = (p: string) => {
  if (!p.startsWith("/") || !(PICTURE_EXTS as readonly string[]).includes(extname(p).slice(1).toLowerCase())) return false;
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** The file one pasted line names, or null. The line as it is wins over its
 * unescaped form, so a name with a real backslash in it still counts. */
function onePath(line: string): string | null {
  let s = line.trim();
  if (s.length >= 2 && (s[0] === "'" || s[0] === '"') && s[s.length - 1] === s[0]) s = s.slice(1, -1);
  const url = /^file:\/\/(?:localhost)?(\/.*)$/.exec(s);
  if (url) {
    try {
      s = decodeURIComponent(url[1]);
    } catch {
      return null;
    }
  }
  for (const c of [s, s.replace(/\\(.)/g, "$1")]) if (isPicture(c)) return c;
  return null;
}

/** The pictures a paste names, or null when it is text. Blank lines are skipped. */
export function pastedPictures(text: string): string[] | null {
  const lines = text.trim().split("\n").filter(l => l.trim());
  if (!lines.length) return null;
  const out: string[] = [];
  for (const l of lines) {
    const p = onePath(l);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

export const TOO_BIG = `that picture is over ${MAX_PICTURE_BYTES / 1024 / 1024} MB; nothing was attached`;

type Kept = { ok: true; path: string } | { ok: false; error: string };

/** Keeps a picture's bytes as `STATE/pictures/<first 32 hex of their sha256>.<ext>`; the same bytes are one file. */
export function keepBytes(state: string, bytes: Uint8Array, ext: string): Kept {
  try {
    if (bytes.length > MAX_PICTURE_BYTES) return { ok: false, error: TOO_BIG };
    const dir = picturesDir(state);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext.toLowerCase()}`);
    if (!existsSync(path)) {
      const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
      writeFileSync(tmp, bytes, { mode: 0o600 });
      renameSync(tmp, path);
    }
    return { ok: true, path };
  } catch (e) {
    return { ok: false, error: `could not keep the picture: ${(e as Error).message}; nothing was attached` };
  }
}

/** Copies a picture file into `STATE/pictures`, as `keepBytes` names it. */
export function keepPicture(state: string, src: string): Kept {
  try {
    if (statSync(src).size > MAX_PICTURE_BYTES) return { ok: false, error: TOO_BIG };
    return keepBytes(state, readFileSync(src), extname(src).slice(1));
  } catch (e) {
    return { ok: false, error: `could not keep the picture: ${(e as Error).message}; nothing was attached` };
  }
}

/** A paste: the kept copies of the pictures it names, a refusal, or null when it is text.
 * All or nothing: one refused picture attaches none. */
export function attachPaste(state: string, text: string): { pictures: string[] } | { error: string } | null {
  const srcs = pastedPictures(text);
  if (!srcs) return null;
  // Sizes first, so a refused paste leaves no copy behind that no message points at.
  for (const s of srcs) {
    try {
      if (statSync(s).size > MAX_PICTURE_BYTES) return { error: TOO_BIG };
    } catch {}
  }
  const pictures: string[] = [];
  for (const s of srcs) {
    const r = keepPicture(state, s);
    if (!r.ok) return { error: r.error };
    if (!pictures.includes(r.path)) pictures.push(r.path);
  }
  return { pictures };
}
