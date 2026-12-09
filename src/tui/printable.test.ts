// Text written by agents and models never acts on the terminal, and a model's words never type keys into a thread.
import { afterEach, expect, test } from "bun:test";
import { cleanAll, harness } from "../../test/indep_harness";
import { settleText } from "../dispatch";
import { printable, sendable } from "./text";

afterEach(cleanAll);

test("printable takes out escape sequences and control characters, and draws breaks and tabs as spaces", () => {
  expect(printable("plain text, é 湖")).toBe("plain text, é 湖");
  expect(printable("a\x1b[2Jb\x1b[31mc")).toBe("abc");
  expect(printable("a\x1b]52;c;QUJD\x07b")).toBe("ab");
  expect(printable("a\x1b]0;title\x1b\\b")).toBe("ab");
  expect(printable("a\x9b31mb\x07c\x00d\x7fe")).toBe("abcde");
  expect(printable("one\r\ntwo\tthree")).toBe("one  two three");
  expect(printable("end\x1b")).toBe("end");
});

test("sendable keeps line breaks and tabs and drops the rest", () => {
  expect(sendable("one\ntwo\tthree")).toBe("one\ntwo\tthree");
  expect(sendable("one\r\ntwo\rthree")).toBe("one\ntwo\nthree");
  expect(sendable("go\x1b[A\x03 on\x1b]52;c;QUJD\x07!")).toBe("go on!");
});

test("an escape sequence in a card's text never reaches the terminal", async () => {
  const h = harness();
  const raw: string[] = [];
  const write = h.sink.write;
  (h.app as any).d.stdout.write = (s: string) => (raw.push(s), write(s));
  h.file(7, { question: "Shoreline\x1b]52;c;QUJD\x07 or\x1b[2J inlet?\x07" });
  await h.ready();
  h.app.draw();
  const all = raw.join("");
  expect(all).not.toContain("\x1b]52");
  expect(all).not.toContain("\x1b[2J");
  expect(all).not.toContain("\x07");
  expect(h.sink.text()).toContain("Shoreline or inlet?");
});

test("the dispatcher's own words lose their control characters; your words go as typed", () => {
  expect(settleText("go\x1b[A\x03 on\nline two\x1b]52;c;QUJD\x07", ["something else"])).toEqual({ text: "go on\nline two", verbatim: false });
  const typed = "keep\tthis \r\n as typed";
  expect(settleText("keep this as typed", [typed])).toEqual({ text: typed, verbatim: true });
});
