import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, tmpDir } from "../test/helpers";
import { copier, osc52 } from "./copy";

const made: string[] = [];
afterEach(() => {
  while (made.length) cleanup(made.pop()!);
});

test("a copy goes to a stand-in for wl-copy on its standard input, and to the terminal as OSC 52", async () => {
  const dir = tmpDir();
  made.push(dir);
  const bin = join(dir, "wl-copy");
  const got = join(dir, "got");
  writeFileSync(bin, `#!/bin/sh\ncat > "${got}.part" && mv "${got}.part" "${got}"\n`);
  chmodSync(bin, 0o755);
  const written: string[] = [];
  copier({ out: { write: s => written.push(s) }, bin })("héllo\nworld");
  // "héllo\nworld" in UTF-8, base64.
  expect(written).toEqual(["\x1b]52;c;aMOpbGxvCndvcmxk\x07"]);
  expect(osc52("héllo\nworld")).toBe(written[0]);
  const end = Date.now() + 2000;
  while (!existsSync(got) && Date.now() < end) await Bun.sleep(5);
  expect(readFileSync(got, "utf8")).toBe("héllo\nworld");
});

test("with no wl-copy on PATH only the terminal is told, and nothing throws", () => {
  const dir = tmpDir();
  made.push(dir);
  const written: string[] = [];
  copier({ out: { write: s => written.push(s) }, env: { PATH: dir } })("x");
  expect(written).toEqual([osc52("x")]);
});
