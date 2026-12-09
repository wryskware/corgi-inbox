import { describe, expect, test } from "bun:test";
import { buildQueue } from "../queue";
import { Screen } from "../screen";
import { BUILTIN } from "../presets";
import { render, type View } from "./render";
import { agentCard, t7 } from "../../test/cards_fixture";

const strip = (s: string) => s.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");

function viewFor(cards: ReturnType<typeof agentCard>[], s: Screen, now: number): View {
  const q = buildQueue({ cards, threads: [t7], known: true, since: new Map(), summary: () => null, view: s.view, sort: s.sort, drafts: [], open: s.folds });
  const key = s.openKey!;
  const c = cards.find(x => `card:${x.id}` === key) ?? null;
  return {
    entries: q.entries,
    selected: null,
    open: c
      ? { key, card: c, thread: t7, threadState: "live", toTitle: "", ui: s.ui(key), proposals: [], presets: BUILTIN, presetFor: () => null, looking: null, escalate: "Opus", showPlace: false }
      : null,
    now,
    looking: new Map(),
    drafted: new Set(),
    modelOf: () => "Opus high",
    viewLabel: "everything",
    sortLabel: "by thread",
    counts: { open: 1, high: 0, oldest: null },
    bottom: { editor: s.bottom, focused: !c, matches: [], match: 0, addressed: false },
    hint: "Ctrl+F view · Ctrl+R sort · Ctrl+V picture",
    status: "",
    connected: true,
    scroll: 0,
    follow: true,
  };
}

const LONG_Q = "Should the drawdown stop at the old shoreline, or keep going until the inlet runs dry? The second gives a longer event but leaves the east marsh without water for a season.";
const LONG_PATH = "/home/someone/projects/cubarium/renders/drawdown-east-marsh-at-dawn-with-a-long-name-v3.png";

describe("the open card", () => {
  for (const w of [60, 100]) {
    test(`at ${w} columns every line is exactly the screen's width, and no word of the card is cut`, () => {
      const c = agentCard(t7, {
        question: LONG_Q,
        pictures: [LONG_PATH],
        messages: [{ at: "2026-12-08T09:30:00Z", from: "agent", text: "By itself after one wet season. The player can speed it up by reopening the north sluice." }],
      });
      const s = new Screen();
      s.openCard(c.id);
      s.ui(`card:${c.id}`).editor.set("left to find, but put a dry sluice wheel in view from the path\nso it reads as something to try");
      const f = render(viewFor([c], s, Date.parse("2026-12-08T10:00:00Z")), w, 60);
      const text = f.lines.map(strip);
      for (const l of text) expect(Bun.stringWidth(l)).toBe(w);
      const all = text.join(" ").replace(/[│\s]+/g, " ");
      for (const word of [...LONG_Q.split(" "), "sluice.", "something", "try"]) expect(all).toContain(word);
      // The path is wrapped, not cut: its pieces join back into it.
      const joined = text.map(l => l.replace(/^ │ (picture )?\s*/, "").replace(/\s*│\s*$/, "")).join("");
      expect(joined).toContain(LONG_PATH);
      // Each picture row is a click target that opens it.
      const pic = [...f.hits.values()].flat().filter(h => h.key === `picture:card:${c.id}:0`);
      expect(pic.length).toBeGreaterThan(1);
      // The cursor sits at the end of the typed text.
      expect(f.cursor).not.toBeNull();
      expect(text[f.cursor!.y]).toContain("try");
    });
  }

  test("a card taller than the screen scrolls inside itself, the newest part (the input) showing", () => {
    const c = agentCard(t7, { question: LONG_Q, messages: Array.from({ length: 20 }, (_, i) => ({ at: "2026-12-08T09:30:00Z", from: "agent" as const, text: `message number ${i}` })) });
    const s = new Screen();
    s.openCard(c.id);
    s.ui(`card:${c.id}`).editor.set("the draft");
    const text = render(viewFor([c], s, Date.parse("2026-12-08T10:00:00Z")), 80, 24).lines.map(strip);
    expect(text.length).toBe(24);
    expect(text.join("\n")).toContain("the draft");
    expect(text.join("\n")).toContain("more lines above");
    expect(text.join("\n")).toContain("message number 19");
  });
});
