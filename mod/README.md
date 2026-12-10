# whistle

A Claude Code mod for Whistle, an inbox for agent threads. An agent files a question for the user
as a card, or a report of something the user should know, the user reads and answers it in a terminal
tab, and the card can hold a back-and-forth. This mod gives
Claude threads native tools for it, so no project needs a paragraph in its agent rules, and checks at
the end of a turn that a card which asked for a reply got one.

- **`whistle_ask`**: files a question as a card and answers its id. Its description carries the
  rules: a question for the user is filed, not asked in chat; the four kinds (look, direction,
  approval, chore); options written `"LABEL: what the user would see or get"`; the pick and its why;
  priority (high only with what it blocks, an approval always high); and the rule on when a look
  call may ship unless the user objects.
- **`whistle_report`**: files a report, a card with no question in it, and answers its id. Its
  description says when: the user reads the inbox, not each thread, so work the user waits on that is
  finished or has failed, a stop to wait on something long (a build, a training run) and what comes
  after it, and results worth a look (with pictures) are reported, once when it matters, not once per
  step. Priority is normal or low, and high when the user asked to hear at once or something the user
  relies on is broken. A question goes through `whistle_ask`.
- **Offering a new topic**: `whistle_ask` and `whistle_report` take `offer_topic`, `offer_doc` and
  `offer_brief`. Their descriptions say when: the agent's work turned up something that deserves its
  own topic and is not its to do now; it offers it, says why in the card, and never starts it itself.
  The doc is one the agent wrote for whoever picks the topic up. The user starts it with one key.
- **`whistle_reply`**: puts the agent's words on a card. A message beginning `[whistle card ID]`
  came from that card, and when its last line asks for a reply it is answered here, on that card. A
  follow-up on the same subject is a reply; a new subject is a new ask.
- **`whistle_mine`**: this thread's open cards and whose turn each is.
- **`whistle_withdraw`**: takes back a card that no longer matters.
- **`whistle_topic`**: read-only; prints the session's topic (or the one `id` names): its title,
  sessions, open cards and whose turn each is, and its last closed cards with the user's answers. Its
  description says when: the session was started on a topic that existed before it, or wants to see
  what the user already answered there.
- **The end-of-turn check**: when a card's message that wants a reply (its last line starts
  `(Reply on the card`) reaches the main conversation, the card is remembered. Once that turn has
  ended and the session is idle, the mod runs `whistle show ID --json`. If the card is still open and
  no agent message is newer than the user's last, the agent is told once, by a prompt from the mod:

  > Card ID still has no reply from you. The user's last message on it asked for one, and the user reads the
  > card, not this thread: reply with the whistle_reply tool on card ID. This reminder comes once.

  The card is then forgotten, so the next turn ends whatever happens. A card resolved or withdrawn
  meanwhile, an interrupted turn, and a `whistle` that cannot run say nothing.

Each tool runs the `whistle` program with the session's own environment (`CORGI_PANE`, the session
id), so who is asking is taken from the environment, as from the shell, and never typed by the
agent. The program's own errors come back as the tool's error. The mod adds no status line, pane or
notification and makes no model call. The command line and the tab work without it.

## Install

```
claude plugin marketplace add wryskware/corgi-whistle
claude plugin install whistle@corgi-whistle --scope user
```

The user scope gives every session the tools. For one session from a clone:
`claude --plugin-dir <clone>/mod`.

It needs the `whistle` program, which is the rest of this repository: on `PATH`, or named by
`WHISTLE_EXE` (its full path) in the environment Claude Code starts in. Without it the tools answer
with an error that says so.

## Tools

| Tool | Runs | Input |
| --- | --- | --- |
| `whistle_ask` | `whistle ask` | `kind`, `question`; `options` (at most 9), `pick`, `why`, `priority`, `blocks`, `pictures`, `ships_unless`, `offer_topic`, `offer_doc`, `offer_brief` |
| `whistle_report` | `whistle report --stdin` | `text` (sent on standard input); `priority`, `pictures`, `offer_topic`, `offer_doc`, `offer_brief` |
| `whistle_reply` | `whistle reply ID --stdin` | `id`, `text` (sent on standard input); `options`, `pick`, `why`, `pictures` |
| `whistle_mine` | `whistle mine` | none |
| `whistle_withdraw` | `whistle withdraw ID` | `id` |
| `whistle_topic` | `whistle topic [ID]` | `id` (optional; left out, the session's own topic) |

`whistle_ask`, `whistle_report` and `whistle_reply` are in the model's tool list from the start, so
their rules are read before the first question or report; the other three load through tool search. The tools are listed as
`mcp__whistle__<name>`.

## Develop

From the repository's root:

```
claude plugin validate mod
claude plugin test mod
```

The tests answer every `whistle` run with a fake; they never touch Whistle's state. To work on the mod
from a clone, add the clone as the marketplace instead of the GitHub one
(`claude plugin marketplace add <path to the clone>`); edits then reach a session on `/reload-plugins`.
