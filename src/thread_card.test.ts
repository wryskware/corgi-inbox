import { afterEach, expect, test } from "bun:test";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanAll, click, deferred, DOWN, ENTER, ESC, harness, settle, until, type Harness } from "../test/indep_harness";
import type { TranscriptExcerpt } from "./transcript";

afterEach(cleanAll);

function transcriptFor(h: Harness) {
  const path = join(h.state, "transcript.jsonl");
  const list = JSON.parse(h.corgi.list);
  list.result.panes[0].agent.transcript = path;
  h.corgi.list = JSON.stringify(list);
  return path;
}

test("a click opens the prompt's thread, with its summary, model and a safe, copyable last message", async () => {
  const copied: string[] = [];
  const now = Date.parse("2026-12-09T12:00:00Z");
  const h = harness({ now: () => now, threads: [{ pane: 7, title: "Gauge", needs_input: true }], copy: s => copied.push(s) });
  const path = transcriptFor(h);
  const control = "\x1b]52;c;unsafe\x07";
  const words = "**north" + control + "** `gauge`";
  writeFileSync(path, JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", content: [{ type: "text", text: words }] } }));
  utimesSync(path, (now - 120_000) / 1000, (now - 120_000) / 1000);
  h.app.d.summaries.get = () => ({ about: "Check water levels", inflight: "", needs: { kind: "question", line: "Which gauge?" } });
  await h.ready();
  const raw: string[] = [];
  h.app.d.stdout.write = ((s: string) => { raw.push(s); return h.sink.write(s); }) as typeof h.app.d.stdout.write;

  await h.keys(click(8, h.sink.row("Which gauge?") + 1));
  await until("the transcript on the card", () => h.sink.row("north gauge") >= 0);
  expect(h.sink.text()).toContain("Opus · needs input");
  expect(h.sink.text()).toContain("Check water levels");
  expect(h.sink.text()).toContain("its last message · 2m ago");
  expect(h.sink.text()).toContain("Tab goes to the thread to answer it");
  expect(raw.join("")).not.toContain(control);
  const y = h.sink.row("north gauge") + 1;
  const x = h.sink.lines[y - 1].indexOf("north gauge") + 1;
  await h.keys(`\x1b[<0;${x};${y}M\x1b[<32;${x + 10};${y}M\x1b[<0;${x + 10};${y}m`);
  expect(copied).toEqual(["north gauge"]);

  writeFileSync(path, "{}");
  h.app.onWatch(h.watch());
  await until("the summary fallback", () => h.sink.row("its last message cannot be shown here") >= 0);
  const box = h.sink.lines.slice(h.sink.row("┌"), h.sink.row("└")).join("\n");
  expect(box).toContain("Which gauge?");
  expect(box).toContain("Check water levels");
  expect(box).not.toContain("north gauge");
  expect(h.corgi.writes()).toEqual([]);
  expect(h.store.open()).toEqual([]);
});

test("the words on the card stay while newer ones are read, one read at a time; a read from a closed card never fills the next one", async () => {
  const h = harness({ threads: [{ pane: 7, title: "Gauge", section: "ready" }] });
  const path = transcriptFor(h);
  writeFileSync(path, "{}");
  const pending: ((text: string) => void)[] = [];
  h.app.d.readLastMessage = (_provider, _path, stamp) => {
    const read = deferred<TranscriptExcerpt>();
    pending.push(text => read.resolve({ text, ...stamp! }));
    return read.promise;
  };
  await h.ready();
  await h.keys(DOWN + ENTER);
  expect(pending).toHaveLength(1);
  expect(h.sink.text()).toContain("reading its last message");
  pending[0]("first words");
  await settle();
  expect(h.sink.text()).toContain("first words");

  // The transcript changes (a working thread writes it every second): the words on the card stay until
  // the newer ones are in, and a change during a read does not start a second read beside it.
  utimesSync(path, 10, 10);
  h.app.onWatch(h.watch());
  expect(pending).toHaveLength(2);
  h.app.draw();
  expect(h.sink.text()).toContain("first words");
  expect(h.sink.text()).not.toContain("reading its last message");
  utimesSync(path, 20, 20);
  h.app.onWatch(h.watch());
  expect(pending).toHaveLength(2);
  pending[1]("second words");
  await settle();
  expect(h.sink.text()).toContain("second words");
  // It changed while that read ran, so it is read once more.
  expect(pending).toHaveLength(3);
  pending[2]("third words");
  await settle();
  expect(h.sink.text()).toContain("third words");
  expect(h.sink.text()).not.toContain("second words");

  // A different size with the same mtime is a change too. Close the card and open it again before that
  // read ends: only the new opening's read may fill it.
  writeFileSync(path, "longer");
  utimesSync(path, 20, 20);
  h.app.onWatch(h.watch());
  expect(pending).toHaveLength(4);
  await h.keys(ESC);
  await h.keys(DOWN + ENTER);
  expect(pending).toHaveLength(5);
  pending[3]("from the closed card");
  await settle();
  expect(h.sink.text()).not.toContain("from the closed card");
  pending[4]("current opening");
  await settle();
  expect(h.sink.text()).toContain("current opening");

  // Opened again on the unchanged file: shown at once, with no read.
  await h.keys(ESC);
  await h.keys(DOWN + ENTER);
  h.app.onWatch(h.watch());
  h.app.draw();
  expect(h.sink.text()).toContain("current opening");
  expect(pending).toHaveLength(5);
});
