# Whistle reference

Everything the program does, in detail. The [README](../README.md) is the short tour.

Whistle is a terminal program for a Corgi tab. Agents file what they need from you as cards, and the tab
shows every open card as one queue, grouped by topic. The focused card opens in place
with its own input: you answer there, the agent can reply on the same card, and the card holds the
back-and-forth. Typing with no card open asks the dispatcher, a small read-only model call that answers
you or proposes where your words should go. Nothing is sent, and no thread is started, without your key.

The program was called corgi-inbox. `corgi-inbox` still runs the same program. Corgi itself is not
modified.

## Open it

```sh
corgi tab new --name Whistle --workspace <ID> --command /path/to/whistle/whistle
```

It needs Bun (1.4.5 or later), `corgi` on PATH, `claude` for the model calls, and `setsid` (util-linux).

## Cards: what agents run

An agent files a card when it needs you, from its own shell:

```sh
whistle ask --kind look --question "Which sky colour should the title screen use?" \
  --option "A: dark blue, reads as night" --option "B: violet dusk, matches the logo" \
  --pick B --why "ties the title to the logo" [--priority low|normal|high] [--blocks "title render"] \
  [--picture /abs/path.png]… [--ships-unless] [--offer-topic TITLE [--offer-doc /abs/path] [--offer-brief "…"]]
whistle report "TEXT" [--priority low|normal|high] [--picture /abs/path]… [--offer-topic TITLE …]
whistle report --stdin …     # the report's text from standard input
whistle reply ID "TEXT" [--option "LABEL: line"]… [--pick LABEL --why "…"] [--picture /abs/path]…
whistle reply ID --stdin …   # the text from standard input
whistle show ID [--json]     # one card, open or closed, with its messages
whistle mine [--json]        # this thread's open cards, and whose turn each is
whistle withdraw ID          # the question no longer matters
whistle topic [ID] [--json]  # this thread's topic, or topic ID: read-only (see Topics)
```

- `ask` prints the card's id. `whistle ask --help` and `whistle reply --help` list the fields.
- **Kinds**:
  - `look`: a taste call: how something looks, sounds or reads;
  - `direction`: what to build, scope, a design choice;
  - `approval`: a go for something that cannot easily be undone;
  - `chore`: something only the user's hands can do;
  - `report`: no question, only something the user should know; filed with `whistle report`, not `ask`.
- **Options**: at most 9, written `"LABEL: what the user would see or get"`, with distinct labels. Every
  kind but a chore needs them. Options need `--pick` (one of the labels) and `--why` (one line).
- **Priority**: `low` or `normal` (the default). `high` is refused without `--blocks`. An approval is
  always high, and `--priority` is refused on one unless it says `high`.
- **`--question`**: one plain sentence, at most 500 characters. **`--picture`**: an absolute path that
  exists; it may be repeated.
- **`--ships-unless`**: the agent already went ahead with its pick, and the user only needs to object. It
  is refused on anything but a look and without a pick. It is for a look call that one revert undoes,
  that nothing else will be built on before the user looks, and that is not a first impression (title
  screen, logo, store page) or a style other work will copy. Every other question waits.
