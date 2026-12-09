// Independent tests of what counts as a pasted picture and how it is kept
// (src/pictures.ts, through `attachPaste`, the call the tab makes with a
// bracketed paste's text). Expectations come from the feature's requirements:
// a paste is a picture only when every line of it is an absolute path to an
// existing regular file named .png/.jpg/.jpeg/.gif/.webp (any case), maybe
// quoted, with escaped spaces, or a percent-encoded file:// URL; anything else
// is text. A picture is copied to STATE/pictures/<first 32 hex of the sha256 of
// its bytes>.<ext lowercased>; the same bytes are one file; a file over 20 MB
// is refused and nothing is copied. Real small files in temporary folders; no
// image format is checked, so a few bytes with an image name is a picture.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { attachPaste } from "./pictures";
import { cleanup, tmpDir } from "../test/helpers";

const made: string[] = [];
afterEach(() => made.splice(0).forEach(cleanup));
const dir = () => {
  const d = tmpDir();
  made.push(d);
  return d;
};

/** A file with these bytes. */
function file(d: string, name: string, bytes: string | Buffer = `bytes of ${name}`) {
  const p = join(d, name);
  writeFileSync(p, bytes);
  return p;
}
/** Where the requirement says a copy of `bytes` named `.ext` goes. */
const copyOf = (state: string, bytes: string | Buffer, ext: string) =>
  join(state, "pictures", `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext}`);
const kept = (state: string) => (existsSync(join(state, "pictures")) ? readdirSync(join(state, "pictures")) : []);

describe("a paste that is only image paths is a picture", () => {
  test("a plain absolute path is copied under the hash of its bytes, and the copy is what is returned", () => {
    const d = dir(), state = dir();
    const src = file(d, "shot.png", "PNG-ish bytes");
    const r = attachPaste(state, src);
    const want = copyOf(state, "PNG-ish bytes", "png");
    expect(r).toEqual({ pictures: [want] });
    expect(readFileSync(want, "utf8")).toBe("PNG-ish bytes");
    expect(kept(state)).toEqual([want.split("/").at(-1)!]);
  });

  test("each image extension in any case counts; the copy's extension is lower case", () => {
    const d = dir(), state = dir();
    for (const [name, ext] of [
      ["a.PNG", "png"],
      ["b.jpg", "jpg"],
      ["c.JpEg", "jpeg"],
      ["d.gif", "gif"],
      ["e.WebP", "webp"],
    ]) {
      const src = file(d, name);
      expect(attachPaste(state, src)).toEqual({ pictures: [copyOf(state, `bytes of ${name}`, ext)] });
    }
  });

  test("quoted, with escaped spaces, as a percent-encoded file:// URL, and with blank space around: all the same file", () => {
    const d = dir(), state = dir();
    const src = file(d, "my shot (1).png", "spaced");
    const want = { pictures: [copyOf(state, "spaced", "png")] };
    const forms = [
      `'${src}'`,
      `"${src}"`,
      src.replaceAll(" ", "\\ "),
      `file://${encodeURI(src)}`,
      `file://${src.split("/").map(encodeURIComponent).join("/")}`,
      `  ${src}  \n`,
    ];
    for (const f of forms) expect({ form: f, r: attachPaste(state, f) }).toEqual({ form: f, r: want });
  });

  test("several paths, one per line, are several pictures in paste order; the same bytes twice are one file and one picture", () => {
    const d = dir(), state = dir();
    const a = file(d, "a.png", "first");
    const b = file(d, "b.jpg", "second");
    const aAgain = file(d, "copy of a.png", "first");
    const r = attachPaste(state, `${a}\n${b}\n${aAgain}`);
    expect(r).toEqual({ pictures: [copyOf(state, "first", "png"), copyOf(state, "second", "jpg")] });
    expect(kept(state).sort()).toEqual([copyOf(state, "first", "png"), copyOf(state, "second", "jpg")].map(p => p.split("/").at(-1)!).sort());
    // Pasted again later: the same copy, still one file.
    expect(attachPaste(state, aAgain)).toEqual({ pictures: [copyOf(state, "first", "png")] });
    expect(kept(state)).toHaveLength(2);
  });

  test("the original may be deleted once it is pasted: the copy stays, with the same bytes", () => {
    const d = dir(), state = dir();
    const src = file(d, "screenshot.png", "fleeting");
    const r = attachPaste(state, src) as { pictures: string[] };
    rmSync(src);
    expect(readFileSync(r.pictures[0], "utf8")).toBe("fleeting");
  });
});

describe("anything else is text, and nothing is copied", () => {
  test.each([
    ["a path inside a sentence", (d: string) => `look at ${file(d, "x.png")} please`],
    ["a path to a file that does not exist", (d: string) => join(d, "missing.png")],
    ["a file:// URL to a file that does not exist", (d: string) => `file://${join(d, "missing.png")}`],
    ["a non-image extension", (d: string) => file(d, "notes.txt")],
    ["no extension", (d: string) => file(d, "png")],
    ["a relative path to an existing picture", (d: string) => relative(process.cwd(), file(d, "rel.png"))],
    ["a folder named like a picture", (d: string) => (mkdirSync(join(d, "album.png")), join(d, "album.png"))],
    ["one line a picture and the next not", (d: string) => `${file(d, "ok.png")}\n${file(d, "notes.md")}`],
    ["one line a picture and the next words", (d: string) => `${file(d, "ok.png")}\nwhat is this?`],
    ["an empty paste", () => ""],
  ])("%s", (_name, make) => {
    const d = dir(), state = dir();
    expect(attachPaste(state, make(d))).toBeNull();
    expect(kept(state)).toEqual([]);
  });
});

describe("a file over 20 MB is refused", () => {
  test("a refusal, nothing attached, nothing copied", () => {
    const d = dir(), state = dir();
    const big = file(d, "huge.png", "");
    truncateSync(big, 21 * 1024 * 1024); // sparse: no real 21 MB written
    const r = attachPaste(state, big);
    expect(r).not.toBeNull();
    expect(r && "error" in r && typeof r.error === "string" && r.error.length > 0).toBe(true);
    expect(r && "pictures" in r).toBe(false);
    expect(kept(state)).toEqual([]);
  });

  test("a paste of a small picture and a big one attaches neither", () => {
    const d = dir(), state = dir();
    const small = file(d, "small.png", "tiny");
    const big = file(d, "huge.webp", "");
    truncateSync(big, 21 * 1024 * 1024);
    const r = attachPaste(state, `${small}\n${big}`);
    expect(r && "error" in r).toBe(true);
    expect(r && "pictures" in r).toBe(false);
    // Nothing is copied either: the small one is not left behind as a file no message points at.
    expect(kept(state)).toEqual([]);
  });

  test("the order of the lines does not matter: big first, small second, still nothing copied", () => {
    const d = dir(), state = dir();
    const small = file(d, "small.png", "tiny");
    const big = file(d, "huge.webp", "");
    truncateSync(big, 21 * 1024 * 1024);
    const r = attachPaste(state, `${big}\n${small}`);
    expect(r && "error" in r).toBe(true);
    expect(kept(state)).toEqual([]);
  });
});
