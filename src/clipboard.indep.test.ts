// Independent tests of reading the clipboard's picture (src/clipboard.ts,
// `clipboardPictures`). Expectations come from the requirements, not from the
// code: an image on the clipboard (png, jpeg, webp, gif; png first when several
// are offered) is kept as STATE/pictures/<first 32 hex of the sha256 of its
// bytes>.<png|jpg|webp|gif>, byte for byte, private to its owner, one file per
// set of bytes; a clipboard naming image files (text/uri-list or plain absolute
// paths) is a paste of those paths; anything else, an empty clipboard, an image
// over 20 MiB, a missing or silent or failing reader is a refusal that keeps
// nothing and never throws. The real wl-paste is never run: a stand-in script
// that follows its contract (test/helpers.ts `fakeWlPaste`) is passed as `bin`.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clipboardPictures } from "./clipboard";
import { MAX_PICTURE_BYTES } from "./pictures";
import { cleanup, fakeWlPaste, tmpDir } from "../test/helpers";

const made: string[] = [];
afterEach(() => made.splice(0).forEach(cleanup));
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};
const standIn = () => {
  const f = fakeWlPaste();
  made.push(f.dir);
  return f;
};

/** Where the requirement says `bytes` are kept with this extension. */
const copyOf = (state: string, bytes: string | Uint8Array, ext: string) =>
  join(state, "pictures", `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext}`);
/** Every file under STATE/pictures (temporary files included). */
const kept = (state: string) => (existsSync(join(state, "pictures")) ? readdirSync(join(state, "pictures")) : []);
const errorOf = (r: unknown) => (r && typeof r === "object" && "error" in r && typeof (r as any).error === "string" ? (r as any).error as string : null);

/** Bytes no text decoder keeps: a NUL, 0xFF, a lone high byte, and a trailing newline. */
const BINARY = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x1a, 0x80, 0x00, 0x0a]);

describe("an image on the clipboard is kept by its bytes", () => {
  test("png: kept byte for byte under the hash of its bytes, private to its owner, and that path is returned", () => {
    const wl = standIn(), state = dir();
    wl.offer([["image/png", BINARY]]);
    const r = clipboardPictures(state, { bin: wl.bin });
    const want = copyOf(state, BINARY, "png");
    expect(r).toEqual({ pictures: [want] });
    expect(new Uint8Array(readFileSync(want))).toEqual(BINARY);
    expect(kept(state)).toEqual([want.split("/").at(-1)!]);
    expect(statSync(want).mode & 0o777).toBe(0o600);
    expect(statSync(join(state, "pictures")).mode & 0o777).toBe(0o700);
  });

  test.each([
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
    ["image/gif", "gif"],
  ])("%s is kept with the extension .%s", (mime, ext) => {
    const wl = standIn(), state = dir();
    const bytes = `bytes of a ${mime}`;
    wl.offer([[mime, bytes]]);
    expect(clipboardPictures(state, { bin: wl.bin })).toEqual({ pictures: [copyOf(state, bytes, ext)] });
    expect(readFileSync(copyOf(state, bytes, ext), "utf8")).toBe(bytes);
  });

  test("the same bytes pasted twice are one file; other bytes are another", () => {
    const wl = standIn(), state = dir();
    wl.offer([["image/png", "the same picture"]]);
    const first = clipboardPictures(state, { bin: wl.bin });
    const second = clipboardPictures(state, { bin: wl.bin });
    expect(first).toEqual({ pictures: [copyOf(state, "the same picture", "png")] });
    expect(second).toEqual(first);
    expect(kept(state)).toHaveLength(1);
    wl.offer([["image/png", "a different picture"]]);
    expect(clipboardPictures(state, { bin: wl.bin })).toEqual({ pictures: [copyOf(state, "a different picture", "png")] });
    expect(kept(state)).toHaveLength(2);
  });

  test("png offered after other image types and text is still the one taken", () => {
    const wl = standIn(), state = dir();
    wl.offer([
      ["text/plain", "a caption"],
      ["image/jpeg", "jpeg bytes"],
      ["image/webp", "webp bytes"],
      ["image/png", "png bytes"],
      ["image/gif", "gif bytes"],
    ]);
    expect(clipboardPictures(state, { bin: wl.bin })).toEqual({ pictures: [copyOf(state, "png bytes", "png")] });
    expect(kept(state)).toHaveLength(1);
  });
});

