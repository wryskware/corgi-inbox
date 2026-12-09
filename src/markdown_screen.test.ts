import { afterEach, expect, test } from "bun:test";
import { cleanAll, harness } from "../test/indep_harness";

afterEach(cleanAll);

test("the card styles agent and dispatcher words, keeps your words and notes literal, and copies what you see", async () => {
  const copied: string[] = [];
  const h = harness({ copy: s => copied.push(s) });
  const raw: string[] = [];
  const out = h.app.d.stdout as { write(s: string): boolean };
  out.write = s => { raw.push(s); return h.sink.write(s); };
  const c = h.file(7, { question: "Use `fast` or *slow*?" });
  h.store.say(c.id, "keep *my* `markers`");
  const injected = "\x1b]52;c;SECRET\x07";
  h.store.reply(c.id, { text: `❤️ **bo${injected}ld** *italic* ~~strike~~ plain` }, h.asker(7));
  h.store.note(c.id, "note **as typed**");
  h.store.dispatcherSaid(c.id, { text: "Try the `fast` option." });
  await h.ready();
  const screen = h.sink.text();
  for (const t of ["Use fast or slow?", "keep *my* `markers`", "note **as typed**", "Try the fast option."]) expect(screen).toContain(t);
  const drawn = "bold italic strike plain";
  const y = h.sink.row(drawn);
  expect(y).toBeGreaterThanOrEqual(0);
  const writes = raw.join("");
  expect(writes).not.toContain("SECRET");
  expect(writes).toMatch(/\x1b\[1mbold(?:\x1b\[[;\d]+m)*\x1b\[22m /);
  expect(writes).toContain("\x1b[3mitalic\x1b[23m");
  expect(writes).toContain("\x1b[9mstrike\x1b[29m");
  const x = Bun.stringWidth(h.sink.lines[y].split(drawn)[0]) + 1;
  const last = x + drawn.length - 1;
  await h.keys(`\x1b[<0;${x};${y + 1}M\x1b[<32;${last};${y + 1}M\x1b[<0;${last};${y + 1}m`);
  expect(copied).toEqual([drawn]);
  expect(h.openId()).toBe(c.id);
});

test("the report title stays as written and the body draws markdown", async () => {
  const h = harness();
  h.file(7, { kind: "report", question: "**Title**\n# Findings\n- **ready**", options: [], pick: null });
  await h.ready();
  expect(h.sink.text()).toContain("**Title**");
  expect(h.sink.text()).toContain("• ready");
  expect(h.sink.text()).not.toContain("# Findings");
});
