// The dispatcher's progress on the tab: what its model is doing, sent by hand
// through the fake model's `onActivity`, shows on the open card and, as one
// word, on the card's row; one that comes after Esc changes nothing.
import { afterEach, expect, test } from "bun:test";
import { ENTER, ESC, cleanAll, click, harness, settle, until } from "../test/indep_harness";

afterEach(cleanAll);

const flat = (s: string) => s.replace(/[│┌┐└┘─\s]+/g, " ");

test("an activity shows on the open card and as one word on the row; after Esc it changes nothing", async () => {
  const h = harness();
  h.corgi.hold = false;
  const theirs = h.file(7, { question: "Shoreline or inlet?" });
  await h.ready();
  await h.keys(ESC); // the agent's card opened at start; back to the list
  await h.keys("where is the gauge read");
  await h.keys(ENTER);
  await until("the dispatcher call", () => h.modelCalls.length > 0);
  const send = h.modelCalls[0].req.onActivity!;
  expect(typeof send).toBe("function");
  h.app.draw();
  expect(flat(h.sink.text())).toContain("looking…");

  send({ kind: "reading", what: "/work/app/src/app.ts" });
  await settle();
  expect(flat(h.sink.text())).toContain("reading /work/app/src/app.ts…");
  expect(flat(h.sink.text())).toContain("model-dispatch med · Esc cancels");

  send({ kind: "searching", what: "gauge\x1b[31m\nreading" });
  await settle();
  const shown = h.sink.text();
  expect(flat(shown)).toContain('searching for "gauge reading"…');

  // Off the card by a click on the agent's row (Esc would cancel): the row says one word.
  const row = h.sink.row("Shoreline or inlet?");
  expect(row).toBeGreaterThanOrEqual(0);
  await h.keys(click(6, row + 1));
  expect(h.openId()).toBe(theirs.id);
  const mine = h.sink.lines.find(l => (l ?? "").includes("where is the gauge read")) ?? "";
  expect(mine).toMatch(/you\s+\S searching\s/);
  expect(mine).not.toContain("gauge reading");
  expect(mine).not.toMatch(/looking \d+ s/);
});

test("an activity that comes after Esc changes nothing", async () => {
  const h = harness();
  h.corgi.hold = false;
  await h.ready();
  await h.keys("about the clouds");
  await h.keys(ENTER);
  await until("the dispatcher call", () => h.modelCalls.length > 0);
  const send = h.modelCalls[0].req.onActivity!;
  send({ kind: "thinking" });
  await settle();
  expect(flat(h.sink.text())).toContain("thinking…");
  await h.keys(ESC);
  expect(flat(h.sink.text())).not.toContain("thinking…");
  send({ kind: "writing" });
  await settle();
  h.app.draw();
  expect(flat(h.sink.text())).not.toContain("writing the answer");
  expect(h.sink.text()).not.toMatch(/\bwriting\b/);
  expect(h.app.view().activity?.size ?? 0).toBe(0);
});
