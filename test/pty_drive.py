#!/usr/bin/env python3
"""Drive whistle in a pseudo-terminal (no window) and print the screen.

usage: pty_drive.py OUTDIR STEPS...   each step is  wait:SECONDS | keys:TEXT | shot:NAME
                                        | until:TEXT | enters:N
until waits for TEXT on the screen; enters waits until the program has entered the
alternate screen N times (a restart enters it again). Both give up after
PTY_UNTIL_S seconds (10): the screen goes to OUTDIR/timeout.txt and the exit code is 3.
TEXT takes \\r, \\t, \\x1b and \\x03 escapes (Alt+Enter is \\x1b\\r, Ctrl+J \\n).
The program runs with the environment it is given: set WHISTLE_STATE,
WHISTLE_CORGI_BIN and WHISTLE_MODEL=fake (test/seed_screens.ts writes them).
COLS and ROWS set the terminal's size (120 x 40). Screens go to OUTDIR/NAME.txt.
A small emulator handles what whistle writes: cursor moves, text, SGR, clears.
"""
import codecs, os, pty, re, select, signal, struct, sys, time, fcntl, termios

COLS, ROWS = int(os.environ.get("COLS", 120)), int(os.environ.get("ROWS", 40))


class Screen:
    def __init__(self):
        self.grid = [[" "] * COLS for _ in range(ROWS)]
        self.x = self.y = 0
        self.buf = ""

    def feed(self, data):
        s = self.buf + data
        self.buf = ""
        i = 0
        while i < len(s):
            c = s[i]
            if c == "\x1b":
                m = re.match(r"\x1b\[([?\d;]*)([A-Za-z~])", s[i:])
                if not m:
                    if len(s) - i < 32:
                        self.buf = s[i:]
                        return
                    i += 1
                    continue
                params, op = m.group(1), m.group(2)
                if op == "H":
                    p = [int(v) if v else 1 for v in params.split(";")] if params else [1, 1]
                    self.y, self.x = (p + [1, 1])[0] - 1, (p + [1, 1])[1] - 1
                elif op == "J" and params == "2":
                    self.grid = [[" "] * COLS for _ in range(ROWS)]
                i += len(m.group(0))
                continue
            if c in "\r\n":
                i += 1
                continue
            if 0 <= self.y < ROWS and 0 <= self.x < COLS:
                self.grid[self.y][self.x] = c
                # Wide characters take two cells.
                if ord(c) >= 0x1F300 or 0x1100 <= ord(c) <= 0x115F or 0x2E80 <= ord(c) <= 0xA4CF or 0xAC00 <= ord(c) <= 0xD7A3 or 0xF900 <= ord(c) <= 0xFAFF or 0xFF00 <= ord(c) <= 0xFF60:
                    self.x += 1
            self.x += 1
            i += 1

    def text(self):
        return "\n".join("".join(r).rstrip() for r in self.grid)


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    here = os.path.dirname(os.path.abspath(__file__))
    exe = os.path.join(here, "..", "whistle")
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(exe, [exe])
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
    os.kill(pid, signal.SIGWINCH)
    scr = Screen()
    raw = open(os.path.join(out, "raw.log"), "w")
    # A character can be split across two reads.
    dec = codecs.getincrementaldecoder("utf8")("replace")

    enters = [0]

    def pump(seconds, done=lambda: False):
        end = time.time() + seconds
        while time.time() < end and not done():
            r, _, _ = select.select([fd], [], [], 0.05)
            if r:
                try:
                    d = dec.decode(os.read(fd, 65536))
                except OSError:
                    return
                raw.write(d)
                enters[0] += d.count("\x1b[?1049h")
                scr.feed(d)

    def shot(name):
        with open(os.path.join(out, name + ".txt"), "w") as f:
            f.write(scr.text() + "\n")

    def finish(code):
        os.write(fd, b"\x03\x03")
        pump(0.5)
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)
        sys.exit(code)

    limit = float(os.environ.get("PTY_UNTIL_S", 10))

    for step in sys.argv[2:]:
        kind, _, arg = step.partition(":")
        if kind == "wait":
            pump(float(arg))
        elif kind == "keys":
            os.write(fd, arg.encode().decode("unicode_escape").encode("utf8"))
            pump(0.3)
        elif kind == "shot":
            shot(arg)
        elif kind in ("until", "enters"):
            done = (lambda: arg in scr.text()) if kind == "until" else (lambda: enters[0] >= int(arg))
            pump(limit, done)
            if not done():
                shot("timeout")
                print(f"pty_drive: timed out at {step}", file=sys.stderr)
                finish(3)
    finish(0)


main()
