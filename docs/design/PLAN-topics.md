# Plan: topics (started 2026-12-09)

A working plan, filled in as the user decides each point. It is not a spec: where it is silent, do the
plain thing and say what you chose. `PLAN-redesign.md` is the plan this builds on.

## Where this comes from

The user, 2026-12-09: "claude code with individual agent threads is not really a good model for agentic
workflows anymore. the only bottleneck really is my attention. this tool is an attempt to change the top
level interface that i use to interact with the agents. i think a good model would almost be like old
school forum threads, or even like github issue threads, with the ai-enabled dispatcher/inbox frontend.
so like the right abstraction layer isnt at the agent level, its actually at the topic / issue level."

Two requests came with it:

1. "clicking / enter opens a card (ie topic thread) instead of going to the thread. actually going to the
   thread is like a lower level tool that in a perfect world I never or rarely have to do." Built the same
   day (ENTER-OPENS): Enter and click on a thread's row open its card, Tab goes to the pane.
2. "cards become more abstract 'topic threads' instead of simply as windows presenting a single agent's
   output." This plan.

## The model

A **topic** is what lasts: a title, a history, and the agent sessions working on it. A session is how a
topic gets worked on, and it can end, be replaced or be joined by another without the topic changing.

- A topic holds **cards**: questions and reports, each answered and closed on its own, as today.
- The queue groups cards by topic, where it grouped them by agent thread.
- Opening a topic shows its history and its open cards, and what you write there goes to the session
  working on it.
- Today's behaviour is the case of one session per topic. Nothing has to change in one step.

## Decided by the user

- **Two levels** (2026-12-09, card 20261209-sb4hf: "A: two levels"). A topic is a container; each question
  inside it is still answered and closed on its own. The other choice, one card that is the whole topic as
  a single long conversation, was turned down: in the first round 22 of 57 questions came from one thread,
  and in one conversation they would interleave, and the count of what is open and what closed today
  would go.
