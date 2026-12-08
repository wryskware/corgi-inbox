//! The writing side: `corgi-inbox ask`, `withdraw` and `mine`, which any
//! agent can run from its shell. Who asked comes from the environment the
//! command runs in (CORGI_PANE, Corgi's own list, the provider's session
//! variable) and the working folder; the agent never types it. No model call.
import { parseArgs } from "node:util";
import { parseList, type CorgiRunner, type ListSnapshot } from "./corgi";
import { ItemStore, buildItem, sameAsker, type Asker, type Item } from "./items";
import { ago } from "./threads";

/** The provider's own session id, for a thread Corgi does not show in a pane. */
function envSession(env: Record<string, string | undefined>): string | null {
  return env.CLAUDE_CODE_SESSION_ID || env.CODEX_SESSION_ID || env.CODEX_THREAD_ID || env.GEMINI_SESSION_ID || null;
}

function envProvider(env: Record<string, string | undefined>): string | null {
  if (env.CLAUDECODE === "1" || env.CLAUDE_CODE_SESSION_ID) return "claude";
  if (env.CODEX_SESSION_ID || env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return "codex";
  if (env.GEMINI_CLI || env.GEMINI_SESSION_ID) return "gemini";
  return null;
}

/** Who is asking. Corgi's list fills in what the environment only points at;
 * when Corgi cannot be asked, what the environment says is kept. */
export async function whoAsked(env: Record<string, string | undefined>, cwd: string, corgi: CorgiRunner | null): Promise<Asker> {
  const pane = env.CORGI_PANE && /^\d+$/.test(env.CORGI_PANE) ? Number(env.CORGI_PANE) : null;
  const session = envSession(env);
  let snap: ListSnapshot | null = null;
  if (corgi) {
    try {
      const r = await corgi.run(["list", "--json"], undefined, 5_000);
      if (r.code === 0) snap = parseList(r.stdout);
    } catch {}
  }
  const wsName = (id: number | null | undefined) => {
    if (id === null || id === undefined) return null;
    const w = snap?.workspaces.find(x => x.id === id);
    return { id, name: w?.name ?? `workspace ${id}` };
  };
  if (pane !== null) {
    const p = snap?.panes.find(x => x.id === pane);
    return {
      pane,
      headless: null,
      provider: p?.agent?.provider ?? envProvider(env),
      session: p?.agent?.session || session,
      workspace: p ? wsName(p.workspace) : null,
      cwd,
      title: p?.agent?.name || null,
    };
  }
  const h = session ? snap?.headless.find(x => x.agent?.session === session) : undefined;
  return {
    pane: null,
    headless: h ? h.id : null,
    provider: h?.agent?.provider ?? envProvider(env),
    session: h?.agent?.session || session,
    workspace: h ? wsName(h.workspace) : null,
    cwd,
    title: h?.agent?.name || null,
  };
}

export const askUsage = `corgi-inbox ask --kind KIND --question "…" --option "A: …" --option "B: …" --pick A --why "…"
                [--blocks "…"] [--picture /abs/path.png]… [--ships-unless]
    Files a question for Wrysk and prints its id. KIND is one of:
      look       a taste call: how something looks, sounds or reads
      direction  what to build, scope, a design choice
      approval   a go for something that cannot easily be undone
      chore      something only Wrysk's hands can do (options optional)
    --question     one plain sentence, readable with no other context
    --option       "LABEL: what Wrysk would see or get", at most 9
    --pick, --why  your own recommendation (an option's label) and one line of why
    --blocks       what cannot go on until this is answered, in a few words
    --picture      an absolute path to an image; may be repeated
    --ships-unless you already went ahead with your pick and Wrysk only needs to
                   object. Only for a look call that one revert undoes, that nothing
                   else will be built on before Wrysk looks, and that is not a first
                   impression (title screen, logo, store page) or a style other work
                   will copy. Never an approval or a chore. Every other question waits.
corgi-inbox withdraw ID   the question no longer matters
corgi-inbox mine [--json] this thread's open items`;

export interface CliIO {
  env: Record<string, string | undefined>;
  cwd: string;
  corgi: CorgiRunner | null;
  store: ItemStore;
  out: (s: string) => void;
  err: (s: string) => void;
  now?: () => Date;
}

/** Runs ask / withdraw / mine; returns the exit code. */
export async function runItemCommand(cmd: string, argv: string[], io: CliIO): Promise<number> {
  const now = io.now ?? (() => new Date());
  if (cmd === "ask") {
    let v: ReturnType<typeof parseAsk>;
    try {
      v = parseAsk(argv);
    } catch (e) {
      io.err(`corgi-inbox ask: ${(e as Error).message}\n\n${askUsage}\n`);
      return 2;
    }
    if (v.help) {
      io.out(askUsage + "\n");
      return 0;
    }
    const from = await whoAsked(io.env, io.cwd, io.corgi);
    const built = buildItem(v.input, from, now());
    if (!built.ok) {
      io.err(`corgi-inbox ask: ${built.error}\n`);
      return 2;
    }
    const item = io.store.file(built.item, now());
    io.out(item.id + "\n");
    return 0;
  }
  if (cmd === "withdraw") {
    if (argv.length !== 1 || argv[0].startsWith("-")) {
      io.err("usage: corgi-inbox withdraw ID\n");
      return 2;
    }
    const r = io.store.withdraw(argv[0], now());
    if (r.ok) {
      io.out(`withdrawn ${r.item.id}\n`);
      return 0;
    }
    io.err(
      r.why === "answered"
        ? `corgi-inbox withdraw: ${argv[0]} was already answered\n`
        : r.why === "withdrawn"
          ? `corgi-inbox withdraw: ${argv[0]} was already withdrawn\n`
          : `corgi-inbox withdraw: no open item ${argv[0]}\n`,
    );
    return 1;
  }
  if (cmd === "mine") {
    const json = argv.includes("--json");
    if (argv.some(a => a !== "--json")) {
      io.err("usage: corgi-inbox mine [--json]\n");
      return 2;
    }
    const me = await whoAsked(io.env, io.cwd, io.corgi);
    const mine = io.store
      .open()
      .filter(i => sameAsker(i.from, me))
      .sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    if (json) io.out(JSON.stringify(mine, null, 1) + "\n");
    else if (!mine.length) io.out("no open items\n");
    else for (const i of mine) io.out(mineLine(i, now().getTime()) + "\n");
    return 0;
  }
  throw Error(`not an item command: ${cmd}`);
}

function mineLine(i: Item, now: number): string {
  const age = ago(now - Date.parse(i.created));
  const shipped = i.ships_unless ? "  (shipped unless Wrysk objects)" : "";
  return `${i.id}  ${i.kind.padEnd(9)} ${age.padStart(4)}  ${i.question}${shipped}`;
}

function parseAsk(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: {
      kind: { type: "string" },
      question: { type: "string" },
      option: { type: "string", multiple: true },
      pick: { type: "string" },
      why: { type: "string" },
      blocks: { type: "string" },
      picture: { type: "string", multiple: true },
      "ships-unless": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (positionals.length) throw Error(`unexpected argument "${positionals[0]}" (quote the question and options)`);
  return {
    help: !!values.help,
    input: {
      kind: values.kind,
      question: values.question,
      options: values.option ?? [],
      pick: values.pick,
      why: values.why,
      blocks: values.blocks,
      pictures: values.picture ?? [],
      shipsUnless: !!values["ships-unless"],
    },
  };
}
