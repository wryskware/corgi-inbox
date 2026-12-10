//! The writing side: `whistle ask`, `report`, `reply`, `show`, `mine` and `withdraw`, and the read-only
//! `whistle topic` (in topic_cmd.ts),
//! which any agent can run from its shell. Who is calling comes from the
//! environment the command runs in (CORGI_PANE, Corgi's own list, the
//! provider's session variable) and the working folder; the agent never types
//! it. No model call.
//!
//! JSON printed for the mod and the screen (each field as `Card` in cards.ts;
//! old item files are shown as cards, with their answer as one owner message):
//!
//!   whistle show ID --json   →  { "status": "open" | "resolved" | "withdrawn", "card": Card }
//!     `card.turn` is whose move it is on an open card ("owner" | "agent" | "dispatcher");
//!     `card.messages` is everything after the question, oldest first, each
//!     { at, from: "owner" | "agent" | "dispatcher" | "note", text, ... }.
//!   whistle mine --json      →  Card[]   this thread's open cards, oldest first,
//!     each with its `turn`. Cards whose turn is "agent" wait on this thread.
//!   whistle reply prints one line, `ID turn: owner` (`(reopened)` after it when
//!     the card had been resolved); it has no --json.
import { parseArgs } from "node:util";
import { parseList, type CorgiRunner, type ListSnapshot } from "./corgi";
import { CardStore, MAX_OFFER_BRIEF, MAX_OFFER_TITLE, MAX_REPLY, askerPlace, buildCard, buildReply, buildReport, currentChoices, headline, sameAsker, type Asker, type Card, type Where } from "./cards";
import { TopicStore, topicForCard } from "./topics";
import { ago } from "./threads";
import { topicCommand } from "./topic_cmd";

/** The provider's own session id, for a thread Corgi does not show in a pane. */
function envSession(env: Record<string, string | undefined>, provider: string | null): string | null {
  if (provider === "antigravity") return env.ANTIGRAVITY_CONVERSATION_ID || null;
  return env.CLAUDE_CODE_SESSION_ID || env.CODEX_SESSION_ID || env.CODEX_THREAD_ID || env.GEMINI_SESSION_ID || null;
}

function envProvider(env: Record<string, string | undefined>): string | null {
  if (env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CONVERSATION_ID) return "antigravity";
  if (env.CLAUDECODE === "1" || env.CLAUDE_CODE_SESSION_ID) return "claude";
  if (env.CODEX_SESSION_ID || env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return "codex";
  if (env.GEMINI_CLI || env.GEMINI_SESSION_ID) return "gemini";
  return null;
}

/** Who is asking. Corgi's list fills in what the environment only points at;
 * when Corgi cannot be asked, what the environment says is kept. */
export async function whoAsked(env: Record<string, string | undefined>, cwd: string, corgi: CorgiRunner | null): Promise<Asker> {
  const pane = env.CORGI_PANE && /^\d+$/.test(env.CORGI_PANE) ? Number(env.CORGI_PANE) : null;
  const provider = envProvider(env);
  const session = envSession(env, provider);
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
      provider: p?.agent?.provider ?? provider,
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
    provider: h?.agent?.provider ?? provider,
    session: h?.agent?.session || session,
    workspace: h ? wsName(h.workspace) : null,
    cwd,
    title: h?.agent?.name || null,
  };
}

/** The offer's flags in a usage text, the same on ask and report. */
const offerUsage = `    --offer-topic  offer the user a new topic: its title, in a few words (at most ${MAX_OFFER_TITLE}
                   characters). When your work turns up something that deserves its own
                   topic and is not yours to do now, offer it and say why in the card; never
                   start it yourself. The user starts it with one key, or leaves it.
    --offer-doc    with --offer-topic: an absolute path to a doc you wrote for whoever
                   picks it up; Whistle never opens it
    --offer-brief  with --offer-topic: a few words for that session, at most ${MAX_OFFER_BRIEF}
                   characters (anything longer goes in the doc)`;

