//! The one animated glyph: shown wherever something is in flight. Its frame is
//! a pure function of the clock, so a fixed clock draws a fixed frame.
export const SPIN_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
/** How long each frame shows, and how often the screen redraws while something is in flight. */
export const SPIN_MS = 150;

export function spinFrame(now: number): string {
  const n = SPIN_FRAMES.length;
  const i = Math.floor(now / SPIN_MS) % n;
  return SPIN_FRAMES[(i + n) % n];
}
