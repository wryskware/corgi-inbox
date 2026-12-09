// A separate process that writes topics, for the independent tests of TopicStore
// (src/topics_store.indep.test.ts). It works only on the folder in WHISTLE_STATE,
// which the test points into its own temporary folder. Not a test file.
//
//   bun test/topic_child.ts ensure START_MS ASKER_JSON
//     waits until the wall clock reaches START_MS, calls ensureFor once, prints the topic's id
//   bun test/topic_child.ts churn ID COUNT BYTES MARKER
//     sets the automatic title COUNT times, each title BYTES long, then writes MARKER
import { writeFileSync } from "node:fs";
import { TopicStore } from "../src/topics";

const state = process.env.WHISTLE_STATE;
if (!state) {
  console.error("WHISTLE_STATE is not set");
  process.exit(2);
}
const store = new TopicStore(state);
const [mode, ...rest] = process.argv.slice(2);

if (mode === "ensure") {
  const [start, asker] = rest;
  const wait = Number(start) - Date.now();
  if (wait > 0) Bun.sleepSync(Math.min(wait, 5_000));
  const topic = store.ensureFor(JSON.parse(asker), "contended");
  console.log(topic.id);
} else if (mode === "churn") {
  const [id, count, bytes, marker] = rest;
  for (let i = 0; i < Number(count); i++) {
    const letter = "abcdefghijklmnopqrstuvwxyz"[i % 26];
    store.setAutoTitle(id, `${i} ` + letter.repeat(Number(bytes)));
  }
  writeFileSync(marker, "done");
} else {
  console.error(`unknown mode ${mode}`);
  process.exit(2);
}