export const askUsage = `whistle ask --kind KIND --question "…" --option "A: …" --option "B: …" --pick A --why "…"
            [--priority low|normal|high] [--blocks "…"] [--picture /abs/path.png]… [--ships-unless]
            [--offer-topic TITLE [--offer-doc /abs/path] [--offer-brief "…"]]
    Files a question for the user and prints its id. KIND is one of:
      look       a taste call: how something looks, sounds or reads
      direction  what to build, scope, a design choice
      approval   a go for something that cannot easily be undone (always high)
      chore      something only the user's hands can do (options optional)
    --question     one plain sentence, readable with no other context
    --option       "LABEL: what the user would see or get", at most 9
    --pick, --why  your own recommendation (an option's label) and one line of why
    --priority     low or normal (the default); high only with --blocks
    --blocks       what cannot go on until this is answered, in a few words
    --picture      an absolute path to an image; may be repeated
    --ships-unless you already went ahead with your pick and the user only needs to
                   object. Only for a look call that one revert undoes, that nothing
                   else will be built on before the user looks, and that is not a first
                   impression (title screen, logo, store page) or a style other work
                   will copy. Never an approval or a chore. Every other question waits.
${offerUsage}
whistle report TEXT|--stdin     tell the user something, with no question in it (see report --help)
whistle reply ID TEXT|--stdin   answer on a card you filed (see reply --help)
whistle show ID [--json]        one card, open or closed, with its messages
whistle withdraw ID             the question no longer matters
whistle mine [--json]           this thread's open cards, and whose turn each is`;

export const replyUsage = `whistle reply ID "TEXT" [--option "LABEL: line"]… [--pick LABEL --why "…"] [--picture /abs/path]…
whistle reply ID --stdin …      the text from standard input
    Puts your words on card ID, which this thread filed or was handed, and
    prints the id and whose turn it is. A resolved card opens again with its
    history. Reply here, not in your own output: the user reads the card.
    TEXT           at most ${MAX_REPLY} characters; line breaks are kept
    --option       a new set of choices, "LABEL: what the user would see or get", at most 9
    --pick, --why  with --option: your recommendation and one line of why
    --picture      an absolute path to an image; may be repeated`;

export const reportUsage = `whistle report "TEXT" [--priority low|normal|high] [--picture /abs/path]…
            [--offer-topic TITLE [--offer-doc /abs/path] [--offer-brief "…"]]
whistle report --stdin …        the text from standard input
    Files a report for the user and prints its id: something the user should know,
    with no question in it. The user reads the inbox, not each thread, so something
    the user needs to know that is only in your own output may never be seen. File one:
      - when work the user is waiting on is finished, or has failed;
      - when you stop to wait on something long (a build, a training run), saying
        what you will do when it ends;
      - when there are results worth looking at (attach pictures).
    One report when it matters, not one per step; routine progress stays in the thread.
    A question goes through whistle ask; a follow-up on a subject that already has a
    card is a whistle reply on that card.
    TEXT           at most ${MAX_REPLY} characters; line breaks are kept. The first line
                   names the report in the user's list, so make it stand on its own.
    --priority     normal (the default) or low; high when the user asked to be told at
                   once ("get back to me asap") or something the user relies on is broken
    --picture      an absolute path to an image; may be repeated
${offerUsage}
    A report carries no options, pick, why, blocks or ships-unless: those belong to a
    question, which goes through whistle ask.`;

export interface CliIO {
  env: Record<string, string | undefined>;
  cwd: string;
  corgi: CorgiRunner | null;
  store: CardStore;
  out: (s: string) => void;
  err: (s: string) => void;
  now?: () => Date;
  /** Standard input, for `reply --stdin` and `report --stdin`. */
  stdin?: () => Promise<string>;
}

export const CARD_COMMANDS = ["ask", "report", "reply", "show", "mine", "withdraw", "topic"] as const;

