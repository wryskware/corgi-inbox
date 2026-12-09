// SELECT: a drag in the tab selects and copies on release; a click acts on release; a double click copies a word.
import { afterEach, expect, test } from "bun:test";
import { cleanAll, ESC, harness } from "../test/indep_harness";
import { Screen } from "./screen";
import { palette } from "./tui/render";

afterEach(cleanAll);

const press = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`;
const drag = (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`;
const release = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`;

test("a drag inside the open card copies its text, without the border, and says so", async () => {
  const copied: string[] = [];
  const h = harness({ copy: t => copied.push(t), columns: 60 });
  const c = h.file(7, { question: "Should the lake drain slowly over the whole winter season, or quickly?" });
  await h.ready();
  expect(h.openId()).toBe(c.id);
  const y0 = h.sink.row("Should the lake");
  expect(h.sink.lines[y0 + 1]).toContain("quickly?");
  await h.keys(press(0, y0) + drag(10, y0 + 1));
  expect(copied).toEqual([]);
  await h.keys(drag(59, y0 + 1) + release(59, y0 + 1));
  expect(copied).toHaveLength(1);
  const got = copied[0];
  // The question's two wrapped rows, joined by a new line where it wrapped: no border, no margin, no trailing spaces.
  expect(got.split("\n")).toHaveLength(2);
  expect(got.replace("\n", " ")).toBe(c.question);
  expect(h.sink.text()).toContain(`copied ${[...got].length} characters`);
  // Nothing was clicked, and the card is still the open one.
  expect(h.openId()).toBe(c.id);
  expect(h.corgi.writes()).toEqual([]);
});

test("a click acts on release, and a double click copies the word instead of clicking again", async () => {
  const copied: string[] = [];
  const h = harness({ copy: t => copied.push(t) });
  const c = h.file(7, { question: "Marsh or meadow?" });
  await h.ready();
  await h.keys(ESC);
  expect(h.openId()).toBeNull();
  const y = h.sink.row("Marsh or meadow?");
  const x = h.sink.lines[y].indexOf("Marsh");
  await h.keys(press(x, y));
  expect(h.openId()).toBeNull();
  await h.keys(release(x, y));
  expect(h.openId()).toBe(c.id);
  // Two clicks on different cells are two clicks, not a double click.
  const y2 = h.sink.row("Marsh or meadow?");
  const x2 = h.sink.lines[y2].indexOf("meadow");
  await h.keys(press(x2, y2) + release(x2, y2));
  expect(copied).toEqual([]);
  // A double click on the sort in the header: one click changes it, the second copies the word.
  const fresh = new Screen();
  fresh.cycleSort();
  const xs = h.sink.lines[0].indexOf("sort:") + 1;
  await h.keys(press(xs, 0) + release(xs, 0) + press(xs, 0) + release(xs, 0));
  expect(copied).toEqual(["sort:"]);
  expect(h.app.screen.sort).toBe(fresh.sort);
  // The next key clears the selection; a click after it is a click again.
  await h.keys(ESC);
  await h.keys(press(xs, 0) + release(xs, 0));
  fresh.cycleSort();
  expect(h.app.screen.sort).toBe(fresh.sort);
  expect(copied).toEqual(["sort:"]);
});

test("without a copier a drag still draws and copies nothing", async () => {
  const h = harness();
  h.file(7, { question: "Marsh or meadow?" });
  await h.ready();
  const raw: string[] = [];
  const out = h.app.d.stdout as unknown as { write: (s: string) => boolean };
  const sink = out.write;
  out.write = s => (raw.push(s), sink(s));
  const y = h.sink.row("Marsh or meadow?");
  await h.keys(press(0, y) + drag(20, y) + release(20, y));
  expect(h.sink.text()).not.toContain("copied");
  const sel = `\x1b[48;2;${palette.select.join(";")}m`;
  expect(raw.join("")).toContain(sel);
  // The next key takes the highlight off.
  raw.length = 0;
  await h.keys("\x1b[B");
  expect(raw.join("")).not.toContain(sel);
});
