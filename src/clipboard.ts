//! Ctrl+V: the picture on the clipboard, read with `wl-paste` (Wayland only for
//! now). An image on the clipboard is kept by its bytes; a clipboard that
//! names image files (a file copied in a file manager, a copied path) is taken
//! as a paste of those paths. Anything else attaches nothing and says why:
//! text is pasted with the terminal's own paste key.
import { attachPaste, keepBytes, MAX_PICTURE_BYTES, TOO_BIG } from "./pictures";

/** The image types taken, the first one offered in this order. */
const IMAGE_TYPES: [mime: string, ext: string][] = [
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
];
/** The text types read for file paths, the first one offered in this order. */
const TEXT_TYPES = ["text/uri-list", "text/plain;charset=utf-8", "text/plain", "UTF8_STRING", "STRING", "TEXT"];
/** A clipboard text longer than this is not a list of picture files. */
const MAX_PATHS_BYTES = 64 * 1024;

export interface ClipboardOptions {
  /** The program that reads the clipboard; `wl-paste` when not given. */
  bin?: string;
  env?: Record<string, string | undefined>;
  /** How long one read may take. */
  timeoutMs?: number;
}

const TEXT_KEY = "your terminal's paste key pastes text";
const NO_PICTURE = `the clipboard holds no picture; ${TEXT_KEY}`;

type Read = { bytes: Uint8Array } | { error: string } | { over: true } | { empty: true };

function read(args: string[], max: number, o: ClipboardOptions): Read {
  const bin = o.bin ?? "wl-paste";
  let r: ReturnType<typeof Bun.spawnSync>;
  try {
    r = Bun.spawnSync([bin, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: o.env ?? process.env, timeout: o.timeoutMs ?? 2000, maxBuffer: max + 1 });
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return { error: `Ctrl+V reads the clipboard with ${bin}, which was not found; ${TEXT_KEY}` };
    return { error: `could not read the clipboard: ${(e as Error).message}` };
  }
  if (r.exitedDueToTimeout) return { error: "the clipboard did not answer; nothing was attached" };
  const out = r.stdout ?? new Uint8Array();
  if (r.exitedDueToMaxBuffer || out.length > max) return { over: true };
  if (r.exitCode !== 0) {
    const why = (r.stderr?.toString() ?? "").trim().split("\n")[0] ?? "";
    // An empty clipboard, or one that lost the type between the two reads.
    if (!why || /nothing is copied|no selection|not available/i.test(why)) return { empty: true };
    return { error: `could not read the clipboard: ${why}` };
  }
  return { bytes: out };
}

/** The clipboard's pictures, kept in `STATE/pictures`, or why nothing was attached. */
export function clipboardPictures(state: string, o: ClipboardOptions = {}): { pictures: string[] } | { error: string } {
  const listed = read(["--list-types"], MAX_PATHS_BYTES, o);
  if ("error" in listed) return listed;
  if (!("bytes" in listed)) return { error: NO_PICTURE };
  const types = new TextDecoder().decode(listed.bytes).split("\n").map(t => t.trim()).filter(Boolean);

  const image = IMAGE_TYPES.find(([mime]) => types.includes(mime));
  if (image) {
    const got = read(["--no-newline", "--type", image[0]], MAX_PICTURE_BYTES, o);
    if ("error" in got) return got;
    if ("over" in got) return { error: TOO_BIG };
    if ("bytes" in got && got.bytes.length) {
      const kept = keepBytes(state, got.bytes, image[1]);
      return kept.ok ? { pictures: [kept.path] } : { error: kept.error };
    }
  }

  const text = TEXT_TYPES.find(t => types.includes(t));
  if (text) {
    const got = read(["--no-newline", "--type", text], MAX_PATHS_BYTES, o);
    if ("error" in got) return got;
    if ("bytes" in got) {
      // A uri-list may carry comment lines.
      const lines = new TextDecoder().decode(got.bytes).split(/\r?\n/).filter(l => !l.startsWith("#"));
      const r = attachPaste(state, lines.join("\n"));
      if (r) return r;
    }
  }
  return { error: NO_PICTURE };
}