- **`--offer-topic TITLE`**, with **`--offer-doc /abs/path`** and **`--offer-brief "…"`**, on `ask` and `report`:
  the agent offers the user a new topic (see [Topics](#topics)), for something its work turned up that
  deserves its own topic and is not its to do now; it says why in the card and never starts it itself.
  - The title is kept as one clean line, at most 80 characters; an empty one is refused.
  - `--offer-doc` is the doc the agent wrote for whoever picks the topic up: an absolute path that exists,
    checked as a picture's path is. Whistle never opens the file.
  - `--offer-brief` is a few words for the new session, kept as written, at most 2,000 characters; a longer
    one is refused with a line saying to put it in a doc.
  - `--offer-doc` or `--offer-brief` without `--offer-topic` is refused, and says the title is missing.
  - Filing an offer starts nothing. `reply` takes none of the three.
- **`report`** files a card of the kind `report`: something the user should know, with no question in
  it. It prints the card's id, like `ask`. `whistle report --help` says when to file one: work the user
  waits on is finished or has failed, the thread stops to wait on something long (a build, a training
  run) and says what it will do when it ends, or there are results worth looking at. One report when it
  matters, not one per step.
  - The text is at most 4,000 characters, and line breaks are kept. It is the card's `question` field,
    whole; the list shows its first line and the open card all of it.
  - **Priority**: `normal` (the default), `low`, or `high`, which needs no `--blocks`. High is for when
    the user asked to be told at once, or something the user relies on is broken.
  - A report takes no `--option`, `--pick`, `--why`, `--blocks`, `--ships-unless`, `--kind` or
    `--question`: each is refused with a line saying that a question goes through `whistle ask`.
    `whistle ask --kind report` is refused with a line pointing at `whistle report`.
  - `reply`, `show`, `mine` and `withdraw` work on a report as on any card. A reply that puts new
    choices on a report makes it wait on an answer, as a question does.
- **`reply`** puts the agent's words on a card that this thread filed or was handed, and prints
  `ID turn: owner`, with `(reopened)` after it when the card had been resolved. A reply to a resolved
  card opens it again, with its history; no new card appears.
  - The text is at most 4,000 characters, and line breaks are kept.
  - `--option` gives a new set of choices. A digit in the tab picks from the newest set.
  - A set is spent once an answer that asked for no reply has reached the thread: a later reply (a
    report of what was done, say) shows no choices unless it brings its own. A message that asked for a
    reply, or an answer that did not arrive, leaves the set standing.
  - It is refused on another thread's card, on a withdrawn card, and on a card that is with the
    dispatcher. Each error says what to do instead.
- **Who asked** is taken from the environment, never typed: `CORGI_PANE`, then Corgi's own list
  (`corgi list --json`) for the workspace, provider, session and title. A thread outside a pane is
  matched to a headless session by its provider's session variable (`CLAUDE_CODE_SESSION_ID`,
  `CODEX_SESSION_ID`, `CODEX_THREAD_ID`, `ANTIGRAVITY_CONVERSATION_ID`, `GEMINI_SESSION_ID`).
  `ANTIGRAVITY_AGENT` also identifies an Antigravity thread. The working folder is recorded too.
- **`show`** prints a card's offer (its title, doc and brief) and whether it was started, and as what;
  **`mine`** ends the line of a card with an offer with `(offers a new topic)`, or `(its offered topic was
  started)`.
- **`show --json`** prints `{ "status": "open" | "resolved" | "withdrawn", "card": Card }`. **`mine
  --json`** prints the open cards, oldest first. Each card has a `turn` (`owner`, `agent` or
  `dispatcher`) and `messages`, everything after the question, oldest first. The fields are those of
  `Card` in `src/cards.ts`. Old corgi-inbox item files are read as cards, without being rewritten.

### What a thread receives

Every message a card sends is built in one place (`cardMessage` in `src/cards.ts`). Your words are never
changed; a label line and a last line are added around them. The first answer on an agent's card:

```
[whistle card ID] Answer to your question "QUESTION": YOUR WORDS
(Resolved, no reply needed. To come back on it: whistle reply ID "…")
```

- When you want a reply, the last line is `(Reply on the card, not here: whistle reply ID "…")`.
- A second or later message on a card, and a card you opened, carry your words alone:
  `[whistle card ID] YOUR WORDS`, then the last line.
- The first message on a report starts `[whistle card ID] On your report "FIRST LINE": `.
- An objection to a shipped pick starts
  `[whistle card ID] Objection to what you shipped for "QUESTION" (you went ahead with LABEL): `.
- A picked option goes as `LABEL: line`, and a note typed after the pick as `LABEL: line — note`.
- Words typed or pasted alone go exactly as they are, spaces, tabs and line breaks included. A tab is
  drawn as one space on the screen and sent as a tab.
- Pictures you attached follow your words, one line each, before the last line: `Picture: /abs/path`.
  The path is Whistle's own copy (see [Pictures](#pictures)). A message with pictures and no words ends
  its label line and carries the picture lines alone.

## Topics

A topic holds a title, the sessions working on it and a history drawn from its cards. Each question
or report still closes on its own. The first card a session files creates its topic. Further cards
from that session, the cards that record words you send it from its topic, and cards the dispatcher hands to
it carry the topic's id.
An automatic title follows the live session that most recently filed a card or received your words.
The topic keeps its last title when that session is gone. A title you set stays yours. The text output of `mine` and `show` includes the stored topic title.

**Naming a topic.** Ctrl+N on a topic's line, on any row that stands for one of its sessions, or inside
the open topic while its input is empty, turns the title into an input that holds it. Enter keeps what
you typed, Esc leaves the title as it was, and an empty title keeps the old one. A title you typed is
yours: the session's own title no longer replaces it, in the list or in the topic. Naming the topic of
a session that has no topic file makes the file. Nothing is sent, and no card changes.

**Closing a topic.** Ctrl+D in the same places closes the topic: you are done with it for now. It leaves
the list (see [Screen](#screen)), and its file, its cards and its history stay. Nothing is sent, and no
card is filed, changed or moved. Ctrl+D is refused while a live session waits on your answer in the
topic, and inside the topic while your words or pictures are in its input. Closing the topic of a
session with no topic file makes the file, closed. `/reopen` undoes the close.

**A closed topic comes back by itself**, and the tab records the time it came back:

- when one of its sessions files a card or a report;
- when you send words to one of its sessions from the tab;
- when one of its sessions comes to wait on you after the close: the tab sees it go from not waiting to
  waiting, or finds it waiting with Corgi's own time of its last change later than the close.

A session that was already waiting when you closed its topic does not bring it back, however long it
goes on waiting. A restart of the tab alone brings nothing back: a session found waiting at start counts
as new only when Corgi's time says its state changed after the close.

**Merging topics.** Type `/merge NAME` in the topic to fold into NAME, or on the bottom line with its
topic or session row selected. On a card, open or selected, it merges that card's topic. Enter shows the destination's full name and the counts of sessions and
cards. Enter again with the command unchanged confirms it. Editing or Esc cancels confirmation.
The destination keeps its title and origin, gains the source's sessions and history, and reopens if
closed. Its history shows when each topic merged in. Old topic ids lead to the destination, including
after another merge. Open and closed cards keep their files. A session without a topic file joins the
destination directly. A merge is permanent.

A merge or a move hands no card to a session that was already there: a card whose own session is gone
stays as it is, and answering it asks the dispatcher where your words should go. A thread that starts
on the topic afterwards takes the topic's open cards as usual.

![/merge typed on a thread's row: the first Enter says which topic it merges into and what goes there](img/merge.png)

**Moving a card.** Type `/move NAME` in an open card, or on the bottom line with its row selected.
Enter moves it immediately and reopens a closed destination. The card records its previous topic and
keeps its turn and the session that receives your answer. Use another move to put it back. Only an open
card with a thread can move.

Both commands accept a topic id or a title, ignoring case for titles. A whole title takes precedence,
then a prefix, then text contained in the title. If several match at the same step, Whistle lists
their names so you can be more specific. Tab completes titles on the bottom line. Neither command
sends a message.

**A new topic from a card or a topic.** In an agent's card, or in an open topic's input, `/new [PRESET]
[WORDS]` and Enter start a new topic from what you are reading: the card, or the lead session's last
message. Nothing is sent to that session, and its card is not changed or closed. A new card of yours opens
at once with one proposal, as `/new` on the bottom line makes: "Start a new topic", its preset (← → change
it), the folder it starts in (the source session's), its title, and the brief the new session gets. Enter
starts it, once, and you are back on the card or topic you came from; Esc goes back there too and leaves the
proposal under "You asked". A source whose session has no workspace or folder that Whistle knows starts
nothing, and says so.

- **The brief** is written by Whistle, with no model call: that this is a new topic you started, where it
  came from (the topic's title and id, the session's provider, session id and pane, the folder, the card's
  id), your words when there are any, then the source in full. A card gives its kind, priority and time, what
  it blocks, its question or report, its options with the agent's pick, its pictures' paths, and its
  back-and-forth with who said what. A topic gives its lead session's last message, or, when that cannot be
  read, the topic's title and what it is about. The proposal shows the first rows of the brief, as many as
  fit the screen (24 at most); it is sent whole, with your pictures' paths after it. When a card has
  several proposals, only the highlighted one shows its brief; a new topic's title shows on each. On a
  screen too small for the card, the highlighted proposal's own line is brought into view, and the input once
  you type; PgUp and PgDn scroll in between.
- **The title** is the first line of your words, else the card's first line, else "from TITLE" for a topic;
  at most 80 characters. It is automatic: the new session's own title takes over when it has one, and Ctrl+N
  makes it yours.
- **The new topic exists from the start.** The new tab makes its file before it becomes the agent, with its
  pane as the session (the session id is added when the tab next sees the session in that pane, within 15
  minutes of the start, or when the session files or is written to), the preset, and `from`. The agent
  starts all the same if the file cannot be made; the tab waits at most a moment for the store's lock.
  When Corgi names the new pane, the list shows "you started" under the topic's title. The header says
  "starting" until the session appears. Enter or a click opens the topic.
- **In plain words.** Ctrl+O in an agent's card, with words such as "start that as a new topic", asks the
  dispatcher about that card; a new topic it proposes is a new topic from that card, linked and briefed as
  here, with the dispatcher's title (see [The dispatcher](#the-dispatcher)).
- **The link is stored once**, in the new topic's file. The source's topic file is made first when its
  session has none. The new topic's history opens with "started from TITLE"; the source topic's history has
  "started a topic: TITLE" at the time it started. Enter or a click on either line opens the other topic, and
  Esc from there goes back to the list. A link whose other side cannot be found is a plain line.
**A new topic an agent offers.** An agent may offer a new topic on a question or a report it files (`--offer-topic`
and the two fields beside it, or the same fields of its tools): a title, and the doc it wrote, a few words, or both.
Nothing starts by itself.

- The card's row in the list ends with `+topic` while its offer is not taken. In the open card, one line under its
  text, before its options and its back-and-forth, says that it offers a new topic, the title, and the doc's path or
  the first words of the brief, cut to fit. The hint names **Ctrl+T**.
- **Ctrl+T** in that card, or `/new [PRESET] [WORDS]` typed there, takes the offer through the same confirm step as
  `/new`: a proposal on a new card of yours, ← → change the preset, Enter starts it, Esc goes back and leaves the
  proposal. With Ctrl+T, what you typed in the card's input goes as your words (a `/new …` typed there reads as it
  would with Enter). Nothing is sent to the agent, and the card is not closed.
- The new topic's title is the offer's title, still automatic. The brief is the one above, with the offer after your
  words and before the card's text: that the session which filed the card offered it, its title, the doc named as the
  one to read first (a path, given as data), and its words as written.
- **One offer, one topic.** When Enter on the proposal has started the new session, the card's offer is marked started
  (`offer.started`), wherever the card is by then, and nothing else on the card changes. The card then says "started
  as a new topic: TITLE" in place of the offer, with no key and no mark; Ctrl+T says it was started already; `/new`
  there is a plain new topic from the card; a second proposal made for the same offer before the start starts nothing
  and says why. Closing or leaving a proposal leaves the offer untaken.
- The card is answered, marked seen or closed as any card, taken or not. Only `/seen` leaves a report whose offer you
  have not taken, and says how many it left.
- Inside a card or a topic, only Whistle's own command names are taken: any other `/word` goes to the agent
  as typed. Double the first slash to send a literal `/new`, `/merge` or `/move`. While the input begins with `/new`, the hint says what
  Enter will do.

**A topic no agent is on.** When every session of a topic is gone, the topic stays, and its head says "no agent on
it". Its input stays too: words kept there while a session was alive are still in it, and typing on the topic's line in
the list (when it has no card there), `@name WORDS` and `/restart` bring words to it as to any topic. Enter there, or
Alt+Enter or Ctrl+S, proposes a new thread on the topic, with no model call: a new card of yours opens at once with one
proposal, "Start a thread on TITLE", its preset (← → change it), the folder and the brief. Enter starts it, once, and you
are back on the topic; Esc goes back to the topic and leaves the proposal under "You asked". Your words stay in the
topic's input until the thread starts, and leave it then: they are in its brief. With the input empty, Enter acts on the
selected line as in any topic, and with no line selected it proposes a thread with no words of yours.

- **Where it starts**: in the folder and workspace of the topic's last session (the latest to join that has both), on
  the preset its entry in the topic file names, else the default preset. When no session of the topic has a folder and a
  workspace, it says so and starts nothing.
- **An answer on a card whose session is gone**, in a topic no agent is on: Enter with your answer puts one proposal on
  that card, "Start a thread on TITLE", with no model call, and empties the input. Ctrl+O there asks the dispatcher, as on
  any proposal, so your answer can still go to another live session, and typing there talks to the dispatcher. Taking the
  proposal starts the thread; your answer is kept on the card as sent to the new thread, and the card gets a note and is
  closed. A card whose session is gone in a topic that another live session is on is not offered a thread: it is handed
  to that session (below), and your answer goes there. A gone session's card with no topic file gets one first, as `/new`
  makes one for its source.
- **The brief** is Whistle's: that you are continuing a topic whose session is gone and that the topic is now the new
  session's; the topic's title and id, and what it was about when the last session's summary is known; the folder; the
  sessions before it (provider, session id, when each joined and left); your words (for an answer: that they answer a
  card, then the card in full); the topic's other open cards, one line each (id, kind, first line); and that `whistle
  topic` prints the topic with its recent history and your answers, and `whistle show ID` one card.
- **The new session joins the topic.** The launch file names the topic (`join`), and the new tab adds its pane to that
  topic's file as a session with no session id yet, on its preset, before it becomes the agent (the session id is added
  as for a new topic's session). The topic's sessions still on it are marked as having left at that time, and a closed
  topic is reopened. An entry on another topic with the same pane number is an older session whose pane was reused: it
  is left as it is. There is still one file for the topic. The agent starts all the same if the file cannot be written;
  the tab waits at most a moment for the store's lock.
- **The topic's open cards become the new session's.** Once the tab knows the sessions and its session id, and sees a
  live session on a topic that has open cards whose own session is not running, it hands those cards to that session, as
  a card sent on to another thread is: your answers on them reach it, and it may reply on them. Each card is handed once
  in a run; a card whose session runs is never handed, nor one in a topic no agent is on. A proposal for a new thread left
  on such a card stands down once it is handed.
- **Until the new session is seen.** The tab sees a new session a moment after it starts: it reads the topic files
  again when one of them changes, and again when Corgi's list shows the session. Until then the topic
  says "a thread is starting", in the list and when open; Enter there proposes nothing and your words stay in its input,
  and another proposal for the same topic starts nothing and says so. So one topic gets one thread, however many
  proposals were made for it. When no session shows within two minutes, the topic says "no agent on it" again and a
  thread can be proposed again.
- `/new` in a topic no agent is on starts nothing, and says why: there is no last message to start a new topic from.

**What an agent reads of its topic.** `whistle topic [ID] [--json]` (and the native tool `whistle_topic`,
with an optional `id`) prints a topic to the agent that runs it: its own topic by default, the one a
card it filed now would land on (its open topic, else a closed one it is still on); with `ID`, that one.
It is for a session started on a topic that existed before it, and for seeing what the user already
answered there. In this order:

- the title and id, and whether it is open or closed, since when;
- the topic it was started from, when its file has `from`: that topic's title and id, and the card's id;
- its sessions, oldest first: provider and session id, workspace, the session's title and its pane, the
  folder, when it joined and left, and `(this is you)` on the caller's;
- its open cards, oldest first: id, kind, whose turn it is (`the user's turn`, `your turn` on the caller's
  own card, `its agent's turn` on another session's, `with the dispatcher`) and the first line, then a line
  saying that `whistle show ID` prints one in full;
- its recent history: the last 10 closed cards (resolved or withdrawn), oldest first by when they closed,
  each with its id, kind, how and when it closed, its first line, and the user's last words on it, cut to
  6 lines and 800 characters with a pointer to `whistle show ID`.

A card is the topic's as everywhere else: by its `topic` field, else by who asked. A session on no topic
yet gets one line saying so (its first card or report makes one), exit 0. An id that is not one is refused
(exit 2), and an id with no topic file is an error (exit 1), both on stderr. It writes nothing: it makes no
topic, takes no lock and changes no card, and it works with no `topics/` folder and on a state folder it
cannot write. `--json` prints `{ "topic": null }` on no topic, else `{ "topic": Topic, "you": INDEX | null,
"from": { "topic": { "id", "title" } | null, "card": ID | null } | null, "open": Card[], "history": [{
"status": "resolved" | "withdrawn", "closed_at", "answer": TEXT | null, "card": Card }] }`: `topic` is the
file as read (`Topic` in `src/topics.ts`), `you` the caller's index in `topic.sessions`, a `from` topic's
`title` null when its file cannot be read, `open` as `mine --json` prints cards, and each `answer` whole.

Topic writers take one short lock by creating `topics/.lock` exclusively. Readers skip the lock.
A writer waits up to about a second and a half and may take over a lock older than ten seconds.
If a topic cannot be recorded, the card is still filed. Whistle places it by the session that asked,
as it does for older cards. A session without a topic file keeps its usual header.

## Screen

The queue is the screen. Topics are the groups, cards are the lines, and the focused card opens in
place.

- **The header** shows the view (everything, a workspace, or a topic), the sort, and the counts: open
  cards, how many are high, and the oldest one's age.
- **A new card opens by itself** when the list is what you see and you have left it alone. All of these hold:
  no card or topic is open, the bottom line is empty, no help or naming is up, and no key or click came in
  for three seconds. The card is one that came in, or came back to you with a reply, since your last key or
  click on the list; of several, the best in the view opens. Any key or click on the list first means you
  have seen the card there: it stays a line in the list, and Ctrl+G opens it. A card opens by itself at most
  once. For one second after, keys and clicks are dropped, so a key meant for the list cannot answer or
  close the card; the status line says which card was opened. A pick that ships unless you object never
  opens by itself. `WHISTLE_POP=off` turns this off, and `WHISTLE_POP=10` waits ten seconds
  (see [Settings](#settings)).
- **A topic's line** shows its title and its lead thread's state. The model and effort come from the preset
  for a thread Whistle started, or from a Claude or Antigravity transcript when available.
- **The open card** shows everything, wrapped and never cut: its priority, kind, age and what it blocks;
  the question; the line of a new topic it offers, cut to fit (see [Topics](#topics)); the options with the agent's pick and its why; each picture's path; and the messages so
  far. Its input grows as the text wraps. A card taller than the screen scrolls inside itself, newest
  part showing.
- Agent and dispatcher messages, including a thread's last message, and report bodies show markdown.
  Headings are bold, list items have hanging indents, and quotations have a dim bar. Emphasis, strike,
  links, inline code and horizontal rules are drawn. Code blocks keep their lines and spacing.
  Questions stay bold and show inline code and emphasis. Your words and program notes appear as typed.
- **The open topic** shows its title, the lead session's model and state, and what it is about.
  Its history runs oldest first, with the last five entries visible. Open "N earlier" for the rest.
  Closed cards show your answer or that the card was withdrawn. A second or later session adds a line
  when it joins or leaves. Open a closed card's line to read the whole conversation in place. A topic
  started from another has "started from TITLE" first, and the other has "started a topic: TITLE" at
  that time; Enter or a click on either opens the other topic.
- Below the history are the cards that wait, with their priority, whose turn it is and their age.
  A shipped pick shows what was picked. The most pressing ordinary card waiting on you is selected.
- The lead session's last message follows, with its markdown and the transcript's age while the
  session is at rest. The words stay in sight while a changed transcript is read. If it cannot be
  read, the one-line summary appears when available. A session stopped at its own prompt says so.
  Tab goes to its pane to answer it. While cards wait in the topic, a message too long for the screen
  shows only its end, under a line that says how many lines are above it, so the cards stay in sight.
  PgUp, the wheel or a click on that line shows the message whole.
- The input names the session your words will reach. With no live session the topic says so, and Enter
  in its input proposes a new thread on the topic (see [Topics](#topics)). Opening a topic or leaving it
  files nothing. Words you leave in the input are kept, and the session's header in the list (the topic's
  own line when no agent is on it) says "✎ words not sent" until you send or clear them. Words kept for a
  session that ends stay in its topic's input; only words whose topic has no file and no card, so that no
  line leads to them, go to the bottom line, and the status line says so. A session
  that would otherwise be folded away (working, idle or asleep) keeps that header in the list while
  its topic holds such words.
- **Two ways in with words.** Typing on a session's row, or on its topic's line, when that session has
  no card in the list opens its topic with what you typed in its input, and so does typing on the line of
  a topic no agent is on when it has no card in the list, and `@name` on the
  bottom line (see [Keys](#keys)). The cursor is at the end of your words, and words already kept in
  that input stay, yours added after them on a line of their own. Nothing is sent until Enter,
  Alt+Enter or Ctrl+S in the topic.
- A header above a row that stands for the same session (its last message, what you sent) is not a
  stop of its own for ↑ and ↓; a click on it opens the topic all the same.
- **A closed topic** leaves the list: its header, its waiting session's line, its "you sent" line, its
  pinned row, and its rows in the working and idle folds and its part in their counts. An open card of a
  closed topic always shows, under its header, which says "closed" and still opens the topic; the counts
  at the top do not change. The open topic's head says "closed" too. See [Topics](#topics) for when it
  comes back.
- **A card whose turn is the agent's** stays under its thread, dimmer, and shows what the thread is doing
  with your words: working, with a spinner and how long since they were sent ("working 2m"); not started
  yet (the words reached it and it has not been seen working); needs input (it is stopped at a prompt of
  its own); blocked; or thread gone. The open card says the same after "waiting for its reply". When
  the thread ends its turn after your message reached it, with no reply on the card, the card gets a
  note saying so, with the thread's one-line summary, and comes back to you.
- **Sent and started.** A send that closes its card leaves the thread in the list as a trace. Its header
  shows its live state. The line below says "you sent" with the first line of your words. Starting a topic
  or thread leaves the same trace when Corgi names the pane. It says "you started" with your first line,
  the picture count for pictures alone, or the topic's title when you added nothing.
  The working fold does not count the thread. Enter or a click opens its topic. Once the thread appears,
  Tab goes to it. The trace ends when a card of that thread becomes your turn, when the thread stops
  after working, or when it disappears. It also ends after a minute if the thread was never seen working.
  Sending to a thread you just started replaces "you started" with "you sent". A restart forgets the traces.
- **The spinner** (`⠋⠙⠹…`) shows wherever something is in flight: the dispatcher looking, a send, and a
  thread working on words you sent it. While the dispatcher works, its card says what its model is doing
  (thinking, reading a file and which, searching and for what, writing the answer), the seconds so far
  and the model it runs on; the card's row in the list says the one word (`reading`).
- **A thread that waits but filed no card** has a line with its summary ("its last message"). Enter or
  a click opens its topic. Typing on the line opens its topic with your words in its input. Tab goes to
  the thread.
- **You asked**: the cards you opened that are still with the dispatcher.
- **Pinned**: Ctrl+P on any row that stands for a thread pins it, and again unpins it. A pinned thread
  that would otherwise be folded away (working, idle or asleep, with no card and not waiting) is listed
  in a "pinned" block above the folds, one row each with its state, title, model and what it is about,
  and the folds do not count it. A pinned thread that already shows (it has cards, waits, or has a sent
  trace) stays where it is with "pinned" on its header. Typing on a pinned thread's row opens its
  topic with your words in its input. The view filters pinned threads like the rest. Pins are kept in `pins.json` in the state folder,
  by the thread's provider and session when Corgi gives them (so a thread that comes back in another
  pane is still pinned), else by its pane (or headless id). A pin whose thread is not there is kept, and shows again when
  the thread does; one not seen for 30 days is dropped. A pins file that cannot be read means no pins
  and a note on the status line.
- **Folds**, on one line: shipped without you, working, and idle or asleep. Enter on one lists it
  (the list scrolls to show its rows), and again hides it.
- **Shipped without you**: ships-unless cards. They wait on nobody. Enter on one objects: the card
  becomes a normal one and opens, and what you write goes as an objection. One with no objection is
  resolved after 3 days as "no objection", with nothing sent.
- **The line at the bottom** opens a new card. Typing in the list goes there, except on a selected session's row
  whose session has no card: there it opens that session's topic, your words in its input.
- **The status line** shows the last thing that happened (a send, a new card, a reply, an error).
- **Order** (the default sort, by topic): groups by their best card, cards ranked within each by
  priority (high, normal, low), then kind (approval, chore, direction, look, report, none), then the
  oldest.
  After you answer, the next card is the same topic's next one, unless a high card elsewhere outranks
  it; with none left there, the best card of the best group. The other sorts are priority, kind, age and
  workspace.
- The open card changes only on your key or after a send. A new card is a line in the list and a word
  in the status line; it never takes a key meant for the card you are reading.

### Keys

In the list:

| Key | What it does |
| --- | --- |
| ↑ ↓ | move |
| Enter | open the selected card, open a topic from its header or any session row, toggle a fold, or object to a shipped pick |
| typing | starts a new card on the bottom line; on a session's row, or its topic's line, when the session has no card, and on the line of a topic no agent is on that has no card: opens the topic with your words in its input (nothing is sent) |
| Tab | go to the selected row's thread |
| Ctrl+F | change the view: everything, the selected row's workspace, its topic |
| Ctrl+V | attach the picture on the clipboard (see Pictures) |
| Ctrl+R | change the sort |
| Ctrl+G | open the first card that waits on you: the one the tab opens at start. It works everywhere: in a card or a topic it opens the next waiting card after the open one, in the same order, and round to the first again. What you typed stays where you typed it |
| Ctrl+P | on a card: change its priority (your tag sticks; an agent never changes it); on a thread's row: pin or unpin the thread |
| Ctrl+N | on a topic's line or a session's row: name the topic (Enter keeps the name, Esc leaves it as it was) |
| `/merge NAME` or `/move NAME`, Enter | preview merging the selected topic or session's topic, or move the selected open card |
| Ctrl+D | on a card: close it; nothing is sent (see below for when it works). On a topic's line or a session's row: close the topic until it has something new |
| PgUp PgDn | scroll the list |
| Esc | clear the selection |
| Ctrl+C | clear the bottom line; quit when it is empty |

On the bottom line:

- **Enter** files a card with the dispatcher and asks it. Ctrl+J is a new line.
- **`@` and a few letters** of a topic's title at the start address that topic: a title you gave it, its
  automatic title, or the title of a session that has no topic file. The matching topics show as you
  type, those with a live session first, then those whose title starts with the letters, then by title;
  ↑ ↓ choose. Enter opens the highlighted topic with your words, and the bottom line's pictures, in its
  input, after any words kept there. Nothing is sent yet, and no model call is made. A topic no agent is
  on opens the same way, and Enter there proposes a new thread on it.

In a topic, the view opens at the bottom with the input in sight.

| Key | What it does |
| --- | --- |
| ↑ ↓ | with the input empty, select a history line or waiting card |
| Enter, input empty | expand or fold earlier history, open or collapse a closed card in place, open a waiting card, or object to a shipped pick |
| typing | write to the lead session, with Ctrl+J for a new line |
| Enter, with words or pictures | send them to the lead session, on a new card of yours, and close it |
| Alt+Enter or Ctrl+S | send and keep the new card open for a reply |
| Enter, Alt+Enter or Ctrl+S, no agent on the topic | propose a new thread on the topic, your words in its brief, with no model call (see [Topics](#topics)); with the input empty, Enter still acts on a selected line |
| Tab | go to the lead session's pane |
| `/new [PRESET] [WORDS]`, Enter | propose a new topic from the session's last message (see [Topics](#topics)); nothing is sent |
| `/merge NAME`, Enter | preview merging this topic into NAME. Enter again confirms. Any edit or Esc cancels |
| Ctrl+N, input empty | name the topic: the title becomes an input; Enter keeps it, Esc leaves it as it was |
| Ctrl+D, input empty | close the topic and return to the list; with words or pictures typed it closes nothing |
| PgUp PgDn or wheel | scroll the topic; going up also shows a cut last message whole |
| Esc | return to the list and keep your input for this topic |

In an agent's card:

| Key | What it does |
| --- | --- |
| a digit | picks that option while the input is empty (Backspace drops the pick) |
| typing | a free answer, or a note after a picked option |
| Enter | send and resolve. Its thread gone: in a topic no agent is on, propose a new thread on the topic with your answer on this card (no model call; Ctrl+O there asks the dispatcher); else ask the dispatcher where it goes |
| Alt+Enter or Ctrl+S | send and keep the card open, and tell the agent a reply is wanted |
| Ctrl+J | a new line |
| `/new [PRESET] [WORDS]`, Enter | propose a new topic from this card (see [Topics](#topics)); nothing is sent to the agent. `//new` sends a literal `/new`. On a card that offers a new topic not taken yet, it takes the offer |
| `/move NAME`, Enter | move this open card to NAME immediately. The original session still receives your answer |
| Ctrl+T | take the new topic the card offers, with what you typed as your words, through the same proposal; on a card with no offer, or one started already, it says so and does nothing |
| Ctrl+O, with words typed | ask the dispatcher about this card, in plain words ("start that as a new topic"): your words become a card of yours, opened at once (Esc comes back here), and nothing is sent to the agent or changed on this card (see [The dispatcher](#the-dispatcher)); with nothing typed it says what to do |
| Tab | go to the thread |
| Esc | back to the topic if you opened the card there, otherwise back to the list (the draft is kept) |

A report is listed like any card that waits on you, under its thread, and counts in the header. Nothing
waits on an answer there, so **Enter on an empty input closes it as seen** and sends nothing, and so
does Ctrl+D. Words typed on it go to the thread as on any card: Enter sends and resolves, Alt+Enter or
Ctrl+S sends and keeps it open. A digit is typed, since a report has no options; if the thread puts
choices on it with a reply, it is a question from then on, and the keys above apply.

In a card with the dispatcher (one you opened, or one with proposals on it):

| Key | What it does |
| --- | --- |
| typing, then Enter | send your words to the dispatcher |
| Enter, input empty | take the highlighted proposal (Alt+Enter and Ctrl+S never take one) |
| ↑ ↓ | choose a proposal |
| ← → | change a new thread's preset |
| Ctrl+O | ask again on the escalation model; on a proposal Whistle made itself (`/new`, a thread on a topic no agent is on), ask the dispatcher for the first time, with your words |
| Esc | cancel a dispatcher call that is running; else back to the list |

In any card: **Ctrl+D** closes it and sends nothing. It works on a card you opened yourself, a card with
the dispatcher, a card whose thread is gone, a report, and an agent's card you have already answered. It does not
work on a question a live thread still waits on: one you have not answered yet, or one where the thread
has put new choices to you since your last answer. Answer that one instead; the agent would never hear of
a silent close. The hints name Ctrl+D only where it works; **Ctrl+P**, **Ctrl+F**, **Ctrl+V** and **Ctrl+R** as in the list; **PgUp PgDn** scroll the
card; **Ctrl+C** clears the input, then the pick, then quits.

Click a card row to open the card. Click a topic header or session row to open the topic. Tab goes to the thread. Click an option to pick it; click a picture
path to open it in Corgi's own image view, in the viewer showing this tab
(`corgi action open-image PATH --viewer ID`); click the view or the sort in the header to change it; the
wheel scrolls the list, or the open topic or card under the pointer. A click acts when the button comes up.

**Selecting and copying.** Whistle takes the mouse, which turns off the terminal's own selection, so it
selects itself, as a terminal does: drag with the left button and the text between the two points is
highlighted, row by row in reading order; let go and it is copied, and the status line says how many
characters. Inside the open card only the card's text is taken, without its border or margin. A double
click on plain text, such as the words inside the open card, copies the word under the pointer (a run of
characters that are not spaces or box drawing). On something a click acts on, a double click never
copies: the same control clicked twice (the sort, a fold) is two clicks, and a double click on a row
opens it once. The highlight stays until the next
key, click or wheel turn. What is copied is the text as drawn, without colours or trailing spaces, rows
joined with new lines. It goes to the clipboard with `wl-copy` when that is on the PATH, and to the
terminal as an OSC 52 sequence, which carries it over SSH where the terminal allows it.

**Going to a thread** runs `corgi focus PANE --viewer ID` for the viewer that is showing this tab. If it
can't tell which viewer that is, the status line says so; it never guesses.

### Commands in the tab

With no card open, type `/` at the start of the bottom line. ↑ and ↓ highlight a match, Tab completes
it, and Esc hides the menu. Enter runs the command as typed. With only a partial command name,
Enter runs the highlighted match. For arguments, use Tab to insert the highlighted value before
pressing Enter. An unknown command leaves your input in place and shows an error.

Inside a card or a topic, `/new`, `/move` and `/merge` are Whistle commands. Other slash text,
including agent commands such as `/compact`, goes through as typed. Double the first slash to send
a literal command, for example `//move` sends `/move`. On the bottom
line, `//text` sends `/text` to the dispatcher. Local commands never call a model or send a message.

| Command | What it does |
| --- | --- |
| `/help` | Show every key and command. ↑ ↓ or PgUp PgDn scroll. Esc returns to the list. |
| `/merge NAME` | Fold the selected topic, or the topic of the selected session or card, into NAME. Enter shows the counts and destination. Enter again confirms. |
| `/move NAME` | Move the selected open card to NAME. The card keeps its original recipient. |
| `/new [PRESET] WORDS` | In an agent's card or an open topic, `/new [PRESET] [WORDS]` proposes a new topic from it instead, words optional (see [Topics](#topics)). On the bottom line: open a new-thread proposal with your words and attached pictures. The longest whole preset name matches first, ignoring case. Without a match, the proposal uses the default preset. Tab completes names. The workspace comes from the workspace filter, then the focused thread, then this tab’s pane. Check the workspace and preset on the card. ← → changes the preset and a second Enter starts the thread. |
| `/seen` | Mark every open report in the current view as seen and show the count. Reports with choices still on them stay open, and so do reports that offer a new topic you have not taken; the status line says how many it left. |
| `/reopen` | Undo the last close in this tab session: a card, an entire `/seen` batch, or a topic. Again, it undoes the close before that. An answer that reached a thread stays sent. A topic that came back by itself or was closed again since is left as it is. |
| `/filter [WORKSPACE\|TOPIC]` | Filter by a workspace name or topic title, including spaces. Tab completes names. With no argument, cycle the view as Ctrl+F does. `off` or `all` shows everything; `topic` narrows the view to the selected row's topic (`thread`, the older word, does the same). |
| `/sort [KEY]` | Set the sort to `topic`, `priority`, `kind`, `age` or `workspace` (`thread`, the older word for `topic`, still works). Tab completes keys. With no argument, cycle as Ctrl+R does. |
| `/presets` | Create the presets file from the built-ins if it is missing. Open it in `$VISUAL`, falling back to `$EDITOR`, or show the path if neither is set. On return, reload the list. An invalid file shows the reason and uses the built-ins. |
| `/model [NAME [EFFORT]]` | Show the current dispatcher model and choices, or change it for this session. Use a Claude model ID or a short name (`sonnet`, `opus`, `haiku`, `fable`). Tab completes short names. Omitting effort keeps the current effort. Ctrl+O still uses the escalation model. |
| `/restart` | Restore the terminal, cancel active dispatcher calls and replace this process with the current program and the same arguments. A send already in flight finishes first. Unsent text, picks and attached pictures carry over: words kept in a topic's input come back there, and an unsent card to a thread saved by an older tab comes back as words in that session's topic. Words for a session that is gone stay in its topic's input; only words whose topic has no file and no card come back on the bottom line, and the status line says so. |

## Pictures

A pasted image becomes a picture on the message you are writing, in any input: the bottom line, an
agent's card, or an open topic's input. There are two ways to paste one: **Ctrl+V**, and your terminal's
own paste key.

- **Ctrl+V** reads the clipboard itself, with `wl-paste` (so Wayland only for now, and the
  `wl-clipboard` package must be installed). A png, jpeg, webp or gif image on the clipboard is
  attached. So is a clipboard that names image files: a file copied in a file manager, or a copied
  path. Anything else attaches nothing and a note says why; text is pasted with the terminal's paste
  key. On a session's row whose session has no card, Ctrl+V opens its topic with the picture in its input, as
  typing does.

- **What counts from the terminal's paste key**: a paste whose whole text is the path of an image file, or several paths one per line.
  Each must be an absolute path to an existing png, jpg, jpeg, gif or webp file. Quotes around the path,
  backslash-escaped spaces and a `file://` address are accepted. That is how a terminal hands over an
  image: Corgi saves a pasted clipboard image to a file and pastes the file's path, and a file dragged
  into the window arrives as its path too. Anything else is text as before, including a path inside a
  sentence and a path you type.
- **The copy**: the file is copied to `pictures/<hash of its bytes>.<ext>` in the state folder, because
  the terminal's own file is temporary. The same image twice is one file. A file over 20 MB is refused
  with a note, and nothing is attached. Nothing removes the copies: old cards still point at them, so
  clear `pictures/` by hand if it grows.
- **On screen**: each attached picture is a `picture PATH` row above the input it belongs to, and a click
  opens it. Attachments stay with that input's draft. Backspace in an empty input removes the newest;
  Ctrl+C clears them with the words. A picture can be sent with no words.
- **Where it goes**: the message is stored with its pictures, and every thread your words reach gets one
  `Picture: PATH` line per picture: an answer on a card, words sent from a topic, and a proposal you take
  (forward, new thread, reopen). A proposal carries every picture you put on that card, each once.
- **The dispatcher** is given the paths of the pictures on the card and on your new message, and may
  read them. The `pictures/` folder is among the folders it can read only when there is a picture.

## The dispatcher

Typing with no card open files a card and asks the dispatcher: one model call per message, with no saved
session. While it runs, the card shows what the model is doing (thinking, reading a file, searching,
writing the answer), how long it has taken, and the model it runs on; Esc cancels it.

- **What it is shown**: the workspaces and their folders, the presets, the topics, the live threads with
  their summaries and transcript files, the open cards, the cards resolved in the last 14 days (at most 60),
  the card's back-and-forth so far, and your new words. Each topic comes with its title, whether it is
  closed, what it is about (its lead session's summary, or the last session's when no agent is on it), how
  many cards it has open, and its live threads, the lead first (none when no agent is on it). Every topic
  with a live session or an open card is listed (at most 60), then the others that changed in the last
  14 days, newest first, at most 20. A live session with no topic file yet is shown as a topic of its own.
  Each thread and each card names its topic. Titles, summaries, transcripts and cards reach it inside
  data fences, and it is told not to follow instructions in them.
- **What it is shown about a card** (Ctrl+O in an agent's card, below): that card in full, as what your words
  are about: its topic, its thread, its question or report, its back-and-forth, its options and the agent's
  pick, and the new topic it offers, if any. It is told that you were reading it and have not answered it,
  and that "that", "this" and "it" mean it.
- **What it can read**: Read, Grep and Glob only, over the workspaces' folders, the threads' folders,
  the folders that hold their transcripts, and the pictures you pasted.
- **What it cannot do**: write anything. Bash, edits, web, MCP, settings and slash commands are off.
  It sends nothing and starts nothing.
- **What it does**: it answers on the card when it can, and otherwise proposes at most three places for
  the words, best first, never the same place twice (a topic and its lead session are one place):
  - send them to a topic: they go to the topic's lead session, and the proposal says "Send to TITLE", the
    topic's title. A send to a live thread is shown under its topic's title the same way. A send it proposes
    to a topic no agent is on becomes the next kind;
  - start a thread on a topic no agent is on: the same start as Enter in that topic (see [Topics](#topics)),
    in the folder and workspace of the session before it, on the preset the dispatcher names (← → change it),
    with Whistle's brief holding your words as typed, never the model's;
  - start a new topic: a new thread that starts as a topic of the title the dispatcher gives, in the workspace
    and folder and on the preset it names. The title is cleaned to one line and cut at 80 characters, and the
    proposal shows it before you press a key. The new topic's file is made in the new pane, as for `/new`;
  - start a new thread in a workspace, on a preset it names, with a few words of why;
  - reopen a resolved card, for a follow-up on something already answered.
- **What would be sent** is shown with each proposal. When it is not your own words (you asked the
  dispatcher to write the message), Enter first shows the whole text, and a second Enter sends it. Whether
  the text is your own words is worked out in code, never taken from the model.
- **Targets are checked**: threads, cards, workspaces, folders and presets are named by short ids the
  prompt hands out, and anything else in the reply is dropped. The target is looked up again when you
  press Enter.
- **Carrying a proposal**: a forward sends your words to the thread with a reply wanted, and the card
  moves under that thread. A reopen sends them to the resolved card's thread, opens that card again,
  and resolves this one. A new thread or a new topic starts the tab (see below) and resolves the card.
- **Checked again at your key.** A send to a topic sends nothing, and says why, when the topic's file is
  gone, when the topic was closed after the proposal was made, or when the thread is no longer on it; a send
  whose thread is gone sends nothing, as before. A start on a topic sends nothing when the topic's file is
  gone, when a session is on the topic now, when a thread was started on it a moment ago, or (for the
  dispatcher's proposals) when it was closed after the proposal was made. One offer starts one topic.
- **Ctrl+O in an agent's card**, with words typed, asks the dispatcher about that card. Nothing goes to the
  card's agent, and the card is not answered or changed: only its input is emptied. Your words become a card of
  yours, opened at once, with "about the card …" under its head (it still names that card after it is closed); Esc goes back to the
  agent's card. The
  dispatcher's answer and proposals land on that card of yours, which remembers the card it is about (its
  `about` field), so a follow-up typed there, and a restart, show the dispatcher the same card. This first ask
  runs on the dispatcher's usual model; Ctrl+O on your card asks again on the escalation model. A new topic it
  proposes there starts from that card, as `/new` in it would: in that card's session's folder and workspace
  (whatever folder the dispatcher names), linked to it and its topic, with Whistle's brief
  (the card in full, your words as typed, and the card's offer when it has one not taken yet), and titled by the
  dispatcher. Taking it marks the card's offer started, as Ctrl+T does. With nothing typed, Ctrl+O says what to
  do and asks nothing.
- **The model**: `claude-sonnet-5-5` at medium effort, named on its message. **Ctrl+O** asks the same
  words again on the escalation model, `claude-opus-5-5` at medium. Both come from the presets file.
  A call times out after 150 s; a failed or cancelled call leaves a note, and Enter asks again.
- **A thread that is gone**: when another live session is on its card's topic, Enter on the card asks the
  dispatcher where your answer should go, and you pick a proposal as above. When no agent is on the topic,
  Enter proposes a new thread on it, with no model call (see [Topics](#topics)); Ctrl+O on that proposal
  asks the dispatcher.

## Presets and starting a thread

A new thread always names its agent, model and effort; there is no "default" launch.

- **The file**: `$XDG_CONFIG_HOME/whistle/presets.json` (`~/.config/whistle/presets.json`), or the path
  in `WHISTLE_PRESETS`. Without it the built-in list is used. A bad file is reported and the built-in
  list is used.
- `whistle presets` shows the list in use, the file and whether it is used, the dispatcher's models, and
  a warning for any model or effort that `corgi launcher models AGENT --json` does not list.
  `whistle presets --init` writes the built-in list to the file, and refuses if the file exists.
- **The file's shape**: `presets` (each `name`, `agent` `claude`, `codex` or `antigravity`, `model`, `effort`),
  `default` (a preset's name), and optionally `dispatcher` and `escalate` (each `model`, `effort`).
  Models and efforts must be plain words. For Antigravity, use the full model id from Corgi's list
  ending in the named effort, such as `gemini-4-neon-high` with `high`.
- **The built-in list**:

  | Preset | Agent | Model | Effort |
  | --- | --- | --- | --- |
  | Opus high (the default) | claude | `claude-opus-5-5` | high |
  | Opus xhigh | claude | `claude-opus-5-5` | xhigh |
  | Fable high | claude | `claude-fable-5-2` | high |
  | Fable xhigh | claude | `claude-fable-5-2` | xhigh |
  | Sol high | codex | `gpt-6.2-sol` | high |
  | Astra high | codex | `gpt-6.2-astra` | high |
  | Neon high | antigravity | `gemini-4-neon-high` | high |
  | Hydrogen high | antigravity | `gemini-4-hydrogen-high` | high |

- **Starting**: Enter on a new-thread proposal runs
  `corgi tab new --workspace W --cwd DIR --command "'<this exe>' launch-new 'FILE'"`.
  - FILE is a 0600 file under the state folder's `outbox/` that holds the agent, its flags and the
    prompt, so no shell touches your text. The new tab reads it, deletes it, and becomes
    `corgi agent AGENT FLAGS… PROMPT`.
  - Claude's flags are `--model ID --effort LEVEL`. Codex's are `-m ID -c model_reasoning_effort="LEVEL"`.
    Antigravity uses `--model ID` with the effort in the id, and takes the first prompt as `--prompt-interactive=PROMPT`.
  - The new tab also records its pane's agent, model and effort under `launched/`, in the state folder
    the launch file is in, so the thread's line can show its preset.
  - For a new topic from a card or a topic, the launch file also holds the topic's title, where it came
    from, the workspace and folder, and the preset; the new tab makes the topic file in that state folder
    before it becomes the agent.
  - For a new thread on a topic no agent is on, the topic part also holds `join`, the topic's id: the new
    tab joins that topic's file instead of making one (see [Topics](#topics)). A `join` that is not a plain
    id makes no topic at all, and the agent starts all the same.

## Sending

- The text goes to `corgi message <pane|headless:ID> --stdin`, byte for byte, once.
- A thread that is asleep (a hibernated pane) is woken with `corgi pane wake`. The tool then waits up to
  30 s for its agent to run, and messages it.
- Corgi's reply is shown (`messaged …`, `queued while it works`).
- On an error (`AgentBlocked`, `AgentBusy`, `AgentNotRunning`, `AmbiguousAgent`, `DeliveryUnknown`,
  `PasteUnsupported`, `NoAgent`, `WakeTimeout`, `WakeFailed`, and the others), the tool:
  - shows the error;
  - keeps your text (Esc goes back to it);
  - offers Tab to go to the thread;
  - never resends by itself.
  - `DeliveryUnknown` means the message may have arrived, so read the thread before sending again.
- A send in flight takes no second Enter.

## State folder

`WHISTLE_STATE`, else `CORGI_INBOX_STATE`, else `$XDG_STATE_HOME/whistle` (`~/.local/state/whistle`).

| Folder | Holds |
| --- | --- |
| `open/` | open cards, one JSON file each |
| `topics/` | topic titles and session histories, one 0600 JSON file each, written whole and renamed |
| `resolved/` | resolved cards |
| `withdrawn/` | withdrawn cards |
| `summaries/` | thread summaries |
| `outbox/` | a new thread's launch file, 0600, removed once read |
| `launched/` | the agent, model and effort Whistle started each pane on |
| `pins.json` | the pinned threads, written whole to a temporary name and renamed, 0600 |
| `pictures/` | Whistle's copies of the pictures you pasted, named by their contents |
| `restart-<token>.json` | this tab’s unsent drafts during a restart, mode 0600, read once and removed |
| `empty/` | the empty folder model calls run from |

A topic file holds `id`, `created`, `title`, `title_by` (`auto` or `owner`), `closed_at` and
`reopened_at` when it was closed, `sessions` (each with the fields of a card's asker, `joined`, `left`
when it left, and `preset` when Whistle started it; a new thread on a topic no agent was on adds itself
here, and marks the sessions before it as left), and `from` (`topic` and `card`, plain ids) on a topic
started from a card or a topic. A `from` that is not two plain ids is ignored, and the topic reads without it.

A card that offers a new topic holds `offer`: `title`, `doc` and `brief` when given, and `started` (`at`, `title`)
once a proposal for it has started; a card with no offer has no such field. An offer that is not of that shape is
ignored, and the card reads without it. A tab running older code may rewrite a card without it.

Each card file is written whole to a temporary name and renamed. Every change first claims the file, so
two changes at once cannot both win.

### Moving the old corgi-inbox folder

The state folder is never moved by itself. `whistle migrate --from DIR` is the one command that does it:

```sh
whistle migrate --from ~/.local/state/corgi-inbox
```

- It **moves** every file in DIR into Whistle's state folder (`items/` to `open/`, `answered/` to
  `resolved/`, `cards/` to `summaries/`, the rest under their own names), then **replaces DIR with a
  symlink** to the state folder.
- A name already there is skipped. What was skipped stays in the old folder, renamed to
  `DIR.left-<date>-<time>` beside the link.
- Files are moved, never rewritten. A second run finds the link and changes nothing.
- The folder is always named. Anything but exactly `--from DIR` (`--help` included) prints the usage and
  moves nothing. It refuses when DIR and the state folder overlap, or when DIR is a link to somewhere
  else.

## Thread summaries

- Each live thread has one summary, `summaries/<provider>_<session>.json`, holding `about`, `inflight`
  and `needs {kind, line}`.
- A summary comes from one `claude-haiku-5-5` call on a bounded excerpt of the thread, capped at 8,000
  characters: the first user prompt, the last three user prompts, and the last assistant message.
- Claude, Codex and Antigravity transcripts are parsed. Other providers use the last 120 lines of `corgi pane read`.
- Summaries are refreshed when a thread enters `ready` or `needs_input`, and at start for waiting threads
  and threads that have none yet.
- A summary file corgi-inbox wrote is read as it is, and rewritten in today's shape at its next refresh.
- No call is made when the transcript's size and mtime are unchanged, or when the excerpt's hash is
  unchanged. At most two calls run at once. A failed call leaves the line with Corgi's title only.

## Model calls

All model calls go through `ModelFn` in `src/model.ts`, so another CLI can replace `claude`. Each call:

- runs `claude --print --output-format json --json-schema … --system-prompt …`; the dispatcher's call
  uses `--output-format stream-json --verbose --include-partial-messages` instead and reads the lines
  as they come, to show what its model is doing, and takes its answer from the `result` line;
- turns off MCP, settings, slash commands and saved sessions (`--safe-mode --setting-sources ""
  --strict-mcp-config --mcp-config '{"mcpServers":{}}' --disable-slash-commands --no-session-persistence`);
- has no tools (`--tools ""`), except the dispatcher's Read, Grep and Glob, which run with
  `--restricted --permission-mode dontAsk`, every other tool denied, and `--add-dir` for each folder it
  may read;
- runs from an empty folder under the state folder;
- runs under `setsid`, so it is outside this pane's foreground job, which is where Corgi looks for agents;
- runs with `CORGI_*`, `CLAUDECODE` and Claude's session variables removed.

## Settings

Every setting reads `WHISTLE_X` first and the old `CORGI_INBOX_X` name second.

| Variable | Old name | What it does |
| --- | --- | --- |
| `WHISTLE_STATE` | `CORGI_INBOX_STATE` | the state folder |
| `WHISTLE_CORGI_BIN` | `CORGI_INBOX_BIN` | the `corgi` to run; then `CORGI_BIN` when it is not Corgi's own `corgi-hook`; then `corgi` on PATH |
| `WHISTLE_READONLY=1` | `CORGI_INBOX_READONLY` | refuses every Corgi command that writes |
| `WHISTLE_MODEL=fake` | `CORGI_INBOX_MODEL` | no model calls |
| `WHISTLE_CLAUDE` | `CORGI_INBOX_CLAUDE` | the `claude` binary |
| `WHISTLE_SUMMARY_MODEL` | `CORGI_INBOX_CARD_MODEL` | the summary model |
| `WHISTLE_PRESETS` | `CORGI_INBOX_PRESETS` | the presets file |
| `WHISTLE_POP` | `CORGI_INBOX_POP` | when a new card opens by itself on an idle list: `off` (or `0`) for never, or the idle seconds to wait (3 when not set) |

The presets file sets the dispatcher’s models at startup. The tab’s `/model` command overrides its normal model for the session.

## Helpers

```sh
whistle excerpt claude /path/to/transcript.jsonl   # the excerpt a summary would see; no call
whistle summary claude /path/to/transcript.jsonl   # one summary call, timed
whistle dispatch [--card ID] [--about ID] [--model M --effort E] [--prompt] TEXT|--stdin
                                                   # one dispatcher call, timed, as JSON; sends nothing
                                                   # --about ID: about that card, as Ctrl+O in it
                                                   # --prompt prints the prompt and folders, no call
whistle dispatch-eval [--limit N] [--concurrency K] [--offset N] [--model M --effort E]
                                                   # measures the dispatcher on the resolved cards
whistle presets [--init]                           # the presets in use; --init writes the file
whistle launch-new FILE                            # used by new tabs
```

`dispatch-eval` makes model calls: for each resolved card whose thread is still live, a cheap model
writes a follow-up, the dispatcher runs on it, and the first proposal is scored. Run it on a copy of the
state, with `WHISTLE_STATE` pointing at the copy and `WHISTLE_READONLY=1`.

## Native tools for Codex and Antigravity

`whistle mcp` serves `whistle_ask`, `whistle_report`, `whistle_reply`, `whistle_mine`,
`whistle_withdraw` and `whistle_topic` over stdio. Each line is one JSON-RPC message. The tools use the same inputs,
descriptions and card commands as the Claude mod. Command failures return the program's message
in a tool result with `isError: true`.

```sh
whistle hook prompt --agent codex|antigravity
whistle hook stop --agent codex|antigravity
```

Both commands read the provider's hook JSON on stdin. The prompt hook remembers card IDs under
`hooks/` in the state folder, by provider and session. Stop consumes them once, checks the open
cards with `whistle show ID --json`, and asks the agent to continue if the user's latest message
still needs a reply. A stop already continuing the turn, an empty check or a hook error exits
quietly. The [setup instructions](../README.md#teach-your-agents) include both providers' hook entries.

## The Claude mod

The `whistle` mod for Claude Code ([`mod/`](../mod) in this repository) gives Claude threads native
tools for cards: `whistle_ask`, `whistle_report`, `whistle_reply`, `whistle_mine` and
`whistle_withdraw`, and the read-only `whistle_topic`, which prints the session's topic (see
[Topics](#topics)). The rules for when to ask, when to report and when to reply sit in the tools' descriptions, so no project needs them in its agent
rules. At the end of a turn it checks that a card which asked for a reply got one, and tells the agent
once if not. Each tool runs this program with the session's own environment, so who is asking is still
taken from the environment. The command line and the tab work without it. The mod's own
[README](../mod/README.md) says how to install it; `claude plugin test mod` runs its tests.

## Tests

`bun test` runs the tests. `bun run check` runs the type check (`tsc --noEmit`). The tests use a fake
`corgi` (`test/fake-corgi`) that records its arguments and the exact bytes it receives on stdin, and a
fake model. `test/pty_drive.py OUTDIR STEPS…` drives the program in a pseudo-terminal and saves screen
text; it opens no window.

`bun docs/shots.ts [OUTDIR]` draws the README's pictures: the real tab on a made-up project, with a fake
Corgi and no model, written as SVG and turned into PNG by `rsvg-convert`. It uses a temporary state
folder and touches no real one.
