#!/usr/bin/env bun
//! corgi-inbox: the inbox and router for a Corgi tab.
import { join } from "node:path";
import { CorgiCli, corgiBin, list, ReadOnlyCorgi, watchOnce, type CorgiRunner } from "./corgi";
import { mergeThreads } from "./threads";
import { App } from "./app";
import { CardStore, Cards } from "./cards";
import { claudeCli, type ModelFn } from "./model";
import { stateDir, selfExe } from "./paths";
import { choicesFor, route } from "./router";
import { launchNew } from "./send";
import { transcriptExcerpt } from "./transcript";
import { fakeModel } from "./fake_model";
import { runItemCommand } from "./ask";
import { ItemStore } from "./items";

function model(): ModelFn {
  return process.env.CORGI_INBOX_MODEL === "fake" ? fakeModel : claudeCli();
}

function corgi(): CorgiRunner {
  const cli = new CorgiCli();
  return process.env.CORGI_INBOX_READONLY === "1" ? new ReadOnlyCorgi(cli) : cli;
}

const usage = `corgi-inbox                 the inbox and router (run it in a Corgi tab)
corgi-inbox ask --kind KIND --question "…" …   file a question for Wrysk; prints its id (ask --help)
corgi-inbox withdraw ID                   the question no longer matters
corgi-inbox mine [--json]                 this thread's open items
corgi-inbox excerpt PROVIDER TRANSCRIPT   print a card's excerpt, no model call
corgi-inbox card PROVIDER TRANSCRIPT      make one card (one model call) and print it
corgi-inbox route MESSAGE                 rank live threads for MESSAGE (one model call); sends nothing
corgi-inbox launch-new FILE               (used by new tabs) start Claude with FILE as the first prompt`;

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(usage);
    return;
  }
  if (cmd === "ask" || cmd === "withdraw" || cmd === "mine") {
    process.exitCode = await runItemCommand(cmd, rest, {
      env: process.env,
      cwd: process.cwd(),
      corgi: corgi(),
      store: new ItemStore(stateDir()),
      out: s => process.stdout.write(s),
      err: s => process.stderr.write(s),
    });
    return;
  }
  if (cmd === "launch-new") {
    if (rest.length !== 1) throw Error("usage: corgi-inbox launch-new FILE");
    launchNew(rest[0], corgiBin());
  }
  if (cmd === "excerpt") {
    const ex = await transcriptExcerpt(rest[0], rest[1]);
    console.log(ex ? ex.text : "(no excerpt)");
    return;
  }
  if (cmd === "card") {
    const ex = await transcriptExcerpt(rest[0], rest[1]);
    if (!ex) throw Error("no excerpt");
    const store = new CardStore(join(stateDir(), "oneoff"));
    const cards = new Cards(store, model());
    const key = `${rest[0]}:${rest[1]}`;
    const t0 = performance.now();
    await cards.refresh({ key, stat: () => null, source: async () => ({ text: ex.text, size: ex.size, mtimeMs: ex.mtimeMs }) });
    const ms = Math.round(performance.now() - t0);
    if (cards.failures.has(key)) throw Error(cards.failures.get(key));
    console.log(JSON.stringify({ ms, calls: cards.calls, excerpt_chars: ex.text.length, card: cards.get(key) }, null, 1));
    return;
  }
  if (cmd === "route") {
    const c = corgi();
    const snapshot = await list(c);
    const threads = mergeThreads(await watchOnce(corgiBin()), snapshot);
    const store = new CardStore(stateDir());
    const cards = new Map(threads.map(t => [t.key, t.provider && t.session ? store.get(`${t.provider}:${t.session}`)?.card ?? null : null]));
    const t0 = performance.now();
    const r = await route(model(), rest.join(" "), threads, cards, snapshot.workspaces);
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
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("corgi-inbox needs a terminal");
  const ownPane = process.env.CORGI_PANE ? Number(process.env.CORGI_PANE) : null;
  let app: App | null = null;
  const cards = new Cards(new CardStore(stateDir()), model(), () => app?.draw());
  app = new App({
    corgi: corgi(),
    corgiBin: corgiBin(),
    model: model(),
    cards,
    ownPane,
    exe: selfExe(),
    outbox: join(stateDir(), "outbox"),
    items: new ItemStore(stateDir()),
    stdin: process.stdin,
    stdout: process.stdout,
  });
  process.on("uncaughtException", e => {
    app?.quit(1);
    process.stderr.write(`corgi-inbox: ${e.stack ?? e}\n`);
  });
  process.on("SIGTERM", () => app?.quit(0));
  process.on("SIGHUP", () => app?.quit(0));
  app.start();
}

main(process.argv.slice(2)).catch(e => {
  process.stderr.write(`corgi-inbox: ${(e as Error).message}\n`);
  process.exit(1);
});
