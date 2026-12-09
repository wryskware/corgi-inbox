//! Copying a mouse selection to the clipboard, both ways each time: `wl-copy`
//! when it is on PATH (it serves the clipboard from the background, by
//! design, so it is never waited on), and an OSC 52 sequence written to the
//! terminal, which carries the copy over SSH where the terminal allows it.

export interface CopyOptions {
  /** Where the OSC 52 sequence is written: the terminal. */
  out: { write(s: string): unknown };
  /** The program that sets the clipboard; `wl-copy` when not given. */
  bin?: string;
  env?: Record<string, string | undefined>;
  /** How long `wl-copy` may take to hand its copy to the background before it is stopped. */
  timeoutMs?: number;
}

/** The OSC 52 sequence that sets the clipboard to `text`. */
export function osc52(text: string): string {
  return `\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`;
}

/** A copier for the app: never throws and never waits. */
export function copier(o: CopyOptions): (text: string) => void {
  return text => {
    try {
      o.out.write(osc52(text));
    } catch {}
    const env = o.env ?? process.env;
    const bin = o.bin ?? Bun.which("wl-copy", { PATH: env.PATH ?? "" });
    if (!bin) return;
    try {
      // Its own output goes nowhere: the background copy must not hold the terminal.
      const p = Bun.spawn([bin], { stdin: "pipe", stdout: "ignore", stderr: "ignore", env });
      p.stdin.write(text);
      void p.stdin.end();
      const t = setTimeout(() => p.kill(), o.timeoutMs ?? 2000);
      t.unref?.();
      void p.exited.then(() => clearTimeout(t), () => clearTimeout(t));
      p.unref();
    } catch {}
  };
}
