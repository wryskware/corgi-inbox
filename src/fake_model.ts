//! A model that makes no call, for tests and read-only runs
//! (WHISTLE_MODEL=fake): summaries say what they were made from, routing
//! ranks the first three threads, the dispatcher forwards to the first thread (asked about an agent's card, it
//! proposes a new topic from that card).
import type { ModelRequest } from "./model";

export async function fakeModel(r: ModelRequest): Promise<unknown> {
  const props = (r.schema as any).properties ?? {};
  if ("proposals" in props) {
    const first = /^(T\d+):/m.exec(r.prompt)?.[1];
    // Asked about an agent's card (Ctrl+O there): a new topic from that card, in the first workspace.
    if (r.prompt.includes("<about_card>") && /^W1:/m.test(r.prompt))
      return {
        say: `fake dispatcher (${r.prompt.length} chars of prompt)`,
        proposals: [{ kind: "new_topic", target: "", workspace: "W1", folder: "", preset: "", title: "fake topic", text: "", reason: "fake" }],
      };
    return {
      say: `fake dispatcher (${r.prompt.length} chars of prompt)`,
      proposals: first ? [{ kind: "forward", target: first, workspace: "", folder: "", preset: "", title: "", text: "", reason: "fake" }] : [],
    };
  }
  if ("ranked" in props) {
    const ids = [...r.prompt.matchAll(/^(T\d+):/gm)].map(m => m[1]).slice(0, 3);
    const ws = /^W(\d+):/m.exec(r.prompt);
    return {
      ranked: ids.map(id => ({ id, reason: "fake ranking" })),
      new_thread: { fits_better: false, workspace_id: ws ? Number(ws[1]) : 0, reason: "fake" },
    };
  }
  const first = /<first_user_prompt>\n([^\n]*)/.exec(r.prompt)?.[1] ?? "";
  return {
    about: `fake summary: ${first.slice(0, 50)}`,
    inflight: "fake",
    needs: { kind: "question", line: `fake summary (${r.prompt.length} chars of excerpt)` },
  };
}
