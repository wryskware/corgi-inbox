# Plan: a list of declared decisions for corgi-inbox (2026-12-08)

Written by a design-review thread for the user, as the brief for a new builder thread. It is a plan, not a
spec: where it is silent, do the plain thing.

## What this is

A to-do list of the things agent threads need from the user, kept as files. An agent files an item when it
needs the user. The Inbox tab shows the items one at a time, and sends the user's answer back to the thread
that asked. Nothing more.

## Why

- The user runs ten or more agent threads at once. Each ends up waiting on the user, and the user's attention is
  the one thing that does not scale. Steve Yegge, 2026-12: "As all other bottlenecks disappear, your
  attention is the last constraint"; his backlog became several hundred items blocked on him, closed at
  about 20 a day, and he could count and sort them because each was an explicit item.
- corgi-inbox today infers one need per thread from its last message (a card). The real backlog is
  several items per thread, kept in each thread's own notes where the tab cannot see them. One Cubarium
  thread carries about ten open look questions; the tab shows one line for it.
- So the missing piece is the list in the middle. The tab and its delivery code stay as they are.

## The item

One JSON file per item under the state folder (`items/<id>.json`; answered ones move to `answered/`).
Written whole to a temporary name and renamed, so a reader never sees half a file.

- `id`, `created`, and who asked: the Corgi pane or headless session, the provider, the workspace, the
  working directory (taken from the environment the command runs in, never typed by the agent).
- `kind`: one of
  - `look`: a taste call (how something looks, sounds, reads);
  - `direction`: what to build, scope, a design choice;
  - `approval`: a go for something that cannot easily be undone;
  - `chore`: something only the user's hands can do (close an app, log in, run a command).
- `question`: one plain sentence, readable with no other context.
- `options`: short labels, each with one line on what the user would see or get. Optional for a chore.
- `pick`: the agent's own recommendation, and one line of why.
- `blocks`: what cannot go on until this is answered, in a few words. Empty if nothing waits.
- `pictures`: absolute paths, if any.
- `ships_unless`: true when the agent has already gone ahead with its pick and the user only needs to object.
  Allowed only for things that are cheap to undo.
- When answered: `answer`, `answered_at`, and whether the answer reached the thread.

## Writing side: one command any agent can run

`corgi-inbox ask --kind look --question "…" --option "A: …" --option "B: …" --pick A --why "…"
  [--blocks "…"] [--picture /abs/path.png] [--ships-unless]`

- Prints the item's id. Refuses an item with no question, or `--ships-unless` on an `approval`.
- `corgi-inbox withdraw ID` when the question no longer matters; `corgi-inbox mine` lists the caller's
  open items.
- A plain command line works for Claude, Codex and Gemini alike. No model call is involved.

## Reading side: the tab

- A new top section, **Decisions**, above "Needs you". It shows ONE item in full: the question, the
  options, the agent's pick marked, what it blocks, the picture paths, how long it has waited.
- Keys: a digit picks that option; typing writes a free answer; Enter sends; one key puts the item to
  the back of the list; Esc leaves it. No function keys.
- Order: `approval` and `chore` first, then `direction`, then `look`; within a kind, items with a
  non-empty `blocks` first, then oldest. No model ranking.
- The answer goes to the asking thread through the existing send path (`corgi message … --stdin`, waking
  a sleeping pane), as: `Answer to your question "<question>": <answer>`. The existing rules hold:
  nothing is sent without the user's Enter, nothing is resent by itself, an error keeps the answer.
- A thread that no longer exists: the item stays, marked "thread gone", and the router box can send the
  answer to another thread. Items must outlive threads; the user closes threads often.
- **Ships-unless items** do not take a turn in the list. They sit in a digest ("12 shipped without you"),
  each one line with the pick; one key objects to an item, which turns it into a normal item with
  The user's objection sent to the thread.
- **A daily count** on the status line: items in today, items closed today, open, the oldest's age. This
  is how the user sees how many threads their attention can carry.
- The cards stay as the fallback for threads that filed nothing.
- Below "Needs you", only working threads are listed (the user, 2026-12-08: the old "All threads" took 22 of
  40 lines, mostly idle threads from other projects). Idle, done and asleep threads fold into one line,
  "▸ N idle or asleep", which Enter or a click opens and closes.

## Order of work

1. The item files and `ask` / `withdraw` / `mine`.
2. The Decisions section and answering, through the existing send path.
3. The ships-unless digest and the daily count.
4. Only if the user still wants it afterwards: a Claude Code mod (as
   `~/wryskware/claude-mods/mods/labd-watch` is) that offers `ask` as a native tool and
   delivers answers to sessions outside Corgi. The command line and the tab must work without it.
   **Not wanted now (the user, 2026-12-08, via the design-review thread).** The risk worth watching is a
   different one: an agent asks in chat and never files. The user watches for two days whether agents file.
   If they do not, the thing to build is a hook that notices a reply ending in a question with nothing
   filed and tells the agent to file it; that is not to be built yet either.

Tests as the repository already does them: the fake `corgi`, no real model, the pseudo-terminal driver,
and an independent test pass that derives its expectations from this plan, not from the code.

## Not part of this

- No server, database, web page or dashboard. No model call to rank, merge or answer items.
- Corgi itself is not modified.
- The one line that tells agents to use `ask` ("a question for the user is filed with `corgi-inbox ask`; a
  small look call that is cheap to undo is shipped and filed as ships-unless") is not this thread's to
  add. Cubarium's agent rules are being rewritten today (backup and notes under
  `/archive/keep/cubarium/2026-12-08-rules/`); give the user the line when the tool works.
  **Added on the user's go, 2026-12-08 ("i think you can update the rules now"):** the paragraph is under
  "Working with the user" in Cubarium's AGENTS.md, and hard limit 10 points to it (Cubarium commit
  `04fc3845e`).
- Moving the existing backlog in (each thread filing the open questions from its own notes) is a
  one-off for the user to trigger once the tool works.

## For the user to decide (bring these one at a time, when the work reaches them)

1. Where the line sits between a look call that may ship without you and one that must wait.
   **Decided by the user, 2026-12-08: "A, go with that line".** A look call ships (filed with
   `--ships-unless`) only when one revert undoes it, nothing else will be built on it before the user looks,
   and it is not a first impression (title screen, logo, store page) or a style other work will copy;
   every other question waits. The line for agents' rules:
   > A question for the user is filed with `~/wryskware/corgi-inbox/corgi-inbox ask` (`--help`
   > lists the fields). A look call is shipped and filed with `--ships-unless` only when one revert undoes
   > it, nothing else will be built on it before the user looks, and it is not a first impression or a style
   > other work will copy; every other question waits.
2. Whether pictures should show inside the tab, or the full path is enough.
   **Decided by the user, 2026-12-08: "B, click to open. i assume i have this open in a corgi tab anyway so
   as long as the file is show we just use corgis image view and opening".** The whole path is shown
   (wrapped, never cut), and a click on it opens the picture in Corgi's image view
   (`corgi action open-image PATH --viewer ID`, the viewer showing the tab). No picture inside the tab.
3. Whether an unanswered ships-unless item ever leaves the digest by itself, and after how long.
   **Decided by the user, 2026-12-08: "B, 3 days".** A ships-unless item with no objection leaves the digest
   after 3 days. It is closed as "no objection" (`reached: false`), nothing is sent to the thread, and it
   counts as closed that day.
