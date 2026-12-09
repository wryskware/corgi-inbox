//! One-shot card reminders for provider command hooks.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { cardsWantingReply, isCardId, reminder, unanswered } from "../mod/hooks/whistle";
import type { CorgiRunner } from "./corgi";
import { cardRunner } from "./mcp";
import { stateDir } from "./paths";

/** Claim this batch before checking cards. Concurrent stops cannot both send the reminder. */
function takePending(file: string): string {
  const claimed = file + "." + randomUUID();
  renameSync(file, claimed);
  try {
    return readFileSync(claimed, "utf8");
  } finally {
    unlinkSync(claimed);
  }
}

export async function runHook([action, flag, agent, ...extra]: string[], corgi: CorgiRunner) {
  try {
    if (extra.length || flag !== "--agent" || (agent !== "codex" && agent !== "antigravity")) return;
    const event = JSON.parse(await Bun.stdin.text());
    const codex = agent === "codex";
    const session = codex ? event.session_id : event.conversationId;
    if (typeof session !== "string" || !session) return;
    const key = createHash("sha256").update(session).digest("hex");
    const file = join(stateDir(), "hooks", `${agent}-${key}`);
    const turn = codex && typeof event.turn_id === "string" ? event.turn_id : undefined;

    if (action === "prompt") {
      const prompt = codex ? event.prompt : event.lastUserInput;
      if (typeof prompt !== "string") return;
      const ids = cardsWantingReply(prompt);
      if (ids.length) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        appendFileSync(file, JSON.stringify({ ids, turn }) + "\n", { mode: 0o600 });
      }
      return;
    }
    if (action !== "stop") return;
    const pending = takePending(file);
    if (codex ? event.stop_hook_active : event.continuationActive || event.executionNum > 0) return;
    if (!codex && (event.error || event.terminationReason === "ERROR" || event.terminationReason === "USER_CANCELED")) return;
    const ids = new Set<string>();
    for (const line of pending.trimEnd().split("\n")) {
      const batch = JSON.parse(line);
      if (turn && batch.turn && turn !== batch.turn) continue; // An interrupted Codex turn can miss Stop.
      for (const id of batch.ids) if (isCardId(id)) ids.add(id);
    }
    const waiting = await unanswered(cardRunner(corgi), [...ids]);
    if (waiting.length) console.log(JSON.stringify({ decision: codex ? "block" : "continue", reason: reminder(waiting) }));
  } catch {
    // Missing state is the common case. Hook failures must also let the turn finish quietly.
  }
}
