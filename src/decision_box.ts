//! The Decisions section's keys, for the one item on screen. A digit picks
//! that option while the answer line is empty; typing writes a free answer
//! (after a pick it is a note on the pick); Enter sends; Tab puts the item to
//! the back of the list; Esc leaves it. Nothing is sent without that Enter, a
//! failed send keeps the answer, and Enter after a failure does not resend.
import { composeAnswer, type Item } from "./items";
import type { Key } from "./router_box";
import type { Outcome } from "./send";

/** The key that puts the item on screen to the back of the list. On the main block. */
export const LATER_KEY = "tab";

export interface Draft {
  /** The picked option's index. */
  pick: number | null;
  text: string;
  cursor: number;
}

export type DecisionMode =
  | { kind: "edit" }
  | { kind: "sending"; id: string }
  | { kind: "failed"; id: string; outcome: Extract<Outcome, { ok: false }> };

export type DecisionEffect =
  | { type: "send"; id: string; answer: string }
  | { type: "later"; id: string }
  | { type: "leave" }
  | { type: "none" };

export class DecisionBox {
  mode: DecisionMode = { kind: "edit" };
  /** Last thing to tell the owner about the section. */
  note = "";
  private drafts = new Map<string, Draft>();
  private onScreen: string | null = null;

  /** The draft answer for an item; kept per item while the tab runs. */
  draft(id: string): Draft {
    let d = this.drafts.get(id);
    if (!d) {
      d = { pick: null, text: "", cursor: 0 };
      this.drafts.set(id, d);
    }
    return d;
  }

  hasDraft(id: string): boolean {
    const d = this.drafts.get(id);
    return !!d && (d.pick !== null || d.text !== "");
  }

  clear(id: string): void {
    this.drafts.delete(id);
  }

  /** Drops drafts of items that are no longer open. A send or failure for an
   * item that went away ends too. */
  keepOnly(open: Set<string>): void {
    for (const id of this.drafts.keys()) if (!open.has(id)) this.drafts.delete(id);
    const m = this.mode;
    if (m.kind === "failed" && !open.has(m.id)) this.mode = { kind: "edit" };
  }

  /** The item on screen. When it changes, drafts for other items are
   * dropped: an item that comes on screen starts empty, so a stray Enter
   * meant for the last one sends nothing. */
  showing(id: string | null): void {
    if (id === this.onScreen) return;
    this.onScreen = id;
    for (const k of [...this.drafts.keys()]) if (k !== id) this.drafts.delete(k);
    const m = this.mode;
    if (m.kind === "failed" && m.id !== id) this.mode = { kind: "edit" };
  }

  key(k: Key, item: Item): DecisionEffect {
    const m = this.mode;
    if (m.kind === "sending") return { type: "none" };
    if (m.kind === "failed") {
      if ("name" in k && k.name === "esc") {
        this.mode = { kind: "edit" };
        this.note = "answer kept; Enter sends it again";
        return { type: "none" };
      }
      if ("name" in k && k.name === LATER_KEY) {
        this.mode = { kind: "edit" };
        return { type: "later", id: item.id };
      }
      // Enter does not resend, and nothing else changes the kept answer.
      return { type: "none" };
    }
    const d = this.draft(item.id);
    if ("text" in k) {
      const digit = /^[1-9]$/.test(k.text) ? Number(k.text) : 0;
      if (digit && d.text === "" && item.options.length) {
        if (digit > item.options.length) {
          this.note = `there is no option ${digit}`;
          return { type: "none" };
        }
        d.pick = digit - 1;
        this.note = "";
        return { type: "none" };
      }
      d.text = d.text.slice(0, d.cursor) + k.text + d.text.slice(d.cursor);
      d.cursor += k.text.length;
      this.note = "";
      return { type: "none" };
    }
    switch (k.name) {
      case "enter": {
        const answer = composeAnswer(item, d.pick, d.text);
        if (!answer) {
          this.note = item.options.length ? `pick an option (1–${item.options.length}) or type an answer` : "type an answer";
          return { type: "none" };
        }
        this.mode = { kind: "sending", id: item.id };
        this.note = "";
        return { type: "send", id: item.id, answer };
      }
      case LATER_KEY:
        this.note = "";
        return { type: "later", id: item.id };
      case "esc":
        return { type: "leave" };
      case "backspace":
        if (d.cursor > 0) {
          d.text = d.text.slice(0, d.cursor - 1) + d.text.slice(d.cursor);
          d.cursor--;
        } else if (d.text === "" && d.pick !== null) d.pick = null;
        return { type: "none" };
      case "delete":
        d.text = d.text.slice(0, d.cursor) + d.text.slice(d.cursor + 1);
        return { type: "none" };
      case "left":
        d.cursor = Math.max(0, d.cursor - 1);
        return { type: "none" };
      case "right":
        d.cursor = Math.min(d.text.length, d.cursor + 1);
        return { type: "none" };
      case "home":
        d.cursor = 0;
        return { type: "none" };
      case "end":
        d.cursor = d.text.length;
        return { type: "none" };
      case "ctrl-u":
        d.text = d.text.slice(d.cursor);
        d.cursor = 0;
        return { type: "none" };
      case "ctrl-w": {
        const before = d.text.slice(0, d.cursor).replace(/\S+\s*$/, "");
        d.text = before + d.text.slice(d.cursor);
        d.cursor = before.length;
        return { type: "none" };
      }
    }
    return { type: "none" };
  }

  /** The send's outcome. A success forgets the draft; a failure keeps it. */
  sent(id: string, outcome: Outcome): void {
    if (this.mode.kind !== "sending" || this.mode.id !== id) return;
    if (outcome.ok) {
      this.drafts.delete(id);
      this.mode = { kind: "edit" };
      this.note = outcome.reply;
    } else {
      this.mode = { kind: "failed", id, outcome };
      this.note = outcome.message;
    }
  }

  /** Back to editing without a send (the thread is gone: the router box takes the answer). */
  handedOff(id: string, note: string): void {
    if (this.mode.kind === "sending" && this.mode.id === id) this.mode = { kind: "edit" };
    this.note = note;
  }
}
