#!/usr/bin/env bun
//! whistle: the inbox and dispatcher for a Corgi tab.
import { join } from "node:path";
import { CorgiCli, corgiBin, ReadOnlyCorgi, type CorgiRunner } from "./corgi";
import { App, popIdleFrom } from "./app";
import { SummaryStore, Summaries } from "./summaries";
import { claudeCli, type ModelFn } from "./model";
import { setting, stateDir, selfExe } from "./paths";
import { launchNew, readLaunch } from "./send";
import { readFileSync } from "node:fs";
import { launchedFrom, stateOfLaunchFile, writeLaunched } from "./launched";
import { makeLaunchTopic } from "./spawn";
import { runDispatchCommand, runPresetsCommand } from "./dispatch_cli";
import { transcriptExcerpt } from "./transcript";
import { fakeModel } from "./fake_model";
import { CARD_COMMANDS, runCardCommand } from "./ask";
import { CardStore } from "./cards";
import { clipboardPictures } from "./clipboard";
import { copier } from "./copy";
import { migrate, migrateText, migrateUsage } from "./migrate";

function model(): ModelFn {
  return setting("MODEL") === "fake" ? fakeModel : claudeCli();
}

function corgi(): CorgiRunner {
  const cli = new CorgiCli();
  return setting("READONLY") === "1" ? new ReadOnlyCorgi(cli) : cli;
}

const usage = `whistle                               the inbox (run it in a Corgi tab)
whistle ask --kind KIND --question "…" …   file a question for the user; prints its id (ask --help)
whistle report TEXT|--stdin           tell the user something, no question in it; prints its id (report --help)
whistle reply ID TEXT|--stdin         answer on a card this thread has (reply --help)
whistle show ID [--json]              one card, open or closed, with its messages
whistle withdraw ID                   the question no longer matters
whistle mine [--json]                 this thread's open cards, and whose turn each is
whistle topic [ID] [--json]           this thread's topic, or topic ID: its sessions, open cards and recent
                                      answers; read-only (topic --help; the native tool whistle_topic)
whistle mcp                           serve the six card tools over stdio
whistle hook prompt|stop --agent codex|antigravity   remember requested replies or check them at turn end
whistle migrate --from DIR            move the corgi-inbox state folder DIR into Whistle's
whistle excerpt PROVIDER TRANSCRIPT   print a summary's excerpt, no model call
whistle summary PROVIDER TRANSCRIPT   make one summary (one model call) and print it
whistle dispatch [--card ID] [--about ID] [--model M --effort E] TEXT   one dispatcher call, timed; sends nothing
whistle dispatch-eval [--limit N] [--concurrency K] [--offset N] [--model M --effort E]
                                      measure the dispatcher on the state folder's resolved cards
whistle presets [--init]              the presets in use and where the file is; --init writes the default file
whistle launch-new FILE               (used by new tabs) start the agent FILE names, on its model and effort`;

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
  if (cmd === "mcp") return (await import("./mcp")).serveMcp(corgi());
  if (cmd === "hook") return (await import("./hook")).runHook(rest, corgi());
  if (cmd === "migrate") {
    // Moving a state folder is never a default: the folder to move is always named,
    // and anything else on the line (--help included) prints the usage and moves nothing.
    if (rest.length !== 2 || rest[0] !== "--from" || !rest[1] || rest[1].startsWith("-")) {
      process.stderr.write(migrateUsage + "\n");
      process.exitCode = 2;
      return;
    }
    process.stdout.write(migrateText(migrate(rest[1], stateDir())));
    return;
  }
  if (cmd === "launch-new") {
    if (rest.length !== 1) throw Error("usage: whistle launch-new FILE");
    // What this pane starts on, for the tab's thread line. Best effort: the launch goes ahead without it.
    const pane = Number(process.env.CORGI_PANE);
    if (Number.isInteger(pane) && pane >= 0) {
      let launch: ReturnType<typeof readLaunch> | null = null;
      try {
        launch = readLaunch(readFileSync(rest[0], "utf8"));
        const rec = launchedFrom(launch, pane);
        if (rec) writeLaunched(stateOfLaunchFile(rest[0], stateDir()), rec);
      } catch {}
      // A new topic started from a card or a topic exists from the start. Best effort and short: the agent starts whatever this does.
      try {
        if (launch) makeLaunchTopic(stateOfLaunchFile(rest[0], stateDir()), launch, pane);
      } catch {}
    }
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
  if (cmd === "dispatch") {
    process.exitCode = await runDispatchCommand(rest);
    return;
  }
  if (cmd === "presets") {
    process.exitCode = await runPresetsCommand(rest);
    return;
  }
  if (cmd === "dispatch-eval") {
    // dispatch_eval.ts runs as its own program (it exports no command function).
    const p = Bun.spawn(["bun", join(import.meta.dir, "dispatch_eval.ts"), ...rest], { stdio: ["inherit", "inherit", "inherit"] });
    process.exitCode = await p.exited;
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
    state: stateDir(),
    stdin: process.stdin,
    stdout: process.stdout,
    clipboard: state => clipboardPictures(state),
    copy: copier({ out: process.stdout }),
    popIdleMs: popIdleFrom(setting("POP")),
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
