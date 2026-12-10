# Whistle

An inbox for the agents you run in [Corgi](https://github.com/tals/corgi).

With several coding agents working at once, each one stops now and then with a question for you, and
each asks it in its own tab. Whistle gives those questions one place. Agents file what they need as
**cards**, one terminal tab shows every open card as a single queue, and you answer there. The answer
goes back to the session that asked.

The queue is kept by **topic**, not by agent. A topic is one piece of work: it has a title, a history of
what was asked and decided, and the sessions that work on it. Sessions come and go and the topic stays,
so what you follow is the work, and not which thread happens to hold it.

![The queue, with one card open](docs/img/queue.png)

Corgis are herding dogs, and a whistle is how you call the pack. Whistle is a separate program that
drives Corgi through its command line. It is not part of Corgi and changes nothing in it.

## What it does

### Questions arrive as cards, and you answer them in place

An agent files a card when it needs you. A card says what kind of question it is (a look, a direction,
an approval, or a chore only your hands can do), gives the options with the agent's own pick and why,
and may say what it blocks and attach pictures.

The queue groups cards by topic, most pressing first. Enter on a card opens it in full. Press a digit to
pick an option, or type an answer, and Enter sends it and resolves the card. The next card opens.

### Reports tell you what you would otherwise miss

Not everything an agent has for you is a question. When work you are waiting on is done or has failed,
when it stops to wait on a long build, or when it has results worth a look, it files a **report**: a
card with its text and pictures and no options. Enter on an empty input closes it as seen, and nothing
is sent; type a few words instead and they go to the thread, as on any card.

### A card holds a conversation

Alt+Enter sends your words and keeps the card open, and the agent is told to reply on the card. Its
reply appears there, with a new set of options if it has one. One question stays on one card however many
turns it takes, and a resolved card opens again with its history if the agent comes back to it.
The card draws markdown in replies from the agent and the dispatcher. Your words appear as you typed them.

![A card with a back-and-forth on it](docs/img/conversation.png)

### Topics keep each piece of work together

Every card belongs to a topic. A thread's first card starts its topic, named after the thread, and what
the thread files later lands there. Enter on a topic opens its history, the cards that wait, the lead
session's last message and an input. Ctrl+N names a topic, and Ctrl+D closes one you are done with for
now: it leaves the list and comes back by itself when one of its sessions has something new for you, or
when you write to it.

![An open topic: what was decided, the cards that wait, the session's last message and the input](docs/img/topic.png)

**A topic outlives its sessions.** When every session on it is gone, it says no agent is on it and keeps
its input: Enter there, or on your answer to one of its cards, proposes a new thread on the topic, in the
folder and on the preset of the session before it, briefed by Whistle with no model call. The new thread
joins the topic, and the topic's open cards become its own.

![A topic no agent is on, continued: the proposal for a new thread on it, with the brief Whistle wrote](docs/img/continue.png)

**A new topic starts from a card.** When what you are reading turns up work of its own, `/new` in the
card or the open topic starts a new topic from it, briefed from it and linked back, after you confirm
it. An agent can offer one itself on a card it files, with a title and the doc it wrote for it; the card
shows the offer, and Ctrl+T starts it through the same confirm step.

![A report that offers a new topic: its title, the doc the agent wrote, and Ctrl+T to start it](docs/img/offer.png)

![The proposal for the topic a report offered: where it starts, on which preset, its title and the brief the new session gets](docs/img/new-topic.png)

In plain words works too: type in an agent's card, for example "start that as a new topic", and press
Ctrl+O. Nothing goes to the agent. Your words go to the dispatcher with that card in view, on a card of
yours (Esc goes back), and a new topic it proposes starts from that card, with Whistle's brief and the
dispatcher's title, after you confirm it.

![Asked in plain words with Ctrl+O in a report: your card about it, the dispatcher's answer, and its proposal for a new topic from that report](docs/img/ask-about.png)

**Wrong grouping can be repaired.** When work ends up on the wrong topic, `/merge NAME` folds one topic
into another: the first Enter says what will move, and Enter again does it. `/move NAME` in a card puts
just that card on another topic at once, and your answer still goes to the session that asked. Both also
work on the bottom line for the selected row.

![/merge typed on a thread's row: the first Enter says which topic it merges into and what goes there](docs/img/merge.png)

### One input for everything else

Typing on the bottom line asks the **dispatcher**: a small, read-only model call that is shown your
topics, your live threads with a summary of each, and your open and recent cards. It answers when it can.
When your words belong somewhere, it proposes where: send them to a topic, start a thread on a topic no
agent is on, start a new topic with a title it gives, start a new thread, or reopen a card you already
answered. Enter takes the highlighted proposal. Nothing is sent, and no thread is started,
without your key. While it works, the card shows what its model is doing (thinking, reading a file,
searching, writing the answer), how long it has taken, and the model it runs on.

![The dispatcher answering, then proposing a new thread](docs/img/dispatcher.png)

To skip the dispatcher, start with `@` and a few letters of a topic's title. That opens the topic with your
words in its input, with no model call, and nothing is sent until Enter there. Typing on a session's row in
the list does the same for its topic.

### Commands

With no card open, type `/` to see the commands. Use ↑ and ↓ to choose, Tab to complete, and Enter
to run. For example, `/new Fable xhigh fix the parser` opens a proposal you can review before
starting the thread. `/seen` closes reports in your current view, `/reopen` undoes the last close,
and `/help` lists every command and key. Use `//text` on the bottom line to ask the dispatcher about
literal `/text`.

In a card or an open topic, `/new`, `/merge` and `/move` are Whistle's own, as
[Topics](#topics-keep-each-piece-of-work-together) describes. Other slash text there goes to the agent
as typed.

![The command menu above the input](docs/img/commands.png)

### Pictures go with your words

Press Ctrl+V with a screenshot on the clipboard and it is attached to what you are writing, in any
input. Whistle keeps its own copy, shows it above the input, lets the dispatcher look at it, and gives
its path to whichever thread your words go to. Backspace in an empty input takes the newest one off
again. (Ctrl+V reads the clipboard with `wl-paste`, so it needs Wayland for now; an image pasted with
your terminal's own paste key is attached the same way.) To copy text out of Whistle, drag over it with the
mouse: it is copied when you let go, and a double click copies one word.

### New threads name their model

A new thread is started on a **preset**: an agent, a model and an effort, such as "Opus high" or
"Fable xhigh". The dispatcher suggests one, ← and → change it, and the proposal shows exactly what will
run and what the thread will be told. There is no "default" launch. The presets are a small JSON file
you can edit.

### Sort, filter and tag

Ctrl+R changes the sort: by topic, priority, kind, age or workspace. Ctrl+F narrows the view to one
workspace or one topic. Ctrl+P changes a card's priority, and your tag sticks.

Ctrl+G opens the first card that waits on you, from anywhere, and the next one after it when pressed
again. A card that comes in while the list sits untouched for three seconds opens by itself
(`WHISTLE_POP=off` turns that off).

![The list, sorted by priority](docs/img/list.png)

### What does not need you stays out of the way

- **Shipped without you**: for a small taste call that one revert undoes, an agent may go ahead with its
  pick and file the card as "ships unless you object". These wait on nobody and sit in a fold. Enter on
  one objects.
- **Threads that wait but filed no card** get a line with a one-sentence summary of their last message.
  Enter or a click opens its topic, with the thread's last message in full when it can be read.
  Tab goes to the thread, including when it has a prompt for you.
- **Working and idle threads** are folded to a count. Ctrl+P on a thread's row pins it: a pinned thread
  keeps a row of its own above the folds, so you can write to it any time.
- **Words you sent stay in sight.** After Enter sends your words and closes the card, the thread stays in
  the list as "you sent", with a spinner and how long it has been working on them, until it is done.
  A card kept open shows the same live state. When you start a topic or thread and Corgi names its pane,
  it stays in the list as "you started".

## Install

Whistle needs Linux, [Bun](https://bun.sh) 1.4.5 or later, Corgi with `corgi` on your PATH, and Claude
Code's `claude` for the model calls (the dispatcher and the thread summaries).

```sh
git clone https://github.com/wryskware/corgi-whistle
ln -s "$PWD/corgi-whistle/whistle" ~/.local/bin/whistle
```

Open it in a Corgi tab, from any Corgi pane:

```sh
corgi tab new --name Whistle --command "$(command -v whistle)"
```

There is nothing to build and no service to run. The tab is the program.

## Teach your agents

**Claude Code** threads get native tools from the mod in [`mod/`](mod): `whistle_ask`, `whistle_report`,
`whistle_reply`, `whistle_mine` and `whistle_withdraw`, and `whistle_topic`, which prints the thread's topic
(its sessions, open cards and your recent answers) to a thread started on it. The rules for when to ask, report and reply are
in the tools' descriptions, so no project needs them in its agent rules, and the mod reminds a thread
once if it ends a turn without the reply a card asked for.

```sh
claude plugin marketplace add wryskware/corgi-whistle
claude plugin install whistle@corgi-whistle --scope user
```

### Codex

Register Whistle as a stdio MCP server:

```sh
codex mcp add whistle -- whistle mcp
```

In `~/.codex/config.toml`, add `env_vars` to the table that command created. The complete entry is
below. Codex filters the server environment. Forwarding these names lets each thread supply its own
Corgi pane, socket, session identity and Whistle settings when it starts.

```toml
[mcp_servers.whistle]
command = "whistle"
args = ["mcp"]
env_vars = [
  "CORGI_PANE", "CORGI_SOCKET", "CORGI_BIN",
  "CODEX_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "GEMINI_SESSION_ID",
  "XDG_STATE_HOME", "WHISTLE_STATE", "WHISTLE_CORGI_BIN",
]
```

For the one-time reply reminder, merge these entries into the event arrays under `hooks` in
`~/.codex/hooks.json`. Open `/hooks` in Codex to review and trust the two commands.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "whistle hook prompt --agent codex" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "whistle hook stop --agent codex" }] }
    ]
  }
}
```

### Google Antigravity CLI

Register the same tools in `~/.gemini/config/mcp_config.json` with:

```sh
agy mcp add whistle whistle mcp
```

The stdio server inherits the environment of the thread that starts it. For the reply reminder, add
the `Whistle` group alongside existing groups in `~/.gemini/config/hooks.json`:

```json
{
  "Whistle": {
    "enabled": true,
    "PreInvocation": [{ "type": "command", "command": "whistle hook prompt --agent antigravity" }],
    "Stop": [{ "type": "command", "command": "whistle hook stop --agent antigravity" }]
  }
}
```

### Other agents

**Any other agent with a shell** (Pi, OpenCode and the rest) uses the command line. Put this in
the project's agent rules:

```
A question for the user is filed as a card with `whistle ask` (`whistle ask --help` lists the fields),
not asked in chat. The user reads the inbox, not each thread: when work the user waits on is finished
or has failed, when you stop to wait on something long, or when there are results worth a look, file
one `whistle report "…"` (`whistle report --help`), not one per step. When the user's answer on a card
asks for a reply, reply on the card with `whistle reply ID "…"`, not in the thread.
`whistle withdraw ID` takes a card back once it no longer matters.
```

What an agent runs:

```sh
whistle ask --kind look --question "Which illustration should the empty cart show?" \
  --option "A: a line drawing of an empty basket" \
  --option "B: the shop's corgi asleep in a shipping box" \
  --pick B --why "it matches the mascot on the home page" \
  --blocks "the empty-cart page" --picture /work/storefront/mockups/empty-cart-corgi.png
whistle report "The checkout tests pass again; the fix is on branch cart-fix." \
  --picture /work/storefront/shots/checkout.png
```

Your answer arrives in the agent's thread as an ordinary message that names the card:

```
[whistle card 20261209-k3m7x] Answer to your question "Which illustration should the empty cart show?": B: the shop's corgi asleep in a shipping box
(Resolved, no reply needed. To come back on it: whistle reply 20261209-k3m7x "…")
```

Who is asking is taken from the agent's environment (its Corgi pane), never typed.

## What you can rely on

- **Your key sends.** No message leaves and no thread starts until you press Enter on it. A new card
  arriving never takes a key meant for the card you are reading: it opens by itself only when the list
  sits untouched, and for a second after, keys are dropped so one meant for the list cannot answer it.
- **Your words go as typed**, byte for byte. A label line and a closing line are added around them and
  nothing is rewritten. When a proposal would send the dispatcher's wording and not yours, it shows the
  whole text and asks for a second Enter.
- **The dispatcher cannot act.** It has Read, Grep and Glob over your threads' folders and nothing else:
  no shell, no edits, no web. Every target it names is a short id that Whistle handed out and checks
  again when you press Enter.
- **The state is plain files.** Each card is one JSON file under `~/.local/state/whistle`, written whole
  and renamed, so a card is never half-written. There is no database and no daemon.
- **Model calls are few.** One call when you type to the dispatcher (Sonnet at medium effort, usually
  under ten seconds), and one small call (Haiku) when a thread starts waiting, to summarise it. The
  models can be changed, and `WHISTLE_MODEL=fake` runs the tab with none.

## Status

Whistle is new. It grew out of a smaller tool, corgi-inbox, and the `corgi-inbox` command still runs it.

- It is developed and tested on Linux. macOS is untried.
- Claude Code threads are the well-worn path. Codex and Google Antigravity (`agy`) threads get the
  same tools through `whistle mcp` and the reply reminder through their own hooks, and both have
  built-in presets and transcript summaries. These are tested against a fake Corgi and have had
  little real use yet.
- Corgi has no plugin system today, so Whistle cannot put a row or a badge in Corgi's side panel. It
  runs as an ordinary tab and reaches Corgi through Corgi's own commands (`corgi watch`, `corgi list`,
  `corgi message`, `corgi tab new`, `corgi focus`).

## More

- [docs/reference.md](docs/reference.md): every command, key and setting, what a thread receives, how
  the dispatcher is fenced in, the presets file and the state folder.
- [docs/design/](docs/design/): the plans this was built from.
- `bun install`, then `bun test` and `bun run check`, run the tests and the type check. They use a fake
  `corgi` and a fake model.
- `claude plugin validate mod` and `claude plugin test mod` check the mod.
- `bun docs/shots.ts` redraws the pictures on this page from a made-up project (it needs
  `rsvg-convert`).

## Licence

MIT. See [LICENSE](LICENSE).
