//! A model that makes no call, for tests and read-only runs
//! (WHISTLE_MODEL=fake): summaries say what they were made from, routing
//! ranks the first three threads.
import type { ModelRequest } from "./model";

export async function fakeModel(r: ModelRequest): Promise<unknown> {
  if ("ranked" in ((r.schema as any).properties ?? {})) {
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
