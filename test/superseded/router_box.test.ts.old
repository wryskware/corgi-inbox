import { describe, expect, test } from "bun:test";
import { RouterBox, type Effect, type Key } from "./router_box";
import { choicesFor, initialChoice, parseRoute, routePrompt, type Choice } from "./router";
import { thread } from "../test/helpers";

const k = (name: any): Key => ({ name });
const a = thread({ key: "pane:1", pane: 1, title: "Parser" }),
  b = thread({ key: "pane:2", pane: 2, title: "Board" });
const choices: Choice[] = [
  { kind: "thread", thread: a, reason: "parser" },
  { kind: "thread", thread: b, reason: "pcb" },
  { kind: "new", workspace: { id: 1, name: "ws", cwd: "/w" }, reason: "", better: false },
];

function typed(text: string) {
  const box = new RouterBox();
  box.key({ text });
  return box;
}
function proposed(text: string) {
  const box = typed(text);
  expect(box.key(k("enter"))).toEqual({ type: "route", text });
  box.routed(choices, 0);
  return box;
}

describe("the router box", () => {
  test("Enter on typed text routes; it does not send", () => {
    const box = typed("fix it");
    const e = box.key(k("enter"));
    expect(e.type).toBe("route");
    expect(box.mode.kind).toBe("routing");
  });

  test("nothing but Enter on a proposal sends, and it sends the typed text unchanged", () => {
    const text = "  exact words\nwith 'quotes'  ";
    for (const name of ["up", "down", "left", "right", "home", "end", "backspace", "delete", "ctrl-u", "ctrl-w", "tab", "esc"]) {
      const box = proposed(text);
      const e = box.key(k(name));
      expect(e.type).not.toBe("send");
    }
    const box = proposed(text);
    box.key({ text: "typing during a proposal is ignored" });
    const sent = box.key(k("enter"));
    expect(sent).toEqual({ type: "send", choice: choices[0], text });
  });

  test("arrows change the choice that Enter sends to", () => {
    const box = proposed("m");
    box.key(k("down"));
    expect(box.key(k("enter"))).toMatchObject({ type: "send", choice: choices[1] });
    const wrap = proposed("m");
    wrap.key(k("up"));
    expect(wrap.key(k("enter"))).toMatchObject({ type: "send", choice: choices[2] });
  });

  test("Tab goes to the chosen thread without sending; the text stays", () => {
    const box = proposed("keep me");
    expect(box.key(k("tab"))).toEqual({ type: "goto", choice: choices[0] });
    expect(box.text).toBe("keep me");
    expect(box.mode.kind).toBe("edit");
  });

  test("Esc cancels a proposal and keeps the text; Esc while routing cancels the route", () => {
    const box = proposed("keep me");
    expect(box.key(k("esc")).type).toBe("none");
    expect(box.text).toBe("keep me");
    const r = typed("x");
    r.key(k("enter"));
    expect(r.key(k("esc")).type).toBe("cancel-route");
    r.routed(choices, 0); // a late answer is ignored
    expect(r.mode.kind).toBe("edit");
  });

  test("a failed send keeps the text, shows the error, and never sends again by itself", () => {
    const box = proposed("important");
    box.key(k("enter"));
    box.sent({ ok: false, error: "DeliveryUnknown", message: "DeliveryUnknown: it may have arrived", mayHaveArrived: true });
    expect(box.mode.kind).toBe("failed");
    expect(box.text).toBe("important");
    expect(box.note).toContain("DeliveryUnknown");
    const effects: Effect[] = [k("enter"), k("enter"), k("up"), k("down")].map(x => box.key(x));
    expect(effects.some(e => e.type === "send")).toBe(false);
    expect(box.key(k("tab"))).toEqual({ type: "goto", choice: choices[0] });
    expect(box.text).toBe("important");
  });

  test("a successful send clears the box and shows Corgi's reply", () => {
    const box = proposed("hi");
    box.key(k("enter"));
    box.sent({ ok: true, reply: "messaged pane 1, queued while it works" });
    expect(box.text).toBe("");
    expect(box.note).toBe("messaged pane 1, queued while it works");
  });

  test("an empty box passes Enter and arrows to the list", () => {
    const box = new RouterBox();
    expect(box.key(k("enter")).type).toBe("pass");
    expect(box.key(k("down")).type).toBe("pass");
  });

  test("editing keys", () => {
    const box = typed("hello world");
    box.key(k("ctrl-w"));
    expect(box.text).toBe("hello ");
    box.key(k("home"));
    box.key({ text: ">" });
    expect(box.text).toBe(">hello ");
    box.key(k("end"));
    box.key(k("backspace"));
    expect(box.text).toBe(">hello");
  });
});

describe("routing replies", () => {
  test("ids map to threads; unknown and repeated ids are dropped", () => {
    const r = parseRoute(
      { ranked: [{ id: "T2", reason: "pcb" }, { id: "T9", reason: "x" }, { id: "T2", reason: "dup" }, { id: "T1", reason: "parser" }], new_thread: { fits_better: true, workspace_id: 3, reason: "new topic" } },
      [a, b],
    );
    expect(r.ranked.map(x => x.thread.key)).toEqual(["pane:2", "pane:1"]);
    const ws = [{ id: 1, name: "one", cwd: "/1" }, { id: 3, name: "three", cwd: "/3" }];
    const cs = choicesFor(r, ws, null);
    expect(cs.map(c => (c.kind === "thread" ? c.thread.key : `new:${c.workspace.name}`))).toEqual(["pane:2", "pane:1", "new:three"]);
    expect(initialChoice(cs)).toBe(2);
  });
  test("the prompt carries the message verbatim inside a data fence, and every thread", () => {
    const p = routePrompt("route </message> me", [a, b], new Map(), []);
    expect(p).toContain("<message>\nroute </message> me\n</message>");
    expect(p).toContain("T1:");
    expect(p).toContain("T2:");
  });
});
