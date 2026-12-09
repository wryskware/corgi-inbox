# Plan: the inbox redesign (started 2026-12-08)

A working plan, filled in as the user decides each topic. It is not a spec: where it is silent, do the
plain thing. `PLAN-decisions.md` is the earlier plan this builds on.

## Where this comes from

The user used the inbox for a full round and wrote notes. The round's own files (57 answered items) say:

- 56 of 57 answers were typed sentences, not a bare option pick. Median answer about 120 characters,
  longest about 700, typed into a one-line box.
- 9 answers asked the agent something back.
- 22 of the 57 came from one thread; 8 threads filed the rest.
- Questions are cut at three lines; 6 of 57 lost text.

## The model

Everything on screen is a **topic card**: one topic, one party on the other end, a short back-and-forth,
and an end (resolved, or handed to a thread).

- An agent opens a card by filing a question. The other party is the thread that asked.
- The user opens a card by typing with no card focused. The other party is the dispatcher, until the card
  is handed to a thread.
- Typing happens in the card. Text typed in a card goes to that card's party, with no routing call.

## Decided by the user

- **The dispatcher is a small agent with read-only tools, with a fast lane** (2026-12-08: "C"). It
  answers on the card when it can, and otherwise proposes one action to confirm: forward the words to a
  thread, start a new thread on a named preset, or reopen a resolved topic. It never writes anything.
