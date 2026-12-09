//! The local commands through the same keys as the tab, with recording threads and model.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { cleanAll, DOWN, ENTER, ESC, harness, ok, paste, RIGHT, settle, TAB } from "../test/indep_harness";
import { newThreadArgs, parseCommand } from "./commands";
import { BUILTIN, CLAUDE_MODELS } from "./presets";
import { readRestartDrafts } from "./restart";

afterEach(cleanAll);

test("slash parsing preserves prompt bytes and matches the longest whole preset", () => {
  const pf = { ...BUILTIN, presets: [{ ...BUILTIN.presets[0], name: "Fable" }, ...BUILTIN.presets] };
  const words = "  fix /x\n\ttoday  ";
  const args = parseCommand("/new fAbLe xHiGh " + words)!.args;
  expect(newThreadArgs(args, pf)).toEqual({ preset: BUILTIN.presets[3], words });
  expect(newThreadArgs("Fables are fun", pf)).toEqual({ preset: BUILTIN.presets[0], words: "Fables are fun" });
  expect(parseCommand("//new")).toBeNull();
});

test("a card sends /seen literally and reopening preserves the sent answer", async () => {
  const h = harness();
  const card = h.file(7);
  await h.ready();
  h.corgi.hold = false;
  await h.keys("/seen" + ENTER);
  expect(h.where(card.id)).toBe("resolved");
  expect(h.corgi.messages()[0].stdin).toContain("/seen");
  await h.keys("/reopen" + ENTER);
  expect(h.where(card.id)).toBe("open");
  expect(h.sink.text()).toContain("your answer stays sent");
  expect(h.corgi.messages()).toHaveLength(1);
});

test("/seen and /reopen act on one filtered batch and leave a report with new choices open", async () => {
  const h = harness();
  const report = { kind: "report" as const, options: [], pick: null };
  const a = h.file(7, report), b = h.file(7, report), c = h.file(8, report), q = h.file(7, report);
  h.store.reply(q.id, { text: "which one?", options: [{ label: "A", line: "the first" }] }, h.asker(7));
  await h.ready();
  await h.keys(ESC);
  await h.keys("/filter Lake" + TAB + ENTER);
  await h.keys("/seen" + ENTER);
  expect([a, b, c, q].map(x => h.where(x.id))).toEqual(["resolved", "resolved", "open", "open"]);
  expect(h.sink.text()).toContain("2 reports");
  await h.keys("/reopen" + ENTER);
  expect([a, b, c, q].map(x => h.where(x.id))).toEqual(["open", "open", "open", "open"]);
  expect(h.corgi.writes()).toHaveLength(0);
  expect(h.modelCalls).toHaveLength(0);
});

test("/new shows the filtered workspace and waits for a second key before launch", async () => {
  const h = harness();
  await h.ready();
  await h.keys("/filter second" + ENTER);
  await h.keys("/ne" + TAB + "be" + TAB + paste("  words\nnext  ") + ENTER);
  expect(h.sink.text()).toContain("Start a thread in second");
  expect(h.sink.text()).toContain("Beta high");
  expect(h.corgi.writes()).toHaveLength(0);
  expect(h.modelCalls).toHaveLength(0);
  await h.keys(RIGHT + ENTER);
  expect(JSON.parse(readFileSync(h.outboxFiles()[0], "utf8"))).toMatchObject({ prompt: "  words\nnext  ", args: ["--model", "model-gamma", "--effort", "max"] });
});

test("partial commands, errors and model aliases stay local until // asks the dispatcher", async () => {
  const h = harness();
  await h.ready();
  await h.keys("/no-such" + ENTER);
  expect(h.sink.text()).toContain("unknown command");
  await h.keys("\x03/so" + ENTER);
  expect(h.app.screen.sort).toBe("priority");
  await h.keys("/model " + DOWN + TAB + "high" + ENTER);
  await h.keys("/model haiku" + ENTER);
  expect(h.modelCalls).toHaveLength(0);
  expect(h.store.open()).toHaveLength(0);
  await h.keys("//help" + ENTER);
  expect(h.store.open()[0].question).toBe("/help");
  expect(h.modelCalls[0].req).toMatchObject({ model: CLAUDE_MODELS.haiku, effort: "high" });
});

test("/restart restores the terminal before exec and hands drafts only to the replacement", async () => {
  const h = harness();
  const c = h.file(7);
  await h.ready();
  await h.keys("unsent" + ESC);
  h.app.screen.bottomPictures = ["/test/image.png"];
  const writes: string[] = [];
  const calls: { path: string; argv: string[]; env: NodeJS.ProcessEnv; terminal: string | undefined }[] = [];
  h.app.d.stdout.write = ((chunk: string) => { writes.push(chunk); return true; }) as typeof h.app.d.stdout.write;
  h.app.d.exec = (path, argv, env) => { calls.push({ path, argv, env, terminal: writes.at(-1) }); };
  await h.keys("/restart" + ENTER);
  expect(calls).toHaveLength(1);
  const { path, argv, env, terminal } = calls[0];
  expect(terminal).toContain("\x1b[?1049l");
  expect(path).toBe(process.execPath);
  expect(argv).toEqual([process.argv[0], ...process.execArgv, ...process.argv.slice(1)]);
  expect(env.WHISTLE_STATE).toBe(process.env.WHISTLE_STATE);
  const saved = readRestartDrafts(h.state, env)!;
  expect(saved).toMatchObject({ bottom: "", pictures: ["/test/image.png"], cards: [{ key: "card:" + c.id, text: "unsent" }] });
  expect(readRestartDrafts(h.state, env)).toBeNull();
  expect(readdirSync(h.state).some(f => f.startsWith("restart-"))).toBe(false);
});

test("/restart lets a confirmed delivery record its result first", async () => {
  const h = harness();
  const card = h.file(7);
  await h.ready();
  const states: (string | null)[] = [];
  h.app.d.exec = () => { states.push(h.where(card.id)); };
  await h.keys("yes" + ENTER);
  await h.keys(ESC);
  await h.keys("/restart" + ENTER);
  expect(states).toEqual([]);
  h.corgi.held[0].resolve(ok());
  await settle();
  expect(states).toEqual(["resolved"]);
  expect(h.corgi.messages()).toHaveLength(1);
});