describe("a clipboard that names image files is a paste of those paths", () => {
  test("text/uri-list: percent-encoded file:// URLs, CRLF line ends and # comments; each kept by its bytes with its own extension", () => {
    const wl = standIn(), state = dir(), d = dir();
    const a = join(d, "my shot (1).png");
    const b = join(d, "Photo.JPEG");
    writeFileSync(a, "first picture");
    writeFileSync(b, "second picture");
    const url = (p: string) => `file://${p.split("/").map(encodeURIComponent).join("/")}`;
    expect(url(a)).toContain("%20"); // the fixture does exercise percent-decoding
    wl.offer([
      ["x-special/gnome-copied-files", `copy\n${url(a)}`],
      ["text/uri-list", `# copied from a file manager\r\n${url(a)}\r\n${url(b)}\r\n`],
    ]);
    expect(clipboardPictures(state, { bin: wl.bin })).toEqual({ pictures: [copyOf(state, "first picture", "png"), copyOf(state, "second picture", "jpeg")] });
    expect(readFileSync(copyOf(state, "second picture", "jpeg"), "utf8")).toBe("second picture");
  });

  test("plain text that is absolute paths of image files, one per line, is those pictures", () => {
    const wl = standIn(), state = dir(), d = dir();
    const a = join(d, "a.gif");
    const b = join(d, "b.webp");
    writeFileSync(a, "gif file");
    writeFileSync(b, "webp file");
    const text = `${a}\n${b}`;
    wl.offer([
      ["text/plain;charset=utf-8", text],
      ["text/plain", text],
      ["UTF8_STRING", text],
    ]);
    expect(clipboardPictures(state, { bin: wl.bin })).toEqual({ pictures: [copyOf(state, "gif file", "gif"), copyOf(state, "webp file", "webp")] });
  });
});

describe("no picture on the clipboard: a refusal, nothing kept", () => {
  test.each([
    ["words", () => "what about this?"],
    ["the path of a file that is not an image", (d: string) => (writeFileSync(join(d, "notes.txt"), "notes"), join(d, "notes.txt"))],
    ["the path of an image that does not exist", (d: string) => join(d, "missing.png")],
  ])("plain text that is %s", (_n, make) => {
    const wl = standIn(), state = dir(), d = dir();
    const text = make(d);
    wl.offer([
      ["text/plain;charset=utf-8", text],
      ["text/plain", text],
    ]);
    const r = clipboardPictures(state, { bin: wl.bin });
    expect(errorOf(r)).toMatch(/no picture/i);
    expect(r).not.toHaveProperty("pictures");
    expect(kept(state)).toEqual([]);
  });

  test("an empty clipboard", () => {
    const wl = standIn(), state = dir();
    const r = clipboardPictures(state, { bin: wl.bin });
    expect(wl.calls().length).toBeGreaterThan(0); // the stand-in was asked
    expect(errorOf(r)).toMatch(/no picture/i);
    expect(kept(state)).toEqual([]);
  });
});

describe("the 20 MiB limit", () => {
  test("an image of exactly 20 MiB is kept whole", () => {
    const wl = standIn(), state = dir();
    wl.offer([["image/png", ""]]);
    truncateSync(wl.dataFile("image/png"), MAX_PICTURE_BYTES); // sparse: zeros, nothing really written
    const want = copyOf(state, new Uint8Array(MAX_PICTURE_BYTES), "png");
    expect(clipboardPictures(state, { bin: wl.bin })).toEqual({ pictures: [want] });
    expect(statSync(want).size).toBe(MAX_PICTURE_BYTES);
  });

  test("one byte more: a refusal that says it is over 20 MB, and nothing is kept", () => {
    const wl = standIn(), state = dir();
    wl.offer([["image/png", ""]]);
    truncateSync(wl.dataFile("image/png"), MAX_PICTURE_BYTES + 1);
    const r = clipboardPictures(state, { bin: wl.bin });
    expect(errorOf(r)).toMatch(/20\s*MB/i);
    expect(r).not.toHaveProperty("pictures");
    expect(kept(state)).toEqual([]);
  });
});

describe("a reader that cannot answer: a refusal, never a throw, nothing kept", () => {
  test("the program is not there", () => {
    const state = dir();
    let r: unknown;
    expect(() => (r = clipboardPictures(state, { bin: join(dir(), "no-such-wl-paste") }))).not.toThrow();
    expect(errorOf(r)).toBeTruthy();
    expect(kept(state)).toEqual([]);
  });

  test("the program fails for another reason: the refusal carries that reason", () => {
    const wl = standIn(), state = dir();
    wl.offer([["image/png", "would be a picture"]]);
    wl.fail("Failed to connect to a Wayland server");
    const r = clipboardPictures(state, { bin: wl.bin });
    expect(errorOf(r)).toContain("Failed to connect to a Wayland server");
    expect(kept(state)).toEqual([]);
  });

  test("the program does not answer within timeoutMs: the call returns soon with a refusal, and the reader is stopped", () => {
    const wl = standIn(), state = dir();
    wl.offer([["image/png", "too late"]]);
    wl.hang(); // every call sleeps 10 s
    const started = performance.now();
    const r = clipboardPictures(state, { bin: wl.bin, timeoutMs: 200 });
    const took = performance.now() - started;
    // 200 ms asked for; well under the 2 s a default would give and far under the stand-in's 10 s sleep.
    expect(took).toBeLessThan(1500);
    expect(errorOf(r)).toBeTruthy();
    expect(kept(state)).toEqual([]);
    const pid = wl.pid();
    expect(pid).not.toBeNull();
    let alive = true;
    try {
      process.kill(pid!, 0);
    } catch {
      alive = false;
    }
    if (alive) process.kill(pid!, "SIGKILL"); // leave nothing behind, then report it
    expect(alive).toBe(false);
  });
});