/** Runs ask / report / reply / show / mine / withdraw / topic; returns the exit code. */
export async function runCardCommand(cmd: string, argv: string[], io: CliIO): Promise<number> {
  const now = io.now ?? (() => new Date());
  if (cmd === "ask") {
    let v: ReturnType<typeof parseAsk>;
    try {
      v = parseAsk(argv);
    } catch (e) {
      io.err(`whistle ask: ${(e as Error).message}\n\n${askUsage}\n`);
      return 2;
    }
    if (v.help) {
      io.out(askUsage + "\n");
      return 0;
    }
    const from = await whoAsked(io.env, io.cwd, io.corgi);
    const built = buildCard(v.input, from, now());
    if (!built.ok) {
      io.err(`whistle ask: ${built.error}\n`);
      return 2;
    }
    const topic = new TopicStore(io.store.dir).filingId(from, new Date(built.card.created));
    const card = io.store.file({ ...built.card, topic }, now());
    io.out(card.id + "\n");
    return 0;
  }
  if (cmd === "report") return report(argv, io, now);
  if (cmd === "reply") return reply(argv, io, now);
  if (cmd === "show") {
    const json = argv.includes("--json");
    const ids = argv.filter(a => a !== "--json");
    if (ids.length !== 1 || ids[0].startsWith("-")) {
      io.err("usage: whistle show ID [--json]\n");
      return 2;
    }
    const f = io.store.find(ids[0]);
    if (!f) {
      io.err(`whistle show: no card ${ids[0]}: \`whistle mine\` lists this thread's open cards\n`);
      return 1;
    }
    if (json) io.out(JSON.stringify({ status: f.where, card: f.card }, null, 1) + "\n");
    else {
      const topics = new TopicStore(io.store.dir).all();
      io.out(showText(f.card, f.where, now().getTime(), topicForCard(f.card, topics).topic?.title));
    }
    return 0;
  }
  if (cmd === "withdraw") {
    if (argv.length !== 1 || argv[0].startsWith("-")) {
      io.err("usage: whistle withdraw ID\n");
      return 2;
    }
    const r = io.store.withdraw(argv[0], now());
    if (r.ok) {
      io.out(`withdrawn ${r.card.id}\n`);
      return 0;
    }
    io.err(
      r.why === "resolved"
        ? `whistle withdraw: ${argv[0]} was already resolved\n`
        : r.why === "withdrawn"
          ? `whistle withdraw: ${argv[0]} was already withdrawn\n`
          : r.why === "busy"
            ? `whistle withdraw: ${argv[0]} is being changed right now: run it again\n`
            : `whistle withdraw: no open card ${argv[0]}\n`,
    );
    return 1;
  }
  if (cmd === "mine") {
    const json = argv.includes("--json");
    if (argv.some(a => a !== "--json")) {
      io.err("usage: whistle mine [--json]\n");
      return 2;
    }
    const me = await whoAsked(io.env, io.cwd, io.corgi);
    const mine = io.store
      .open()
      .filter(i => i.from !== null && i.party === "thread" && sameAsker(i.from, me))
      .sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
    if (json) io.out(JSON.stringify(mine, null, 1) + "\n");
    else if (!mine.length) io.out("no open cards\n");
    else {
      const topics = new TopicStore(io.store.dir).all();
      for (const i of mine) io.out(mineLine(i, now().getTime(), topicForCard(i, topics).topic?.title) + "\n");
    }
    return 0;
  }
  if (cmd === "topic") return topicCommand(argv, io, () => whoAsked(io.env, io.cwd, io.corgi), now().getTime());
  throw Error(`not a card command: ${cmd}`);
}

/** A question's flags, which a report refuses by name. */
const QUESTION_FLAGS = ["kind", "question", "option", "pick", "why", "blocks", "ships-unless"] as const;

async function report(argv: string[], io: CliIO, now: () => Date): Promise<number> {
  let v: ReturnType<typeof parseReport>;
  try {
    v = parseReport(argv);
  } catch (e) {
    io.err(`whistle report: ${(e as Error).message}\n\n${reportUsage}\n`);
    return 2;
  }
  if (v.help) {
    io.out(reportUsage + "\n");
    return 0;
  }
  if (v.refused.length) {
    const flags = v.refused.map(f => `--${f}`).join(", ");
    io.err(`whistle report: a report carries no ${flags}: it asks nothing. A question goes through whistle ask (see whistle ask --help)\n`);
    return 2;
  }
  let text = v.text;
  if (v.stdin) {
    if (text !== undefined) {
      io.err("whistle report: give the text as an argument or with --stdin, not both\n");
      return 2;
    }
    if (!io.stdin) {
      io.err("whistle report: standard input cannot be read here: give the text as one quoted argument\n");
      return 2;
    }
    text = await io.stdin();
  }
  const from = await whoAsked(io.env, io.cwd, io.corgi);
  const built = buildReport({ text, priority: v.priority, pictures: v.pictures, offer: v.offer }, from, now());
  if (!built.ok) {
    io.err(`whistle report: ${built.error}\n`);
    return 2;
  }
  const topic = new TopicStore(io.store.dir).filingId(from, new Date(built.card.created));
  const card = io.store.file({ ...built.card, topic }, now());
  io.out(card.id + "\n");
  return 0;
}