- **An open topic reads in the order things happened** (2026-12-09, card 20261209-qarkx: "B could be
  interesting but A is probably the safer choice", with the reason that upward stacking suits inboxes and
  logs where each item stands alone, "but once the content is a conversation, where each message depends
  on the one before it, reading order wins and it has to flow the way the text does"). Earlier items
  folded at the top, then the history, then the cards that wait, the session's last message, and the
  input at the bottom. The mock-up is `docs/design/mock/topic-a-thread-order.png`.
- **A new topic can be started from a card** (2026-12-09, card 20261209-btuve): "can we spawn new
  topics/threads easily from existing topics? like if im in a card, could i type /<some command> or just
  ask it to make a new topic. use case is: just had a card report back to me and was like 'that sounds
  like another design discussion ill leave for you, but i wrote it in a doc for the new thread'. would be
  really cool if now i could say 'start that as a new topic'". Package 4, SPAWN, below.
- **An agent may offer a new topic on its own card** (2026-12-09, the same card, answer B): "an agent can
  offer a new topic on its card (a title, and the doc it wrote as the brief). The card shows the offer and
  one key starts it, with the same confirm step". Package 5, OFFER, below.
- **A standalone version that does not need Corgi is a later ticket** (2026-12-09: "i wonder if we even
  really need corgi or could host a standalone version at some point like as its own harness essentially.
  this would be a later ticket though").

## Called by the planner; the user can veto

- **Topics make themselves.** Nobody has to open a topic by hand. A session's first card or report makes
  one, and so does a thread the dispatcher starts for you. A live session with no topic yet is shown as a
  topic anyway (its title is the thread's), and gets a file of its own the first time something is
  written: a card filed from it, words you send it, a rename.
- **A session belongs to one topic at a time.** What it files lands there without the agent naming it.
  Moving a session or a card to another topic, and merging two topics, take your key; the dispatcher may
  propose them.
- **The title follows the thread until you name it.** While nobody has named it, a topic's title is its
  lead session's own title, as a thread's header shows today, and the file keeps the last one seen, so
  the title outlives the session. A title you typed is never changed by an agent or by the program. What
  the topic is about (the thread's summary) shows under the title when the topic is open.
- **The history is not stored twice.** A topic's timeline is read from its cards (filed, answered,
  replied, resolved) and from when its sessions joined and left. There is no separate log to keep in step.
- **A filing never fails or waits because of topics.** If the topic cannot be found or made, the card is
  filed without one and is placed by who asked, as cards filed before topics are.
- **A topic outlives its sessions.** When every session of a topic is gone, the topic stays, and says no
  agent is on it. Writing to it, or answering one of its cards, offers to start a new thread on it: same
  folder, the preset of the session before it (← → change it), and a brief put together from the topic.
  No model call is needed for that offer. The new session reads the rest with `whistle topic`.
- **Agents learn nothing new to file.** `ask`, `report`, `reply` and the messages a thread receives stay
  as they are. One read-only command is added, `whistle topic`, with a native tool beside it: it prints
  the caller's topic (title, sessions, open cards, the recent history with your answers).
- **Words go to one named session.** An answer goes to the session that asked. Other words go to the
  topic's lead: the live session that filed or was written to last. The recipient is on screen before
  Enter. One session per topic is built first; a second session is for a handoff (the old one ends, the
  new one starts), and two sessions side by side on one topic wait until that has been lived with.
- **A session is named by its provider and session id; the Corgi pane is one way to reach it.** Nothing in
  a topic's file needs a pane to make sense. This is what lets a session that Whistle runs itself, with no
  Corgi, be added later without touching topics.
- **Closing a topic** takes it off the list and keeps it on disk. It opens again when one of its sessions
  files, or when you or the dispatcher reopen it. It cannot be closed while a live session waits on an
  answer in it, as a card cannot. A closed topic never hides an open card: the store can close a topic
  from package 1 on, but the list shows every open card, and what closing hides (its idle sessions, its
  sent traces) is built with the topic view, where the key for it is.

## The topic file

`topics/<id>.json` under the state folder, written whole to a temporary name and renamed, 0600. Ids are
made as card ids are.

```
id, created
title, title_by: "auto" | "owner"
closed_at?                      when closed; cleared on reopening, with the time kept in reopened_at[]
sessions: [                     oldest first
  { provider, session, pane, headless, workspace, cwd, title,   the same fields as a card's asker
    joined, left?,              ISO times; no `left` while it is on the topic
    preset? }                   { name, agent, model, effort } when Whistle started it
]
```

- A card gets `topic: <id>` when it is filed. A card without one is placed by who asked: the topic that
  has a session matching the card's asker (`sameAsker`), else a topic made up on the spot for that asker,
  with no file.
- Every change in `topics/` (make, join, leave, rename, close, reopen) is made under one short lock: an
  exclusive create of `topics/.lock`, removed afterwards; a lock older than 10 seconds is taken as dead.
  Readers take no lock. This is what stops two filings from one session making two topics.
- Nothing in `topics/` is moved or deleted by any command.

## The screen (the open topic is agreed: order A; the list is the planner's)

The list, by topic. A topic's line shows its title, who is on it and what that session is doing.

```
 Whistle   view: everything   sort: by topic                              4 open · 1 high · oldest 2h
─────────────────────────────────────────────────────────────────────────────────────────────────────
 Checkout rounding                                              Opus high · waiting 4m · 2 cards
   HIGH  approval   Merge the rounding fix to main?                                            12m
         look       Which illustration should the empty cart show?                              2h
 Empty-cart page                                                no agent on it · 1 card
         direction  Keep the old illustration until the home page is redone?                    1d
 Search index rebuild                                           Codex Sol high · working 6m
   you sent  "use the nightly snapshot, not the live table"
```

A topic, opened with Enter on its line. Newest at the bottom, the input under it.

```
 ┌───────────────────────────────────────────────────────────────────────────────────────────────────┐
 │ Checkout rounding                                                        Opus high · waiting 4m   │
 │ Fix the failing checkout tests                                                                    │
 │                                                                                                   │
 │ ▸ 9 earlier                                                                                       │
 │ ✓ report     The checkout tests pass again; the fix is on branch cart-fix.                   1h   │
 │ ✓ direction  Round per line or once at the end?   you: once at the end                      50m   │
 │   Opus high joined · the session before it ended                                            40m   │
 │ ● approval   Merge the rounding fix to main?                                    HIGH · yours 12m  │
 │ ● look       Which illustration should the empty cart show?                            yours 2h   │
 │                                                                                                   │
 │ its last message · 4m ago                                                                         │
 │ Both fixes are on cart-fix and the suite is green. Two things wait on you, both filed above.      │
 │                                                                                                   │
 │ > write to this topic (goes to Opus high)                                                         │
 └───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Enter on a line of the history opens that card; Tab goes to the session's pane.

### The open topic, in full (package 2, TOPIC-VIEW)

- **What opens it.** Enter or a click on a topic's header line, and on every row that stands for a
  session and not for a card: a waiting session that filed no card, a "you sent" line, a pinned row, a row
  of the working and idle folds. A card's own row still opens the card. A session with no topic file opens
  the same view, with no history yet. This view replaces the new card to a thread that ENTER-OPENS drew.
- **The head.** The title, bold; to its right the lead session's model and effort and its state, as its
  row shows them; "2 sessions" and the lead's state when two are live; "no agent on it" when none is.
  Under it, what the topic is about (the lead's summary), dim.
- **The history**, oldest first: every closed card of the topic, and each session's joining and leaving
  from the second session on. A resolved card is one line: a tick, its kind, its question (a report's
  first line), your answer's first words after "you:", its age. A withdrawn card says so. Only the last
  five show; the rest are behind one "N earlier" line at the top, which Enter or a click opens.
  Enter or a click on a history line opens it where it sits, with all its text and its back-and-forth,
  and again closes it. A closed card is read here, never changed.
- **The cards that wait**, after the history: one line each, a dot, the kind, the question, then HIGH when
  it is, whose turn it is ("yours", or the session's live state when it is the agent's) and the age.
  Enter or a click opens the card, as from the list; Esc from that card comes back to the topic.
  A shipped pick of the topic is listed there, dim, with what was picked; Enter on it objects, as in its
  fold.
- **The session's last message**, as ENTER-OPENS draws it: the label with the age (none while it works),
  the text with its markdown, "reading" until the first read ends, the plain line when it cannot be read,
  and the line that says a session is stopped at a prompt of its own and that Tab goes there.
- **The input**, at the bottom: "write to this topic (goes to NAME)". Enter sends and closes, Alt+Enter or
  Ctrl+S sends and keeps the new card open with a reply wanted, exactly as a new card to a thread does
  today, and the card that is filed carries the topic. With no live session there is no input, and a line
  says no agent is on the topic (starting one comes with CONTINUE).
- **Keys.** Typing goes to the input. ↑ and ↓ move over the lines when the input is empty; the line first
  selected is the most pressing card that waits on you, when there is one. Enter with an empty input acts
  on the selected line. Tab goes to the lead session's pane. Esc goes back to the list and keeps what was
  typed; with nothing typed it leaves nothing behind. PgUp, PgDn and the wheel scroll; the view opens
  scrolled to its end, the input in sight.
- **History is read when the topic opens** and again with the 15-second reload while it is open, never
  per frame. Cards filed before topics are in a topic's history when who asked is one of its sessions.
- **The cards that wait stay in sight** (the planner's, found on the first real drawing). A last message
  too long for the screen would push the history and the waiting cards off the top, the selected card
  among them. While cards wait in the topic, such a message shows only its end, under a line that says
  how many lines are above; PgUp, the wheel or a click on that line shows it whole. With no card
  waiting the message is not cut: its end and the input are what you came for.
- **One stop per session in the list.** A header above a row that stands for the same session (its last
  message, what you sent) is not a stop of its own for the arrow keys; a click on it opens the topic.
  The header of a topic with no live session is a stop: nothing else stands for it.
- **Words left in a topic's input** are kept for the run, and the session's header in the list says
  "words not sent" until they are sent or cleared.
- **The topic takes the whole list area** while it is open, and so does a card opened from it; the bottom
  line is not shown under an open topic, whose own input is the place to type.

### Naming and closing (package 3, TOPIC-CLOSE)

- **Ctrl+N names the topic.** The title becomes an input holding the current title; Enter keeps it, Esc
  leaves it as it was. A title you typed is yours from then on. Naming a session's topic that has no file
  yet makes the file.
- **Ctrl+D closes the topic**, from its header line and from inside it: you are done with it for now.
  It is refused, with the reason on the status line, while a live session waits on an answer in it.
  A closed topic's lines leave the list: its header when no card of it is open, its waiting session's
  line, its "you sent" line, its pinned row, and its rows and counts in the folds. An open card always
  shows.
- **A closed topic comes back by itself** when one of its sessions files a card or a report, when you
  write to it, and when one of its sessions comes to wait on you after the close (its state changed
  later than `closed_at`). The dispatcher may reopen one too.
  This is also how a waiting session that filed nothing is dismissed without going to its pane: before
  ENTER-OPENS, going there marked it read; now Ctrl+D on it closes its topic until it has something new.
- **Where it applies.** Ctrl+N and Ctrl+D act on a topic's header line, on every row that stands for a
  session and not for a card, and inside the open topic while its input is empty. On a card's own row
  and in an open card Ctrl+D keeps its meaning (close the card). Inside the topic, Ctrl+D with words
  typed closes nothing and says to send or clear them first.
- **A closed topic is not a deleted one.** Its file, its cards and its history stay. `/reopen` undoes
  the last close, a topic's included.

### A new topic from a card (package 4, SPAWN)

- **`/new [PRESET] [WORDS]` works inside a card and inside an open topic**, where it means "start this as
  a new topic". On the bottom line it stays what it is: a new thread from your words alone. Inside a card
  only Whistle's own command names are taken: any other `/word` goes to the agent as typed, and `//new`
  sends a literal `/new`.
- **What it starts from.** In a card: that card. In an open topic: the lead session's last message, which
  is what you were reading. Your words are optional.
- **You confirm it** as `/new` is confirmed today: the proposal shows on a new card of yours (never on
  the agent's card, which is not changed), ← → change the preset, Enter starts it; Esc goes back to the
  card or topic you came from and leaves the proposal under "You asked" until you take or close it. It
  starts in the source's workspace and folder. Nothing is sent to the source's agent, the source card is
  not closed, and after the start you are back on it.
- **The brief** is written by Whistle, not by a model: that this is a new topic started by the user, the
  topic and session it came from (title, provider and session id, folder), the user's words when there
  are any, and the source's text in full (a card: its question or report and its back-and-forth, with the
  paths of its pictures), so a doc the agent named is in the brief.
- **The new topic exists from the start.** Its file is made in the new pane as it starts (`launch-new`
  knows its pane; the launch file carries the title and where it came from), with the pane as its
  session (the session id completes it at the first sight, as for any session), titled from your words'
  first line, else the source card's first line; the title is automatic, so the session's own title takes
  over when it has one, and Ctrl+N makes it yours.
- **The two are linked, and the link is stored once**: the new topic's file says where it came from
  (`from: { topic, card? }`). The new topic's history opens with "started from TITLE"; the old topic's
  history shows "started a topic: TITLE" at that time, found by reading the files. Enter on either line
  opens the other topic.
- **Plain words** ("start that as a new topic") come with DISPATCH-TOPICS: Ctrl+O in a thread's card asks
  the dispatcher with that card in view, and a new topic is one of the things it proposes.

### An agent offers a new topic (package 5, OFFER)

- **What an agent files.** With a question or a report it may offer a new topic: a title, and what the
  new session should start from, which is the doc it wrote, a few words, or both. On the command line
  `--offer-topic TITLE`, `--offer-doc /ABS/PATH` and `--offer-brief WORDS` on `whistle ask` and `whistle
  report`; the native tool and `whistle mcp` take the same three fields (`offer_topic`, `offer_doc`,
  `offer_brief`). Two fields and not one "path or words": nothing has to guess which it is. The doc's path
  is checked as a picture's path is at filing, and Whistle never opens the file. A doc or a brief with no
  title is an error the agent is told about, as any bad flag is. The card stores them
  (`offer: { title, doc?, brief? }`); a card with no offer has no such field; an older tab that rewrites
  the card may drop it, and then the card is simply a card.
- **When an agent should.** Its tool text says: when your work turns up something that deserves its own
  topic and is not yours to do now, offer it and say why in the card; never start it yourself.
- **What you see.** Under the card's text, one line: that it offers a new topic, the title, and the doc
  or the brief. The card's row in the list carries a short mark. The hint names the key that takes it:
  **Ctrl+T**. `/new` typed in a card with an offer takes it too, your words going with it.
- **Taking it is SPAWN's confirm step**, with the offer's title as the new topic's title (still automatic:
  the new session's own title takes over, and Ctrl+N makes it yours): the proposal on a card of yours,
  ← → change the preset, Enter starts it, Esc goes back and leaves the proposal.
- **The new session's brief** is SPAWN's, with the offer after your words and before the card's text:
  that the session which filed the card offered this as a topic, its title, the doc named as the one to
  read first, and its words as written.
- **An offer does nothing by itself.** Nothing starts until Enter on the proposal. One offer starts one
  topic: once started, the card says so in place of the offer ("started as TITLE", stored on the card's
  offer), Ctrl+T says it was started already, and a second proposal for it starts nothing. The card is
  answered, marked seen or closed as any card, taken or not; only `/seen`, which closes many at once,
  leaves a report whose offer you have not taken, and says how many it left.
- The title, the doc's path and the brief are the agent's text: drawn through the same cleaning as the
  rest of the card, and passed to the new session as data in the brief, never as a command line.

### The words, and the end of the new card to a thread (package 6, TOPIC-WORDS)

- **Words.** The sort "by thread" is "by topic"; the view "this thread" is "this topic"; `@name` matches
  topic titles; the bottom line says "send to a topic (@name)"; `/filter` and the help say "topic".
- **The new card to a thread goes away.** After package 2 it is still what typing on a session's row and
  `@name` on the bottom line open. Both open the topic with the words in its input, the rows of unsent
  new cards leave the list (the header's "words not sent" stands for them), and the code that drew that
  card is removed.

### A topic with no agent on it (package 7: CONTINUE and TOPIC-CMD)

- **The input stays.** A topic whose sessions are all gone keeps its input, and says no agent is on it.
  Words kept there while the session was alive are still in it. Enter proposes a new thread on the topic,
  with no model call: a card of yours with one proposal, as `/new` in a topic makes (← → change the
  preset, Enter starts it, Esc goes back to the topic and leaves the proposal). It starts in the folder
  and workspace of the session before it, on that session's preset when Whistle knows it, else the
  default.
- **Answering a card whose session is gone** does the same on that card: Enter with your answer puts one
  proposal on it, "start a thread on TOPIC", with no model call. Ctrl+O there still asks the dispatcher,
  which can send the answer to another live session as today. The answered card is closed by the start,
  with a note, as a card whose answer started a thread is today.
- **The brief** is Whistle's, not a model's: that the user is continuing a topic whose session is gone;
  the topic's title and id and what it was about; the folder; the sessions before it; your words (and,
  for an answer, the card in full); the topic's other open cards, one line each; and that `whistle topic`
  prints the rest.
- **The new session joins the topic** instead of making one: the launch file names the topic to join, and
  the new pane adds itself to that topic's file before it becomes the agent (as SPAWN makes a new file).
  Sessions of the topic that are gone are marked as having left. A pane number that an older session of
  another topic once had must not stop this, or pull that session in. The agent starts all the same if
  the file cannot be written.
- **The topic's open cards become the new session's.** When the tab sees a live session on a topic that
  still has open cards from a session that is gone, those cards are handed to it (as a card sent on to
  another thread is today), so your answers reach it and it may reply on them. Nothing is handed while
  the sessions are not known yet.
- **`whistle topic [ID]`** (TOPIC-CMD), read-only, with a native tool and an entry in `whistle mcp`: it
  prints a topic, the caller's own by default: title, id, whether it is closed, its sessions, its open
  cards (id, kind, first line, whose turn), the topic it was started from, and its recent history: the
  last closed cards with the user's answers. `--json` gives the same as data. It writes nothing and takes
  no lock. A session on no topic yet is told so.

### The dispatcher proposes in topics (package 8, DISPATCH-TOPICS)

- **What the dispatcher is shown.** Beside the threads it gets the topics: each with its title, whether
  it is closed, what it is about, how many cards it has open, and its live sessions (none when no agent is
  on it). A card names its topic. Titles and summaries are untrusted text, inside the data fence as the
  rest is.
- **What it may propose**, each still doing nothing until your key:
  - **send to a topic**: the words go to the topic's lead session. A send to a live thread, as today, is
    shown under its topic's title.
  - **start a thread on a topic** that has no agent on it: package 7's start, with the dispatcher's choice
    of preset.
  - **a new topic with a title**: a new thread that starts as a topic of that title (the new pane makes
    the file, as SPAWN does). The dispatcher gives the title; the folder, workspace and preset as for a new
    thread today.
  - **reopen** a card, as today.
- **Plain words in a card.** Ctrl+O in an agent's card asks the dispatcher with what you typed, and that
  card as what the words are about; nothing goes to the card's agent and the card is not answered. So
  "start that as a new topic" on a report gets a proposal for a new topic from that card: the title is the
  dispatcher's, and the brief is Whistle's own (SPAWN's, the card in full, with your words), not the
  model's. The proposals show on a card of yours, with Esc back to the card you came from. A card that
  carries an agent's offer is named to the dispatcher with the offer, and taking a new topic for it marks
  the offer started, as Ctrl+T does.
- **Not in this package**: moving a card or a session to another topic, and merging two topics. They need
  store operations and screens of their own, and are a later ticket.
- **The rules that stay**: the dispatcher never writes to the topic files or the cards; it reads, and
  proposes. Everything it is shown from agents and models is data. A proposal that names a topic which is
  gone, closed since, or has changed its sessions is checked again at your key, and says so if it no longer
  holds. The fake model in the tests is taught the new kinds; the real prompt is checked once by hand on a
  made-up state before it reaches main.

### Merge and move (package 9, MERGE-MOVE)

Chosen by the user on 2026-12-10 as the next ticket. It repairs wrong grouping: a thread started by hand for
work that belongs to a topic that already exists, or a card filed on the wrong topic.

**Merge.** `/merge NAME` folds the topic it is given in (the source) into the topic NAME names (the target).

- The source's sessions go to the target, each with its own `joined`, `left` and `preset`; the target's list
  stays in order of `joined`. A live session of the source is now a session of the target: what it files
  next lands there, and the target's lead is chosen as for any topic with several sessions.
- The source's cards, open and closed, show on the target, and count with it, everywhere a card's topic is
  read: the list, the open topic and its history, `whistle topic`, the dispatcher's context, a filing, a
  hand-over. **No card file is rewritten.** A card whose `topic` names a merged topic is resolved when read.
- The source's file stays, as a closed link: `merged_into: <target id>`, `merged_at`, and `closed_at`. It
  keeps its own session list as a record. It is never listed, never reopened and never matched by a filing
  again; anything that asks for it by id gets the target (through a chain of merges, with a bound on hops).
- The target's file records it: `merged: [{ id, title, at }]`, flat, so a topic merged into the source
  earlier is carried along. This list is also how a card's `topic` is resolved from the list of topics
  alone. The open target shows one line at `at`: the merged topic's title, and that it was merged in.
- A closed target is reopened by a merge. The target keeps its title and its `from`.
- Refused, with a line saying why: the source is the target; either is already merged away; NAME matches no
  topic, or several.
- The write order is target first, then source, both under the store's one lock, and running the same
  merge again completes a half-done one and changes nothing else.
- A session with no topic file yet (a thread with no card) merges by joining the target; a target with no
  file yet gets its file first.
- Nothing is sent to any agent by a merge, and no card is handed to a session that was on the target
  before it: a card whose session is gone asks the dispatcher when answered, until a thread starts on the
  topic afterwards (built so by the worker; kept).
- The target's title becomes the owner's (`title_by: "owner"`), so a change of lead does not rename it.
- On a card, open or selected, `/merge` takes that card's topic as the source.

**Move.** `/move NAME` puts one open card on another topic: its `topic` is set to the target's id (one
owner's change to the card file, like a priority tag). Its `from` is unchanged, so an answer still goes to
the session that asked. The card gets a program note saying which topic it came from, if a note changes
neither whose turn it is nor what the agent is told. Moving it back is another `/move`, so there is no
confirm step. A closed target is reopened. A card of yours to the dispatcher is not moved: it says so.

**Where they are typed.** Both in two places, doing the same thing:

- In the input of an open topic (`/merge NAME`) or an open card (`/move NAME`), as `/new` is taken there
  today; `//merge` and `//move` send the literal words to the agent.
- On the list's bottom line, acting on the selected row (a topic's line or a session's row for `/merge`, a
  card's row for `/move`), with the menu and Tab completing topic names as `/filter` does.

NAME is a topic's title: the whole title in any letter case, else the one title that starts with it, else
the one that contains it; or a topic's id. Several matches are named in the line that refuses.

**The confirm step for a merge.** A merge has no undo, so the first Enter does nothing but say what will
happen, with the target's full title and the counts ("Enter again merges "A" into "B": 1 session and 3 cards
go there"); the command stays in the input. Enter again with the input unchanged does it. Any edit, or Esc,
drops it.

**Not in this package:** undoing a merge; moving one session out of a topic that has several; moving a
closed card; the dispatcher proposing a merge or a move.

## Order of work

Each package is built in its own worktree off the `topics` branch, checked by the parent, tested by an
independent pass, and merged to main when it stands on its own.

1. **TOPICS-STORE.** The topic file and its lock; `ask` and `report` give a card its topic; cards
   without one are placed by who asked; the queue groups by topic and a topic's line carries its title.
   `mine` and `show` name the topic. Nothing else on screen changes.
2. **TOPIC-VIEW.** Enter on a topic's line opens the topic: its history, the cards that wait, the
   session's last message and the input, as "The open topic, in full" says.
3. **TOPIC-CLOSE.** Naming a topic, closing it and its coming back.
4. **SPAWN.** `/new` inside a card or a topic starts a new topic from it, briefed from the card and linked
   both ways. (The user's request of 2026-12-09, ahead of the rest.)
5. **OFFER.** An agent offers a new topic on its card, a title and a brief; one key takes it through
   SPAWN's confirm step. (The user's answer B of 2026-12-09.)
6. **TOPIC-WORDS.** The words that say "topic"; typing on a session's row and `@name` open the topic, and
   the new card to a thread is removed.
7. **CONTINUE** and **TOPIC-CMD**. A topic with no live session keeps its input and offers a new thread
   on it; the launch joins the new session to the topic, and the topic's open cards become its own.
   `whistle topic` and its native tool are a package of their own, built beside it.
8. **DISPATCH-TOPICS.** The dispatcher is shown topics and proposes in them: send to a topic, start a
   thread on a topic, a new topic with a title; Ctrl+O in an agent's card asks it in plain words.

9. **MERGE-MOVE.** `/merge NAME` folds a topic into another; `/move NAME` puts a card on another topic.

Later tickets: undoing a merge, and moving one session out of a topic that has several; two sessions side
by side on one topic; a session Whistle runs itself, without Corgi.

## Rules for every worker

- **Work only in the worktree your brief names.** `~/wryskware/corgi-inbox` is the live tool that about
  twenty agent threads call. Never write there.
- **Never touch the live state** (`~/.local/state/whistle`, `~/.local/state/corgi-inbox`): not to read,
  write, move or delete. Any run by hand sets `HOME`, `XDG_STATE_HOME` and `WHISTLE_STATE`, all three, to
  a fresh folder under `.test-tmp/` in the worktree. Never run `migrate`, not even with `--help`.
- **Never run the real `corgi`.** Tests use `test/fake-corgi` and the fake model.
- **The only program runs**: `bun install --frozen-lockfile` when `node_modules` is missing,
  `timeout 270 bun test [FILE]`, `timeout 270 bun run check`. No tool call runs longer than 5 minutes.
  Leave nothing running, and do not wait or poll.
- **Old state must keep working.** A state folder with no `topics/`, and cards with no `topic`, behave as
  they did before. The tab that is running was started on older code and may rewrite a card without the
  fields it does not know.
- **Words**: on screen "you"; to an agent "the user"; never a name, "he" or "she".
- **Tests** live beside the code as `NAME.test.ts`. Files named `*.indep.test.ts` belong to the
  independent pass: do not edit their expectations to get green; report a disagreement.
- **Report**, short: the branch and commits; what you built; each choice you made where the plan was
  silent, and why; every existing test expectation you changed, and why; the last lines of the checks;
  what is not done or not sure.

## For the user to decide (one at a time, when the work reaches them)

1. The topic view's look, from the mock-up above, before TOPIC-VIEW is built.
   **Decided, 2026-12-09: A**, the order things happened (see "Decided by the user").
