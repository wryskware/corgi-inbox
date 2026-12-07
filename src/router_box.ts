//! The router box's states and keys. The one way to a send: text typed,
//! Enter routes it, the proposal shows, Enter again sends the selected
//! choice. Tab goes to the thread without sending; Esc cancels. A failed
//! send keeps the text and never sends again by itself.
import type { Choice } from "./router";
import type { Outcome } from "./send";

export type Key =
  | { text: string }
  | {
      name:
        | "enter"
        | "tab"
        | "esc"
        | "up"
        | "down"
        | "left"
        | "right"
        | "home"
        | "end"
        | "backspace"
        | "delete"
        | "ctrl-u"
        | "ctrl-w"
        | "ctrl-c";
    };

/** The key that goes to the chosen thread without sending. On the main block. */
export const GO_KEY = "tab";

export type Mode =
  | { kind: "edit" }
  | { kind: "routing" }
  | { kind: "choose"; choices: Choice[]; index: number }
  | { kind: "sending"; choice: Choice }
  | { kind: "failed"; choice: Choice; outcome: Extract<Outcome, { ok: false }> };

export type Effect =
  | { type: "route"; text: string }
  | { type: "send"; choice: Choice; text: string }
  | { type: "goto"; choice: Choice }
  | { type: "cancel-route" }
  /** Not the box's key: the list (or the app) takes it. */
  | { type: "pass" }
  | { type: "none" };

export class RouterBox {
  text = "";
  cursor = 0;
  mode: Mode = { kind: "edit" };
  /** Last thing to tell the owner about the box. */
  note = "";

  key(k: Key): Effect {
    const m = this.mode;
    if ("text" in k) {
      if (m.kind !== "edit") return { type: "none" };
      this.text = this.text.slice(0, this.cursor) + k.text + this.text.slice(this.cursor);
      this.cursor += k.text.length;
      return { type: "none" };
    }
    switch (m.kind) {
      case "edit":
        return this.editKey(k.name);
      case "routing":
        if (k.name === "esc") {
          this.mode = { kind: "edit" };
          this.note = "routing cancelled";
          return { type: "cancel-route" };
        }
        return { type: "none" };
      case "choose":
        switch (k.name) {
          case "up":
            m.index = (m.index + m.choices.length - 1) % m.choices.length;
            return { type: "none" };
          case "down":
            m.index = (m.index + 1) % m.choices.length;
            return { type: "none" };
          case "enter": {
            const choice = m.choices[m.index];
            this.mode = { kind: "sending", choice };
            return { type: "send", choice, text: this.text };
          }
          case GO_KEY: {
            const choice = m.choices[m.index];
            this.mode = { kind: "edit" };
            this.note = "not sent; text kept";
            if (choice.kind === "new") return { type: "none" };
            return { type: "goto", choice };
          }
          case "esc":
            this.mode = { kind: "edit" };
            this.note = "cancelled; text kept";
            return { type: "none" };
        }
        return { type: "none" };
      case "sending":
        return { type: "none" };
      case "failed":
        if (k.name === GO_KEY) {
          const choice = m.choice;
          this.mode = { kind: "edit" };
          return choice.kind === "thread" ? { type: "goto", choice } : { type: "none" };
        }
        if (k.name === "esc") {
          this.mode = { kind: "edit" };
          return { type: "none" };
        }
        // Enter does not resend: the owner goes back to the box and routes again.
        return { type: "none" };
    }
  }

  private editKey(name: Exclude<Key, { text: string }>["name"]): Effect {
    switch (name) {
      case "enter":
        if (!this.text.trim()) return { type: "pass" };
        this.mode = { kind: "routing" };
        this.note = "";
        return { type: "route", text: this.text };
      case "left":
        this.cursor = Math.max(0, this.cursor - 1);
        return { type: "none" };
      case "right":
        this.cursor = Math.min(this.text.length, this.cursor + 1);
        return { type: "none" };
      case "home":
        this.cursor = 0;
        return { type: "none" };
      case "end":
        this.cursor = this.text.length;
        return { type: "none" };
      case "backspace":
        if (this.cursor > 0) {
          this.text = this.text.slice(0, this.cursor - 1) + this.text.slice(this.cursor);
          this.cursor--;
        }
        return { type: "none" };
      case "delete":
        this.text = this.text.slice(0, this.cursor) + this.text.slice(this.cursor + 1);
        return { type: "none" };
      case "ctrl-u":
        this.text = this.text.slice(this.cursor);
        this.cursor = 0;
        return { type: "none" };
      case "ctrl-w": {
        const before = this.text.slice(0, this.cursor).replace(/\S+\s*$/, "");
        this.text = before + this.text.slice(this.cursor);
        this.cursor = before.length;
        return { type: "none" };
      }
      case "esc":
        if (this.text) {
          this.note = "";
          return { type: "none" };
        }
        return { type: "pass" };
      default:
        return { type: "pass" };
    }
  }

  /** The route call's answer, if the box still waits for it. */
  routed(choices: Choice[], initial: number): void {
    if (this.mode.kind !== "routing") return;
    if (!choices.length) {
      this.mode = { kind: "edit" };
      this.note = "no thread proposed; text kept";
      return;
    }
    this.mode = { kind: "choose", choices, index: Math.min(Math.max(0, initial), choices.length - 1) };
  }
  routeFailed(why: string): void {
    if (this.mode.kind !== "routing") return;
    this.mode = { kind: "edit" };
    this.note = `routing failed: ${why}; text kept`;
  }

  /** The send's outcome. A success clears the box; a failure keeps the text. */
  sent(outcome: Outcome): void {
    if (this.mode.kind !== "sending") return;
    const choice = this.mode.choice;
    if (outcome.ok) {
      this.text = "";
      this.cursor = 0;
      this.mode = { kind: "edit" };
      this.note = outcome.reply;
    } else {
      this.mode = { kind: "failed", choice, outcome };
      this.note = outcome.message;
    }
  }
}