async function reply(argv: string[], io: CliIO, now: () => Date): Promise<number> {
  let v: ReturnType<typeof parseReply>;
  try {
    v = parseReply(argv);
  } catch (e) {
    io.err(`whistle reply: ${(e as Error).message}\n\n${replyUsage}\n`);
    return 2;
  }
  if (v.help) {
    io.out(replyUsage + "\n");
    return 0;
  }
  let text = v.text;
  if (v.stdin) {
    if (text !== undefined) {
      io.err("whistle reply: give the text as an argument or with --stdin, not both\n");
      return 2;
    }
    if (!io.stdin) {
      io.err("whistle reply: standard input cannot be read here: give the text as one quoted argument\n");
      return 2;
    }
    text = await io.stdin();
  }
  const built = buildReply({ text, options: v.options, pick: v.pick, why: v.why, pictures: v.pictures });
  if (!built.ok) {
    io.err(`whistle reply: ${built.error}\n`);
    return 2;
  }
  const me = await whoAsked(io.env, io.cwd, io.corgi);
  const id = v.id;
  const r = io.store.reply(id, built.message, me, now());
  if (r.ok) {
    io.out(`${r.card.id} turn: ${r.card.turn}${r.was === "resolved" ? " (reopened)" : ""}\n`);
    return 0;
  }
  const why: Record<string, string> = {
    missing: `no card ${id}: \`whistle mine\` lists this thread's open cards; to raise something new, use whistle ask`,
    withdrawn: `${id} was withdrawn: to raise it again, file a new question with whistle ask`,
    "not-yours": `${id} is another thread's card: only the thread it is with can reply; to raise something yourself, use whistle ask`,
    dispatcher: `${id} is the user's card with the dispatcher, not with a thread: to raise something, use whistle ask`,
    busy: `${id} is being changed right now: run the same reply again`,
  };
  io.err(`whistle reply: ${why[r.why] ?? `${id} cannot take a reply (${r.why})`}\n`);
  return 1;
}

function turnWords(c: Card): string {
  return c.turn === "owner" ? "the user's turn" : c.turn === "agent" ? "your turn" : "with the dispatcher";
}

function mineLine(i: Card, now: number, topic?: string): string {
  const age = ago(now - Date.parse(i.created));
  const shipped = i.ships_unless ? "  (shipped unless the user objects)" : "";
  const offer = i.offer ? (i.offer.started ? "  (its offered topic was started)" : "  (offers a new topic)") : "";
  return `${i.id}  ${(i.kind ?? "-").padEnd(9)} ${age.padStart(4)}  ${turnWords(i).padEnd(13)} ${headline(i)}${shipped}${offer}${topic ? `  · topic: ${topic}` : ""}`;
}

function indent(s: string, pad: string): string {
  return s
    .split("\n")
    .map((l, i) => (i ? pad + l : l))
    .join("\n");
}

