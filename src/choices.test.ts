// Which choices a card shows: the newest set, until an answer that asked for no reply has reached the thread.
import { expect, test } from "bun:test";
import { currentChoices, type Card, type Message } from "./cards";

const opt = (label: string) => ({ label, line: `${label} line` });
const card = (messages: Message[]): Card =>
  ({ origin: "agent", party: "thread", kind: "look", options: [opt("A"), opt("B")], pick: { label: "A", why: "w" }, messages }) as unknown as Card;
const owner = (text: string, o: Partial<Message> = {}): Message => ({ at: "t", from: "owner", text, reached: true, wants_reply: false, ...o });
const agent = (text: string, labels: string[] = []): Message => ({ at: "t", from: "agent", text, ...(labels.length ? { options: labels.map(opt), pick: null } : {}) });
const labels = (c: Card) => currentChoices(c).options.map(o => o.label);

test("the question's choices show until they are answered", () => {
  expect(labels(card([]))).toEqual(["A", "B"]);
  expect(currentChoices(card([])).pick).toEqual({ label: "A", why: "w" });
});

test("an answered set does not come back under what the thread says next", () => {
  expect(labels(card([owner("A: A line"), agent("Done, it is in.")]))).toEqual([]);
  expect(labels(card([agent("Next?", ["C", "D"]), owner("C: C line"), agent("C is done.")]))).toEqual([]);
  expect(currentChoices(card([owner("A: A line"), agent("Done.")])).pick).toBeNull();
});

test("a new set after an answer is the one that shows", () => {
  expect(labels(card([owner("A: A line"), agent("Done. Next?", ["C", "D"])]))).toEqual(["C", "D"]);
});

test("a question back, and an answer that did not arrive, leave the set standing", () => {
  expect(labels(card([owner("what does B mean?", { wants_reply: true }), agent("B means the long way.")]))).toEqual(["A", "B"]);
  expect(labels(card([owner("A: A line", { reached: false })]))).toEqual(["A", "B"]);
  expect(labels(card([agent("Next?", ["C", "D"]), owner("why D?", { wants_reply: true }), agent("Because.")]))).toEqual(["C", "D"]);
});
