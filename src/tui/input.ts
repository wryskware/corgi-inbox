//! Terminal input to keys and mouse events: SGR mouse reports (1006),
//! bracketed paste, arrows, and the control keys on the main block.
//! Enter is `\r`; Ctrl+J (`\n`) is a new line in a text; Alt+Enter arrives
//! as Escape then Enter in one read.

export type KeyName =
  | "enter"
  | "alt-enter"
  | "newline"
  | "tab"
  | "shift-tab"
  | "esc"
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "pgup"
  | "pgdn"
  | "backspace"
  | "delete"
  | "ctrl-u"
  | "ctrl-w"
  | "ctrl-c"
  | "ctrl-d"
  | "ctrl-n"
  | "ctrl-o"
  | "ctrl-s"
  | "ctrl-p"
  | "ctrl-r"
  | "ctrl-f"
  | "ctrl-g"
  | "ctrl-t"
  | "ctrl-v";

/** `paste`: the text came as one bracketed paste (a pasted picture arrives as its path). */
export type Key = { text: string; paste?: true } | { name: KeyName };
/** The left button's press, its moves while held (`drag`, with button-motion reporting on) and its release; the wheel. */
export type Mouse = { mouse: "press" | "drag" | "release" | "wheel-up" | "wheel-down"; x: number; y: number; button: number };
export type Event = Key | Mouse;

const csi: Record<string, KeyName> = {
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
  "\x1b[5~": "pgup",
  "\x1b[6~": "pgdn",
  "\x1b[Z": "shift-tab",
  // Alt+Enter, and the kitty / xterm modifyOtherKeys forms of it.
  "\x1b\r": "alt-enter",
  "\x1b[13;3u": "alt-enter",
  "\x1b[27;3;13~": "alt-enter",
};

/** Control characters that are keys of their own. */
const ctrl: Record<string, KeyName> = {
  "\r": "enter",
  "\n": "newline",
  "\t": "tab",
  "\x7f": "backspace",
  "\b": "backspace",
  "\x03": "ctrl-c",
  "\x04": "ctrl-d",
  "\x0e": "ctrl-n",
  "\x0f": "ctrl-o",
  "\x10": "ctrl-p",
  "\x12": "ctrl-r",
  "\x13": "ctrl-s",
  "\x14": "ctrl-t",
  "\x15": "ctrl-u",
  "\x16": "ctrl-v",
  "\x17": "ctrl-w",
  "\x01": "home",
  "\x05": "end",
  "\x06": "ctrl-f",
  "\x07": "ctrl-g",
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
        // A paste is text, new lines and all: it never presses Enter.
        out.push({ text: this.paste.replace(/\r\n?/g, "\n"), paste: true });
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
          // Motion with the left button held: bit 32 set, no wheel or extra-button bits.
          else if ((b & 3) === 0 && b >= 32 && b < 64) out.push({ mouse: "drag", x, y, button: b });
        } else if ((b & 3) === 0 && b < 32) out.push({ mouse: "release", x, y, button: b });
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
        // `<` too: a mouse report that is not a whole one (a number missing) is dropped, never typed.
        const other = /^\x1b\[[<\d;?]*[A-Za-z~]/.exec(s) ?? /^\x1bO./.exec(s);
        if (other) {
          // Unbound sequences (function keys among them) are ignored.
          flush();
          s = s.slice(other[0].length);
          continue;
        }
        flush();
        out.push({ name: "esc" });
        s = s.slice(1);
        continue;
      }
      const c = s[0];
      s = s.slice(1);
      const name = ctrl[c];
      if (name) {
        flush();
        out.push({ name });
      } else if (c < " ") flush();
      else text += c;
    }
    flush();
    return out;
  }
}
