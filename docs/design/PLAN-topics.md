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

## The screen (a mock-up for the user to react to, not yet agreed)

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

## Order of work

Each package is built in its own worktree off the `topics` branch, checked by the parent, tested by an
independent pass, and merged to main when it stands on its own.

1. **TOPICS-STORE.** The topic file and its lock; `ask` and `report` give a card its topic; cards
   without one are placed by who asked; the queue groups by topic and a topic's line carries its title.
   `mine` and `show` name the topic. Nothing else on screen changes.
2. **TOPIC-VIEW.** Enter on a topic's line opens the topic as above; rename and close; the folds hold
   topics. The mock-up goes to the user first.
3. **CONTINUE.** A topic with no live session offers a new thread on it; the launch joins the new session
   to the topic and hands it the topic's open cards; `whistle topic` and its native tool.
4. **DISPATCH-TOPICS.** The dispatcher is shown topics and proposes in them: send to a topic, start a
   thread on a topic, a new topic with a title, move a card or a session, merge.

Later tickets: two sessions side by side on one topic; a session Whistle runs itself, without Corgi.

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