/** One card as text: what it is, the question (or report) and its choices, then every message. */
function showText(c: Card, where: Where, now: number, topic?: string): string {
  const out: string[] = [];
  const state = where === "open" ? `open, ${turnWords(c)}` : where;
  out.push(`${c.id}  ${[c.priority, c.kind].filter(Boolean).join(" · ")}  ${state}`);
  out.push(`from ${askerPlace(c.from)} · ${ago(now - Date.parse(c.created))} ago${c.ships_unless ? " · shipped unless the user objects" : ""}`);
  if (topic) out.push(`topic: ${topic}`);
  if (c.blocks) out.push(`blocks: ${c.blocks}`);
  out.push("", `${c.origin === "owner" ? "user" : c.kind === "report" ? "report" : "question"}: ${indent(c.question, "  ")}`);
  for (const o of c.options) out.push(`  ${c.pick?.label === o.label ? "*" : " "} ${o.label}${o.line ? `: ${o.line}` : ""}`);
  if (c.pick) out.push(`    why: ${c.pick.why}`);
  for (const p of c.pictures) out.push(`  picture: ${p}`);
  if (c.offer) {
    out.push("", `offers a new topic: ${c.offer.title}`);
    if (c.offer.doc) out.push(`  doc: ${c.offer.doc}`);
    if (c.offer.brief) out.push(`  brief: ${indent(c.offer.brief, "    ")}`);
    out.push(c.offer.started ? `  started as "${c.offer.started.title}" (${c.offer.started.at})` : "  not started yet");
  }
  const who = { owner: "user", agent: "agent", dispatcher: "dispatcher", note: "note" } as const;
  for (const m of c.messages) {
    out.push("", `${who[m.from] ?? m.from} (${m.at}): ${indent(m.text, "  ")}`);
    for (const o of m.options ?? []) out.push(`  ${m.pick?.label === o.label ? "*" : " "} ${o.label}${o.line ? `: ${o.line}` : ""}`);
    if (m.pick) out.push(`    why: ${m.pick.why}`);
    for (const p of m.pictures ?? []) out.push(`  picture: ${p}`);
    if (m.sent_to) out.push(`  sent to ${m.sent_to}${m.reached === false ? " (did not reach it)" : ""}`);
  }
  const choices = currentChoices(c).options;
  if (where === "open" && choices.length && choices !== c.options) out.push("", "(a digit picks from the agent's newest set of choices)");
  return out.join("\n") + "\n";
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
      priority: { type: "string" },
      "ships-unless": { type: "boolean" },
      ...OFFER_OPTIONS,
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
      priority: values.priority,
      offer: offerOf(values),
    },
  };
}

/** The offer's flags, on ask and report. */
const OFFER_OPTIONS = {
  "offer-topic": { type: "string" },
  "offer-doc": { type: "string" },
  "offer-brief": { type: "string" },
} as const;

function offerOf(values: { "offer-topic"?: string; "offer-doc"?: string; "offer-brief"?: string }) {
  return { title: values["offer-topic"], doc: values["offer-doc"], brief: values["offer-brief"] };
}

function parseReport(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: {
      stdin: { type: "boolean" },
      priority: { type: "string" },
      picture: { type: "string", multiple: true },
      ...OFFER_OPTIONS,
      help: { type: "boolean", short: "h" },
      // A question's flags, taken only to be refused in plain words.
      kind: { type: "string" },
      question: { type: "string" },
      option: { type: "string", multiple: true },
      pick: { type: "string" },
      why: { type: "string" },
      blocks: { type: "string" },
      "ships-unless": { type: "boolean" },
    },
  });
  if (positionals.length > 1) throw Error(`unexpected argument "${positionals[1]}" (quote the whole text as one argument)`);
  return {
    help: !!values.help,
    text: positionals[0] as string | undefined,
    stdin: !!values.stdin,
    priority: values.priority,
    pictures: values.picture ?? [],
    offer: offerOf(values),
    refused: QUESTION_FLAGS.filter(f => values[f] !== undefined),
  };
}

function parseReply(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: {
      stdin: { type: "boolean" },
      option: { type: "string", multiple: true },
      pick: { type: "string" },
      why: { type: "string" },
      picture: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  });
  if (!values.help && !positionals.length) throw Error("the card's id is missing");
  if (positionals.length > 2) throw Error(`unexpected argument "${positionals[2]}" (quote the whole text as one argument)`);
  return {
    help: !!values.help,
    id: positionals[0] ?? "",
    text: positionals[1] as string | undefined,
    stdin: !!values.stdin,
    options: values.option ?? [],
    pick: values.pick,
    why: values.why,
    pictures: values.picture ?? [],
  };
}
