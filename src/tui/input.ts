//! Terminal input to keys and mouse events: SGR mouse reports (1006),
//! bracketed paste, arrows, and the control keys on the main block.
import type { Key } from "../router_box";

export type Mouse = { mouse: "press" | "wheel-up" | "wheel-down"; x: number; y: number; button: number };
export type Event = Key | Mouse;

const csi: Record<string, Exclude<Key, { text: string }>["name"]> = {
  "\x1b[A": "up",
  "\x1b[B": "down",
  "\x1b[C": "right",
  "\x1b[D": "left",
  "\x1bOA": "up",
  "\x1bOB": "down",
  "\x1bOC": "right",
  "\x1bOD": "left",
  "\x1b[H": "home",
  "\x1b[F": "end",
  "\x1bOH": "home",
  "\x1bOF": "end",
  "\x1b[1~": "home",
  "\x1b[4~": "end",
  "\x1b[3~": "delete",
};

export class InputParser {
  private paste: string | null = null;
  private rest = "";

  feed(chunk: string): Event[] {
    let s = this.rest + chunk;
    this.rest = "";
    const out: Event[] = [];
    let text = "";
    const flush = () => {
      if (text) out.push({ text });
      text = "";
    };
    while (s.length) {
      if (this.paste !== null) {
        const end = s.indexOf("\x1b[201~");
        if (end < 0) {
          this.paste += s;
          s = "";
          break;
        }
        this.paste += s.slice(0, end);
        s = s.slice(end + 6);
        out.push({ text: this.paste.replace(/\r\n?/g, "\n") });
        this.paste = null;
        continue;
      }
      if (s.startsWith("\x1b[200~")) {
        flush();
        this.paste = "";
        s = s.slice(6);
        continue;
      }
      const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(s);
      if (mouse) {
        flush();
        const b = Number(mouse[1]),
          x = Number(mouse[2]) - 1,
          y = Number(mouse[3]) - 1;
        if (mouse[4] === "M") {
          if (b === 64) out.push({ mouse: "wheel-up", x, y, button: b });
          else if (b === 65) out.push({ mouse: "wheel-down", x, y, button: b });
          else if ((b & 3) === 0 && b < 32) out.push({ mouse: "press", x, y, button: b });
        }
        s = s.slice(mouse[0].length);
        continue;
      }
      if (s[0] === "\x1b") {
        // An incomplete sequence at the end of a chunk waits for the next one.
        if (/^\x1b(\[[<\d;]*|O)?$/.test(s) && s.length > 1) {
          this.rest = s;
          break;
        }
        const seq = Object.keys(csi).find(k => s.startsWith(k));
        if (seq) {
          flush();
          out.push({ name: csi[seq] });
          s = s.slice(seq.length);
          continue;
        }
        const other = /^\x1b\[[\d;?]*[A-Za-z~]/.exec(s) ?? /^\x1bO./.exec(s);
        if (other) {
          // Unbound sequences (function keys among them) are ignored.
          flush();
          s = s.slice(other[0].length);
          continue;
        }
        flush();
        out.push({ name: "esc" });
        s = s.slice(s[1] === "\x1b" ? 1 : 1);
        continue;
      }
      const c = s[0];
      s = s.slice(1);
      if (c === "\r" || c === "\n") {
        flush();
        out.push({ name: "enter" });
      } else if (c === "\t") {
        flush();
        out.push({ name: "tab" });
      } else if (c === "\x7f" || c === "\b") {
        flush();
        out.push({ name: "backspace" });
      } else if (c === "\x03") {
        flush();
        out.push({ name: "ctrl-c" });
      } else if (c === "\x15") {
        flush();
        out.push({ name: "ctrl-u" });
      } else if (c === "\x17") {
        flush();
        out.push({ name: "ctrl-w" });
      } else if (c === "\x01") {
        flush();
        out.push({ name: "home" });
      } else if (c === "\x05") {
        flush();
        out.push({ name: "end" });
      } else if (c < " ") {
        flush();
      } else text += c;
    }
    flush();
    return out;
  }
}
