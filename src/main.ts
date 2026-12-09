#!/usr/bin/env bun
//! whistle: the inbox and router for a Corgi tab.
import { join } from "node:path";
import { CorgiCli, corgiBin, list, ReadOnlyCorgi, watchOnce, type CorgiRunner } from "./corgi";
import { mergeThreads } from "./threads";
import { App } from "./app";
import { SummaryStore, Summaries } from "./summaries";
import { claudeCli, type ModelFn } from "./model";
import { setting, stateDir, selfExe } from "./paths";
import { choicesFor, route } from "./router";
import { launchNew } from "./send";
import { transcriptExcerpt } from "./transcript";
import { fakeModel } from "./fake_model";
import { CARD_COMMANDS, runCardCommand } from "./ask";
import { CardStore } from "./cards";
import { migrate, migrateText, migrateUsage, oldStateDir } from "./migrate";

function model(): ModelFn {
  return setting("MODEL") === "fake" ? fakeModel : claudeCli();
}

function corgi(): CorgiRunner {
  const cli = new CorgiCli();
  return setting("READONLY") === "1" ? new ReadOnlyCorgi(cli) : cli;
}

const usage = `whistle                               the inbox and router (run it in a Corgi tab)
whistle ask --kind KIND --question "…" …   file a question for Wrysk; prints its id (ask --help)
whistle reply ID TEXT|--stdin         answer on a card this thread has (reply --help)
whistle show ID [--json]              one card, open or closed, with its messages
whistle withdraw ID                   the question no longer matters
whistle mine [--json]                 this thread's open cards, and whose turn each is
whistle migrate [--from DIR]          move the corgi-inbox state folder into Whistle's
whistle excerpt PROVIDER TRANSCRIPT   print a summary's excerpt, no model call
whistle summary PROVIDER TRANSCRIPT   make one summary (one model call) and print it
whistle route MESSAGE                 rank live threads for MESSAGE (one model call); sends nothing
whistle launch-new FILE               (used by new tabs) start Claude with FILE as the first prompt`;

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(usage);
    return;
  }
  if ((CARD_COMMANDS as readonly string[]).includes(cmd)) {
    process.exitCode = await runCardCommand(cmd, rest, {
      env: process.env,
      cwd: process.cwd(),
      corgi: corgi(),
      store: new CardStore(stateDir()),
      out: s => process.stdout.write(s),
      err: s => process.stderr.write(s),
      stdin: () => Bun.stdin.text(),
    });
    return;
  }
  if (cmd === "migrate") {
    const at = rest.indexOf("--from");
    const bad = rest.some((a, i) => a !== "--from" && i !== at + 1) || (at >= 0 && !rest[at + 1]);
    if (bad || rest.filter(a => a === "--from").length > 1) {
      process.stderr.write(migrateUsage + "\n");
      process.exitCode = 2;
      return;
    }
    process.stdout.write(migrateText(migrate(at >= 0 ? rest[at + 1] : oldStateDir(), stateDir())));
    return;
  }
  if (cmd === "launch-new") {
    if (rest.length !== 1) throw Error("usage: whistle launch-new FILE");
    launchNew(rest[0], corgiBin());
  }
  if (cmd === "excerpt") {
    const ex = await transcriptExcerpt(rest[0], rest[1]);
    console.log(ex ? ex.text : "(no excerpt)");
    return;
  }
  if (cmd === "summary") {
    const ex = await transcriptExcerpt(rest[0], rest[1]);
    if (!ex) throw Error("no excerpt");
    const store = new SummaryStore(join(stateDir(), "oneoff"));
    const summaries = new Summaries(store, model());
    const key = `${rest[0]}:${rest[1]}`;
    const t0 = performance.now();
    await summaries.refresh({ key, stat: () => null, source: async () => ({ text: ex.text, size: ex.size, mtimeMs: ex.mtimeMs }) });
    const ms = Math.round(performance.now() - t0);
    if (summaries.failures.has(key)) throw Error(summaries.failures.get(key));
    console.log(JSON.stringify({ ms, calls: summaries.calls, excerpt_chars: ex.text.length, summary: summaries.get(key) }, null, 1));
    return;
  }
  if (cmd === "route") {
    const c = corgi();
    const snapshot = await list(c);
    const threads = mergeThreads(await watchOnce(corgiBin()), snapshot);
    const store = new SummaryStore(stateDir());
    const summaries = new Map(threads.map(t => [t.key, t.provider && t.session ? store.get(`${t.provider}:${t.session}`)?.summary ?? null : null]));
    const t0 = performance.now();
    const r = await route(model(), rest.join(" "), threads, summaries, snapshot.workspaces);
    const ms = Math.round(performance.now() - t0);
    const choices = choicesFor(r, snapshot.workspaces, null);
    console.log(
      JSON.stringify(
        {
          ms,
          threads: threads.length,
          choices: choices.map(ch =>
            ch.kind === "thread"
              ? { thread: ch.thread.key, title: ch.thread.title, reason: ch.reason }
              : { new_thread_in: ch.workspace.name, better: ch.better, reason: ch.reason },
          ),
        },
        null,
        1,
      ),
    );
    return;
  }
  if (cmd !== undefined) throw Error(`unknown command ${cmd}\n${usage}`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("whistle needs a terminal");
  const ownPane = process.env.CORGI_PANE ? Number(process.env.CORGI_PANE) : null;
  let app: App | null = null;
  const summaries = new Summaries(new SummaryStore(stateDir()), model(), () => app?.draw());
  app = new App({
    corgi: corgi(),
    corgiBin: corgiBin(),
    model: model(),
    summaries,
    ownPane,
    exe: selfExe(),
    outbox: join(stateDir(), "outbox"),
    cards: new CardStore(stateDir()),
    stdin: process.stdin,
    stdout: process.stdout,
  });
  process.on("uncaughtException", e => {
    app?.quit(1);
    process.stderr.write(`whistle: ${e.stack ?? e}\n`);
  });
  process.on("SIGTERM", () => app?.quit(0));
  process.on("SIGHUP", () => app?.quit(0));
  app.start();
}

main(process.argv.slice(2)).catch(e => {
  process.stderr.write(`whistle: ${(e as Error).message}\n`);
  process.exit(1);
});