- **You type into the card, and a card on an agent's question is a conversation with that agent**
  (2026-12-08: "i was imagining you would type into the card, not into the dispatch to interact with
  the card. and interacting with the card is really messaging that underlying agent back and forth").
- **Dispatch comes first** (2026-12-08: "i would have us prioritize out of everything, getting dispatch
  working really well").
- **New threads never start on "default"** (2026-12-08: "very important that we dont just use
  'default'"). A new thread always names its model and effort.
- **The colours stay** (2026-12-08: "so far i like the colors").
- **An agent replies to a card by command** (2026-12-08: "A, with the fallback"). `corgi-inbox reply ID
  TEXT` puts the agent's words on that card, and every message from a card ends with the one line that
  says so. A reply to a resolved card brings that card back with its history; no new card appears. The
  fallback: a thread that ends its turn without replying leaves the card saying so, with the thread's
  one-line summary and a key to go there. The inbox does not guess a reply from the thread's text.
- **The dispatcher suggests a new thread's preset** (2026-12-08: "b"). The proposal lists the presets
  with one highlighted and a few words of why; a digit changes it, Enter starts the thread. The model and
  effort are on screen before anything starts.
  - Starting list: Opus high, Opus xhigh, Fable high, Fable xhigh. Codex presets join once its model and
    effort flags are checked through `corgi agent codex`, as Claude's were.
  - The list is a small file the user can edit.
  - The dispatcher itself runs on Sonnet 5.5 at medium, named on the card, with one key to ask again on
    Opus when an answer is thin.
- **The next card stays with the thread** (2026-12-08: "B. maybe we should keep kind tho, at least as a
  label. and could be a secondary sort column"). After an answer, the next card is that thread's next
  open one, until the thread has none; then the thread whose most urgent card ranks highest. A high card
  from anywhere cuts in.
  - Within a thread's run: priority, then kind (approval, chore, direction, look), then the oldest.
  - Kind stays as a label on every card and every line of the queue, and is one of the sorts.
- **Generic wording, no name, no gender** (2026-12-08: "whys is say my name specifically? then i cant
  share this. it should have generic wording and also not gender the user"). Everything the program, its
  help, its messages to threads, the dispatcher's prompt, the mod and the README say is about "the user"
  (to an agent) or "you" (on the screen). No text names a person or uses he or she for the user. The plan
  files keep the user's own words as the record of the decisions.
- **The name is Whistle** (2026-12-08: "whistle"). A herding dog works to its handler's whistle. The
  rename lands with the mod's native tools, so agents' rules change once, and `corgi-inbox` stays as an
  alias for a while.

## Called by the planner; the user can veto

- Wrapping text and inputs that grow go first, as their own small fix, before the redesign.
- No back or history button. Resolved topics stay on disk, and the dispatcher is shown the recent ones,
  so a plain sentence reopens one.
- Nothing is sent to a thread, and no thread is started, without a key from the user. Enter in a card is
  that key. A dispatcher proposal needs its own confirming key, as the router box does today.
- Every message from a card carries the card's label, so a thread with several open cards can tell
  them apart.
- The queue is on screen: one line per open card, the focused one opened up, and any of them can be
  jumped to. One key narrows the view to everything, this workspace or this thread, with counts. Another
  changes the sort (the default above, priority, kind, workspace, age).
- Three priorities: high, normal, low. An agent files low or normal, and high only when it says what is
  blocked; an approval counts as high. The user can retag any card with a key, and that tag sticks.
- **The Claude mod is built, as a layer over the command** (the user, 2026-12-08: "this seems like the use
  case for the claude mod"). This reverses the same day's "not wanted now" in `PLAN-decisions.md`,
  because cards that hold a back-and-forth are what it is for. The mod lives in
  `~/wryskware/claude-mods/mods/`, as `labd-watch` does, and for Claude threads it:
  - offers `ask` and `reply` as native tools, so the rules sit in the tool's own description and no
    project needs a line in its agent rules;
  - knows which card's message started a turn, and at the end of that turn tells the agent when the
    card was left with no reply. This is what makes the fallback rare.
  The command line and the tab work without it: 6 of the 25 live threads are not Claude (4 Codex, 1
  OpenCode, 1 Antigravity), though all 72 items filed so far came from Claude threads.

## Checked

- `corgi agent claude ARGS` hands ARGS to Claude unchanged, and Claude accepts `--model` and `--effort`
  there. `startNewThread` (src/send.ts) passes only the prompt today. Not yet checked: one real launch
  that comes up on the model asked for (a nested Claude cannot sign in from an agent's shell).
- Corgi's saved launcher presets cannot be started from the command line, and `corgi headless start`
  takes no model. `corgi launcher models AGENT --json` lists each agent's models and efforts.

## To check before building

- **Corgi's side panel for the inbox tab** (the user, 2026-12-08: "if inbox has new messages, i can click
  or see it in the corgi side panel to go to that tab/pane"). Corgi's help shows `corgi claim PROVIDER
  --pane ID` and an `attention` field on every pane, but not how a program that is not an agent raises
  it. Find out from Corgi's own documentation or author; do not guess at its hook sender.
- How long a dispatcher answer takes, measured in the tab.

## The screen (a mock-up for the user to react to, not yet agreed)

The queue is the screen. Threads are the groups, cards are the lines, and the focused card opens in
place with its own input. The colours are today's.

```
 Whistle   view: cubarium   sort: by thread                9 open · 2 high · oldest 3 h 
────────────────────────────────────────────────────────────────────────────────────────
 Lake drawdown planning brief                             working · Opus high · 3 cards 
 ┌─────────────────────────────────────────────────────────────────────────────────────┐
 │ HIGH · direction · 12 m · blocks: spillway sizing                                   │
 │                                                                                     │
 │ Should the drawdown stop at the old shoreline, or keep going until the inlet runs   │
 │ dry? The second gives a longer event but leaves the east marsh without water for    │
 │ a season.                                                                           │
 │                                                                                     │
 │   1  Stop at the old shoreline: short event, marsh stays wet                        │
 │ ▸ 2  Run to the inlet: long event, marsh dries for one season     (agent's pick)    │
 │      why: the dry marsh is what makes next season's regrowth visible                │
 │                                                                                     │
 │ you    2, but does the marsh come back by itself or does it need the player?        │
 │ agent  By itself after one wet season. The player can speed it up by reopening      │
 │        the north sluice. Should that be hinted, or left to find?                    │
 │                                                                                     │
 │ > left to find, but put a dry sluice wheel in view from the path so it reads        │
 │   as something to try█                                                              │
 │                                                                                     │
 │ Enter send and resolve · Alt+Enter send and keep open · Tab go to the thread        │
 └─────────────────────────────────────────────────────────────────────────────────────┘
   normal · look        Which of the three reed colours for the drained bed?       40 m 
   low    · look        Fog over the dry bed at dawn: keep or drop?                 2 h 

 Weekly progress check-in                                   idle · Opus xhigh · 2 cards 
   normal · direction   Cut the second boss from the demo, or keep it unfinished?   1 h 
   normal · chore       Close the editor so the asset bake can lock its files       3 h 

 Rig export                                                     waiting · filed no card 
   its last message     Both rigs export clean; asks whether to start walk cycles  25 m 

 You asked                                                                              
   answered             Does the drawdown plan cover the spillway case?      dispatcher 

 ▸ 3 shipped without you    ▸ 4 working    ▸ 18 idle or asleep
────────────────────────────────────────────────────────────────────────────────────────
 + type to ask a question, send to a thread, or start one
────────────────────────────────────────────────────────────────────────────────────────
 sent to Lake drawdown planning brief: queued while it works
```

- **The header** shows the view (everything, a workspace, a thread), the sort, and the counts.
- **A thread's line** shows its state and the model and effort it runs on.
- **The open card** shows everything, wrapped and never cut: the question, the options with the agent's
  pick, each picture's path, and the back-and-forth so far. Its input grows as the text wraps.
- **A thread that waits but filed no card** has a line with its summary. Enter goes to it; typing opens
  a card to it.
- **Cards the user opened** sit in their own group.
- **Shipped without you, working, and idle or asleep** are three folds on one line.
- **The line at the bottom** opens a new card. Typing with no card open goes there.

A card the user opened, with the dispatcher's answer and its proposal:

```
 You asked                                                                              
 ┌─────────────────────────────────────────────────────────────────────────────────────┐
 │ you         we need a proper save system: slots plus autosave. where does that go?  │
 │                                                                                     │
 │ dispatcher  No running thread covers saving. The closest is Weekly progress         │
 │ Sonnet med  check-in, which lists it as unplanned. I would start a thread for it.   │
 │                                                                                     │
 │ ▸ Start a thread in cubarium     ‹ Fable high ›   planning a new system             │
 │   Send to Weekly progress check-in                it holds the unplanned list       │
 │   Keep talking here                                                                 │
 │                                                                                     │
 │ Enter start it · ← → preset: Opus high, Opus xhigh, Fable high, Fable xhigh         │
 │ ↑ ↓ choose · Ctrl+O ask again on Opus · Esc back to the list                        │
 └─────────────────────────────────────────────────────────────────────────────────────┘
```

Keys, all open to change once the user has used them:

- In the list: ↑ ↓ move, Enter opens a card, any typing starts a new card.
- In an agent's card: a digit picks an option while the input is empty; Enter sends and resolves;
  Alt+Enter sends and keeps the card open, and tells the agent a reply is wanted; Ctrl+J is a new line;
  Tab goes to the thread; Esc goes back to the list.
- In a card the user opened: Enter sends to the dispatcher, or takes the highlighted proposal; ← → change
  the preset; Ctrl+O asks again on Opus; Ctrl+D closes the card.
- Anywhere in the list: one key changes the view, one the sort, one the focused card's priority.

## Order of work

The user, 2026-12-08: "i wouldnt worry about making the work incremental. basically just do everything with
no intermediate requirement. so like if 1 is a temp fix, dont waste time on it. just lmk when everything
is done. 6 is the only piece that we should split out and do after."

So it is one build, with nothing temporary. The side panel is the only piece left for afterwards.

1. **RENAME.** The code takes the new words, with no change in behaviour.
2. **CORE** and **DISPATCH**, side by side.
3. **SCREEN** and **MOD**, side by side, with independent tests of CORE and DISPATCH.
4. Independent tests of SCREEN, a drive of the real tab, the README, and the report to the user.

Afterwards, on the user's go: the cut-over, then **SIDE PANEL**.

# Build contract

What every package builds against. Where it is silent, do the plain thing and say what you chose.

## Rules for every worker

- **Work only in this working copy**: `~/wryskware/corgi-inbox/.claude/worktrees/whistle`
  (branch `whistle`). The checkout above it, `~/wryskware/corgi-inbox`, is the live tool that
  about twenty agent threads call right now. Never write there.
- **Several workers share this folder.** Edit only the files your brief names. Never run a git command
  that changes the tree or the index (`commit`, `stash`, `checkout`, `restore`, `reset`, `clean`, `add`,
  `mv`, `rm`): the parent commits. Run only your own test files while others are working
  (`bun test src/NAME.test.ts`), and the whole suite once at the end.
- **Never touch the live state** (`~/.local/state/corgi-inbox`, `~/.local/state/whistle`). Every run by
  hand sets `WHISTLE_STATE` to a fresh folder under `.test-tmp/` in this working copy.
- **Never run a real `corgi` command that writes** (`message`, `tab new`, `pane send`, `pane keys`,
  `focus`, `pane wake`, `action`, and the like). Runs by hand use `test/fake-corgi` through
  `WHISTLE_CORGI_BIN`, or `WHISTLE_READONLY=1`. Reading the real Corgi (`corgi list --json`,
  `corgi watch --json`, `corgi launcher models`) is fine.
- **No tool call runs longer than 5 minutes** (wrap anything that could in `timeout 270`). Leave nothing
  running in the background, and do not wait or poll.
- **Tests** live beside the code as `NAME.test.ts`. Files named `*.indep.test.ts` belong to the
  independent test pass: do not edit their expectations to get green; report a disagreement instead.
- **Report** in under 400 words: what you built, the choices you made where this contract was silent and
  why, what you could not do, and the output of the checks you ran.

## Words

| Word | Meaning | In code |
| --- | --- | --- |
| card | one topic: a question, its back-and-forth, its end | `Card`, `src/cards.ts` (was `Item`, `items.ts`) |
| summary | the one-line model summary of a thread | `Summary`, `src/summaries.ts` (was `Card`, `cards.ts`) |
| thread | a live agent conversation Corgi knows | `Thread`, `src/threads.ts` |
| party | who is on the other end of a card: a thread or the dispatcher | `Card.party` |
| preset | a named agent, model and effort for a new thread | `Preset`, `src/presets.ts` |

The program is `whistle`. `corgi-inbox` stays as a second script that runs the same program.

## State folder

`WHISTLE_STATE`, else `CORGI_INBOX_STATE`, else `$XDG_STATE_HOME/whistle` (`~/.local/state/whistle`).

| Folder | Holds | Was |
| --- | --- | --- |
| `open/` | open cards, one JSON file each | `items/` |
| `resolved/` | resolved cards | `answered/` |
| `withdrawn/` | withdrawn cards | `withdrawn/` |
| `summaries/` | thread summaries | `cards/` |
| `outbox/` | a new thread's first prompt, 0600, removed once read | `outbox/` |
| `empty/` | the folder model calls run from | `empty/` |

- Every other setting reads `WHISTLE_X` first and `CORGI_INBOX_X` second: `CORGI_BIN` (the old
  `CORGI_INBOX_BIN`), `READONLY`, `MODEL`, `CLAUDE`, `SUMMARY_MODEL` (the old `CARD_MODEL`),
  `DISPATCH_MODEL` (the old `ROUTE_MODEL`). One helper in `src/paths.ts` does the lookup.
- **The live folder is never moved by itself.** `whistle migrate --from DIR` is the one command that
  brings `~/.local/state/corgi-inbox` across: it moves each file to its new folder, skips a name that is
  already there, leaves a symlink at the old path, and can be run twice without harm. Old item files
  load as cards (see "Old files").
- **The folder to move is always named.** On 2026-12-08 the first version took the live folder by
  default, and its argument check let `whistle migrate --help` through: a worker's test run moved the
  live state into its temporary folder and then deleted that folder. The state was restored from a copy
  30 minutes old plus one answered card rebuilt from its thread's transcript. `migrate` now has no
  default, and anything but `--from DIR` prints the usage and moves nothing.
- **A rule for every command:** one that moves or deletes state has no default target, and `--help`
  never does anything but print.

## The card

One JSON file per card, written whole to a temporary name and renamed, as `ItemStore` does today.

```ts
type Kind = "approval" | "chore" | "direction" | "look";
type Priority = "high" | "normal" | "low";

interface Message {
  at: string;                        // ISO time
  from: "owner" | "agent" | "dispatcher" | "note";
  text: string;
  // an agent's message may carry a new set of choices; the newest set is the one a digit picks from
  options?: CardOption[];
  pick?: { label: string; why: string } | null;
  pictures?: string[];
  // an owner's message that went to a thread
  wants_reply?: boolean;
  reached?: boolean;                 // whether Corgi took it
  sent_to?: string;                  // where it went, for the screen
  // a dispatcher's message
  model?: string; effort?: string;
  proposals?: StoredProposal[];      // what it offered; kept so a restart shows them again
}

interface Card {
  id: string;
  created: string;
  origin: "agent" | "owner";         // who opened it
  party: "thread" | "dispatcher";    // who is on the other end now
  from: Asker | null;                // the thread: who asked, or who it was handed to; null with the dispatcher
  kind: Kind | null;                 // null on a card the owner opened
  priority: Priority;
  priority_by: "agent" | "owner";    // an owner's tag is never changed by an agent
  question: string;                  // the first message, kept at the top level for old readers
  options: CardOption[];
  pick: { label: string; why: string } | null;
  blocks: string;
  pictures: string[];
  ships_unless: boolean;
  objected_at?: string;
  messages: Message[];               // everything after the question, oldest first
  turn: "owner" | "agent" | "dispatcher";   // whose move it is, on an open card
  resolved_at?: string;
  reopened_at?: string[];
  withdrawn_at?: string;
  // kept for old readers of resolved cards
  answer?: string; answered_at?: string; reached?: boolean; sent_to?: string;
}
```

**Old files.** A file with no `messages` is an old item: `origin "agent"`, `party "thread"`, `turn
"owner"`, `messages []`, `priority` high for an approval and normal otherwise, `priority_by "agent"`. A
resolved old item's `answer` shows as one owner message. Reading never rewrites a file.

**What changes a card** (each is one `CardStore` method, safe against another process doing the same,
with the claim-then-rename that `closeInto` and `update` use today):

| Call | Effect |
| --- | --- |
| `file(card)` | a new open card, `turn "owner"` |
| `say(id, text, {wantsReply, reached, sentTo, resolve})` | the owner's message. With `resolve` the card moves to `resolved/`; otherwise it stays open with `turn "agent"` |
| `reply(id, message, asker)` | the agent's message. A resolved card moves back to `open/` (`reopened_at` gains a time). `turn "owner"`. Refused when `asker` is not the card's thread (`sameAsker`), when the card is withdrawn, or when its party is the dispatcher |
| `note(id, text)` | a line from the program itself (`from "note"`), such as "the thread finished its turn without replying here". `turn "owner"` |
| `dispatcherSaid(id, message)` | the dispatcher's message, `turn "owner"` |
| `handTo(id, asker)` | an owner's card goes to a thread: `party "thread"`, `from` set |
| `reopen(id)` | a resolved card back to `open/`, `turn "owner"` |
| `resolve(id)` | an open card to `resolved/` with nothing sent |
| `retag(id, priority)` | the owner's tag, `priority_by "owner"` |
| `withdraw(id)` | as today |
| `expireShipped()` | as today |
| `resolved({sinceMs, limit})` | reads resolved cards, newest first, for the dispatcher and the screen |

**What a thread receives.** One function builds every message a card sends, so the label is the same
everywhere. The owner's words are never changed; the label line and the last line are added around them.

```
[whistle card 20261208-abcde] Answer to your question "QUESTION": OWNER'S WORDS
(Resolved, no reply needed. To come back on it: whistle reply 20261208-abcde "…")
```

- With a reply wanted the last line is `(Reply on the card, not here: whistle reply 20261208-abcde "…")`.
- A second or later message on a card leaves out the `Answer to your question "…":` part.
- An objection to a shipped card keeps today's `Objection to what you shipped for …` wording.
- An owner's card handed to a thread sends `[whistle card ID] OWNER'S WORDS` and the reply line.

## The command line

```
whistle                          the tab
whistle ask …                    as today, plus --priority low|normal|high (default normal)
whistle reply ID TEXT|--stdin    [--option "LABEL: line"]… [--pick LABEL --why "…"] [--picture PATH]…
whistle show ID [--json]         one card, open or closed, with its messages
whistle mine [--json]            this thread's cards: open ones, and whose turn each is
whistle withdraw ID
whistle presets [--init]         the presets in use and where the file is; --init writes the default file
whistle dispatch [--card ID] [--model M --effort E] TEXT    one dispatcher call, timed; sends nothing
whistle migrate --from DIR
whistle summary PROVIDER TRANSCRIPT | excerpt PROVIDER TRANSCRIPT    as `card` and `excerpt` today
whistle launch-new FILE          (used by new tabs)
```

- `--priority high` is refused without `--blocks`, except on an approval, which is always high.
- `reply` prints the card's id and whose turn it is. Its errors say what to do instead, as `ask`'s do.
- Who is calling comes from the environment, as `whoAsked` does today.

## Order and views (pure functions in `src/order.ts`)

- **What waits on the owner**: open cards with `turn "owner"` that are not ships-unless.
- **Group**: the card's thread (`from`), or "You asked" for cards whose party is the dispatcher.
- **Rank of a card**: priority (high, normal, low), then kind (approval, chore, direction, look, none),
  then the oldest `created`, then id.
- `groups(cards, sort)`: for the default sort `"thread"`, groups ordered by their best-ranked card, cards
  ranked within each. The other sorts are `"priority"`, `"kind"`, `"age"` (flat lists) and `"workspace"`
  (grouped by workspace, then thread).
- `nextCard(cards, currentGroup)`: the card to focus after an answer. The current group's best card,
  unless a high card elsewhere outranks it; with nothing left in the current group, the best card of the
  best group.
- `inView(card, view)`: `{all}`, `{workspace: id}` or `{thread: key}`.

## Presets and starting a thread (`src/presets.ts`, `src/send.ts`)

```ts
interface Preset { name: string; agent: "claude" | "codex"; model: string; effort: string }
interface PresetFile {
  presets: Preset[]; default: string;
  dispatcher: { model: string; effort: string };   // claude-sonnet-5-5, medium
  escalate: { model: string; effort: string };     // claude-opus-5-5, medium
}
```

- The file is `$XDG_CONFIG_HOME/whistle/presets.json`. Without it the built-in list is used: Opus high
  (the default), Opus xhigh, Fable high, Fable xhigh, on the newest ids `corgi launcher models claude
  --json` lists. A bad file is reported and the built-in list is used.
- Codex presets (Sol high, Astra high) join the built-in list only if `corgi agent codex --help` shows
  how to pass a model and an effort; say in the report what you found. (Seen on 2026-12-08: it has
  `-m, --model MODEL` and `-c, --config key=value`. The effort key is not confirmed.)
- `startNewThread(corgi, workspace, text, preset, options)` opens the tab as today. The outbox file now
  holds the agent, its arguments and the prompt; `launch-new` becomes `corgi agent AGENT FLAGS… PROMPT`.
  For Claude the flags are `--model ID --effort LEVEL`. No thread is ever started without a preset.
- Checked on 2026-12-08: `corgi agent claude --model claude-haiku-5-5 --effort low -p …` was answered by
  that model.

## The dispatcher (`src/dispatch.ts`)

```ts
type Proposal =
  | { kind: "forward"; thread: Thread; text: string; verbatim: boolean; reason: string }
  | { kind: "new_thread"; workspace: WorkspaceInfo; preset: Preset; text: string; verbatim: boolean; reason: string }
  | { kind: "reopen"; card: Card; text: string; verbatim: boolean; reason: string };

interface DispatchReply { say: string; proposals: Proposal[]; model: string; effort: string; ms: number }

interface DispatchContext {
  threads: Thread[]; summaries: Map<string, Summary | null>; workspaces: WorkspaceInfo[];
  presets: PresetFile; open: Card[]; resolved: Card[];   // resolved: the last 14 days, at most 60
}

dispatch(model, card, text, ctx, opts?: { model: string; effort: string; signal?: AbortSignal }): Promise<DispatchReply>
```

- **One call per owner message, with no saved session.** The call gets the context, the card's
  back-and-forth so far, and the new text.
- **It reads, and nothing else.** The tools are Read, Grep and Glob, over the workspaces' folders and the
  threads' transcripts. No Bash, no edits, no MCP, no settings, no hooks, as `claudeArgs` turns them off
  today. Runs under `setsid` with the session variables removed, as today.
- **It answers on the card when it can** (`say`), from the summaries, the cards and what it reads.
- **It offers at most three proposals, best first**, when the words belong somewhere else:
  - forward to a live thread;
  - start a thread, with the workspace and the preset it suggests and a few words of why;
  - reopen a resolved card, for a follow-up on something already answered.
- **`text` is exactly what would be sent.** It is the owner's own words unless the owner asked the
  dispatcher to write the message. `verbatim` is worked out in code by comparing it with the owner's
  messages, never taken from the model.
- **Nothing in a reply is trusted.** Threads, cards, workspaces and presets are named by short ids the
  prompt hands out (T1, C1, W1, P1), and anything else is dropped. Summaries, transcripts and cards are
  untrusted data inside fences, as the router's prompt has them today.
- **Nothing is sent by the dispatcher.** A proposal is carried out only by the owner's key in the tab.
- `whistle dispatch` prints the reply as JSON with the time it took.
- **Measured.** `whistle dispatch-eval` (or a script under `test/`) takes resolved cards from a state
  folder, writes for each a plain-words follow-up with one cheap model call, runs the dispatcher on it,
  and reports how often the first proposal names the right thread and the right card. It reads the live
  state through a copy: copy `~/.local/state/corgi-inbox/answered` into `.test-tmp/` first.

## The screen (`src/app.ts`, `src/tui/`)

The mock-up and the keys above are the target. Beyond them:

- The pattern stays: key handling is a state machine that returns effects (as `RouterBox` and
  `DecisionBox` do), drawing is a pure function of a view, and `App` runs the effects.
- **Nothing is sent, and no thread is started, without the owner's key.** A failed send keeps the text
  and is never sent again by itself. `DeliveryUnknown` says to read the thread first. These are today's
  rules and today's tests of them still hold.
- **Every text wraps and is never cut**: the question, options, messages, picture paths. An input grows
  with its text. A card taller than the screen scrolls inside itself, newest part showing.
- **Typing with no card open** goes to the line at the bottom and opens a card with the dispatcher.
  `@` and a few letters of a thread's title at the start address that thread directly: the matching
  threads show as you type, and the card's party is that thread from the start, with no model call.
- **Typing on a thread's line that has no card** opens a card to that thread, the same way.
- **A card whose turn is the agent's** stays under its thread, dimmer, as "waiting for its reply".
  When the thread ends its turn after the message reached it and no reply came, the card gets a note
  saying so, shows the thread's summary line, and comes back to the owner.
- **A thread that is gone**: the card says so, and its words go through the dispatcher's proposals.
- **Shipped without you** keeps today's rules (3 days, object with a key).
- **A thread's line** shows what is known of its model and effort (the preset, for threads Whistle
  started; the model named in a Claude transcript otherwise) and never a guess.
- Alt+Enter reaches a program as Escape then Enter. Ctrl+S does the same thing, for terminals that keep
  Alt+Enter for themselves.

## The mod (`~/wryskware/claude-mods`, branch `whistle`, `mods/whistle/`)

- Native tools `whistle_ask`, `whistle_reply`, `whistle_mine`, `whistle_withdraw` that run the `whistle`
  program (`WHISTLE_EXE`, else `whistle` on PATH) with the session's own environment, so who is asking is
  still taken from the environment. The rules for when to ask, what a ships-unless is, and when to reply
  are in the tools' descriptions.
- A message that carries `[whistle card ID]` and wants a reply is remembered for that turn. If the turn
  ends with no reply on that card (`whistle show ID --json`), the agent is told once, and the turn may
  then end.
- Nothing else: no status line, no model call, and it never answers for the agent.
