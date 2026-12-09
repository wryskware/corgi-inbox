// Independent tests of the copier: every copy is one OSC 52 sequence to the
// terminal (the base64 of the text's UTF-8 bytes, worked out by hand here),
// and the clipboard program, when it exists, gets the text on its standard
// input. A missing program throws nothing; a program that never exits does not
// hold the call. The program is always a stand-in script in a temporary folder
// (or nothing at all on an empty PATH): the real wl-copy is never run.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copier } from "./copy";
import { cleanup, tmpDir } from "../test/helpers";
import { until } from "../test/indep_harness";

const made: string[] = [];
const pids: number[] = [];

/** Alive and not a zombie. */
function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {}
  }
  while (made.length) cleanup(made.pop()!);
});

function dir() {
  const d = tmpDir();
  made.push(d);
  return d;
}
function script(d: string, name: string, body: string) {
  const p = join(d, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

// "hé 湖\nok" is the bytes 68 c3 a9 20 e6 b9 96 0a 6f 6b, whose base64 is aMOpIOa5lgpvaw==.
const TEXT = "hé 湖\nok";
const OSC = "\x1b]52;c;aMOpIOa5lgpvaw==\x07";
const env = { PATH: process.env.PATH };

describe("the copier", () => {
  test("each copy writes one OSC 52 sequence of the text's UTF-8 bytes, and the program gets the text on its standard input", async () => {
    const d = dir();
    const got = join(d, "got");
    const bin = script(d, "clip-stand-in", `cat > "${got}.part" && mv "${got}.part" "${got}"`);
    const written: string[] = [];
    const copy = copier({ out: { write: s => written.push(s) }, bin, env });
    copy(TEXT);
    expect(written).toEqual([OSC]);
    await until("the stand-in to take the text", () => existsSync(got));
    expect(readFileSync(got, "utf8")).toBe(TEXT);
    // A second copy is a second sequence, not one joined to the first.
    copy("é");
    expect(written).toEqual([OSC, "\x1b]52;c;w6k=\x07"]); // é is c3 a9
  });

  test("a program that does not exist throws nothing, and the OSC 52 sequence is still written", () => {
    const written: string[] = [];
    expect(() => copier({ out: { write: s => written.push(s) }, bin: join(dir(), "no-such-program"), env })(TEXT)).not.toThrow();
    // No program named, and none on an empty PATH.
    expect(() => copier({ out: { write: s => written.push(s) }, env: { PATH: dir() } })(TEXT)).not.toThrow();
    expect(written).toEqual([OSC, OSC]);
  });

  test("a program that never exits does not hold the call, and is stopped after its time", async () => {
    const d = dir();
    const pidFile = join(d, "pid");
    // `exec` keeps one process, so its pid is the one the copier holds.
    const bin = script(d, "never-exits", `echo $$ > "${pidFile}.part" && mv "${pidFile}.part" "${pidFile}"\nexec sleep 30`);
    const written: string[] = [];
    const t0 = performance.now();
    copier({ out: { write: s => written.push(s) }, bin, env, timeoutMs: 150 })(TEXT);
    // At once: well under the program's own life and its time limit.
    expect(performance.now() - t0).toBeLessThan(100);
    expect(written).toEqual([OSC]);
    await until("the stand-in to start", () => existsSync(pidFile));
    const pid = Number(readFileSync(pidFile, "utf8"));
    pids.push(pid);
    await until("the stand-in to be stopped", () => !alive(pid), 3000);
  });
});
