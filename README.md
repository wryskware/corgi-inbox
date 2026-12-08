# corgi-inbox

A terminal program for a Corgi tab. Agents file the things they need from you as decisions, and the tab
brings them to you one at a time and sends your answer back to the thread that asked. It also shows
which agent threads are waiting for you, with one line on what each one wants. Its router box takes a message, suggests which thread it belongs to, and sends it
only when you press Enter on that suggestion. Your words are sent unchanged. Corgi itself is not modified.

## Open it

```sh
corgi tab new --name Inbox --workspace <ID> --command /home/wrysk/wryskware/corgi-inbox/corgi-inbox
```

It needs Bun (1.4.5 or later), `corgi` on PATH, `claude` for the summaries, and `setsid` (util-linux).

## Decisions: what agents ask you

An agent files an item when it needs you, from its own shell:

```sh
corgi-inbox ask --kind look --question "Which sky colour should the title screen use?" \
  --option "A: dark blue, reads as night" --option "B: violet dusk, matches the logo" \
  --pick B --why "ties the title to the logo" [--blocks "title render"] \
  [--picture /abs/path.png] [--ships-unless]
corgi-inbox withdraw ID     # the question no longer matters
corgi-inbox mine [--json]   # this thread's open items
```

- `ask` prints the item's id. `corgi-inbox ask --help` lists the fields.
- **Kinds**:
  - `look`: a taste call;
  - `direction`: what to build, scope, a design choice;
  - `approval`: a go for something that cannot easily be undone;
  - `chore`: something only your hands can do.
- **Options**: at most 9, written `"LABEL: what you would see or get"`. Every kind but a chore needs
  them, and options need `--pick` (one of the labels) and `--why`.
- **`--ships-unless`**: the agent already went ahead with its pick and you only need to object. It is
  refused on anything but a look, and without a pick. Wrysk's line (2026-12-08): it is for a look
  call that one revert undoes, that nothing else will be built on before Wrysk looks, and that is not
  a first impression or a style other work will copy; every other question waits. Pictures must be absolute paths that exist.
- **Who asked** is taken from the environment, never typed: `CORGI_PANE`, then Corgi's own list for
  the workspace, provider and session. A thread outside a pane is matched to a headless session by
  its provider's session variable. The working folder is recorded too.
- **Files**: one JSON file per item under the state folder:
  - open ones in `items/<id>.json`;
  - answered ones in `answered/`, with `answer`, `answered_at`, `reached` and `sent_to`;
  - withdrawn ones in `withdrawn/`.
  Each is written whole to a temporary name and renamed.

## Screen

- **Decisions** (below the router line): one open item in full. It shows:
  - its kind, how long it has waited, and which thread asked;
  - the question, what it blocks, and the options, with the agent's pick marked and its why;
  - each picture's whole path. A click on it runs `corgi action open-image PATH --viewer ID`, which
    opens it in Corgi's own image view, in the viewer showing this tab (Wrysk, 2026-12-08).
  - **Keys**:
    - **a digit** picks that option, while the answer line is empty;
    - **typing** writes a free answer, or a note after a picked option;
    - **Enter** sends;
    - **Tab** puts the item to the back of the list (its draft is dropped);
    - **Esc** leaves the section for the router box, and **Tab** with an empty router box comes back.
  - **Order**: `approval` and `chore`, then `direction`, then `look`. Within a kind, items that block
    something come first, then the oldest.
  - The item on screen stays until it is answered, withdrawn or put back. A new item waits its turn, so
    it never takes a key meant for the one you are reading.
  - **The answer** goes to the asking thread through the same send path as the router box, as
    `Answer to your question "<question>": <answer>`. Nothing is sent without your Enter, nothing is
    resent by itself, and an error keeps the answer (Esc, then Enter, sends it again).
  - **A thread that is gone**: the item stays, marked "thread gone". Enter puts the answer into the
    router box, which proposes threads, and the item is closed when that send succeeds.
- **Shipped without you**: the ships-unless items, one line each with the pick. They do not take a
  turn in the Decisions section. One with no objection leaves the list after 3 days (Wrysk,
  2026-12-08). It is closed into `answered/` as "no objection" with `reached: false`, and nothing is
  sent to the thread. Select one with ↑ / ↓ and press Enter to object. The item becomes a
  normal one and comes on screen, and your answer goes as
  `Objection to what you shipped for "<question>" (you went ahead with <pick>): <answer>`.
- **The status line** counts today's items: filed, closed (answered or withdrawn), open now, and the
  oldest open one's age. Ships-unless items are not counted as open.
- **Router line** (top). Type a message and press Enter. One model call ranks the threads. The screen
  shows the top pick, the next two, and "New thread in <workspace>".
  - **Enter** sends to the selected choice.
  - **Tab** goes to that thread without sending.
  - **↑ / ↓** change the choice.
  - **Esc** cancels and keeps your text.
  - Nothing is ever sent without that Enter.
- **Needs you**: the threads where Corgi reports `needs_input`, the `ready` section, or unread output.
  Threads with `needs_input` come first, then the ones that have waited longest. Each row shows a tag,
  the workspace and title, how long it has waited, and the card's one-line summary. A thread that has
  filed decisions shows how many instead: the card is the fallback for threads that filed nothing.
- **Working**: the threads that wait on nothing but are running a turn (or that Corgi reports `blocked`),
  dimmer. Each row shows its state and the card's "about" line. Idle, done and asleep threads fold into
  one line ("▸ 18 idle or asleep"); Enter or a click on that line lists them under it, and again hides them.
- Click a row, or select it with ↑ / ↓ and press Enter while the box is empty. Corgi then shows that
  thread in the viewer that is showing this tab (`corgi focus PANE --viewer ID`). If it can't tell which
  viewer that is, the status line says so; it never guesses.
- **Ctrl+C** clears the box, and quits when the box is empty. No function keys are used.

### Tags

| Tag        | Comes from                                                   |
|------------|--------------------------------------------------------------|
| `approval` | Corgi's `needs_input` (a prompt waiting in the pane)         |
| `question` | The card: the last message asks you something                |
| `blocked`  | The card: the thread can't go on without you                 |
| `done`     | Anything else that is waiting                                |

## Sending

- The text goes to `corgi message <pane|headless:ID> --stdin`, byte for byte.
- A thread that is asleep (a hibernated pane) is woken with `corgi pane wake`. The tool then waits up to
  30 s for its agent to run, and messages it.
- Corgi's reply is shown (`messaged …`, `queued while it works`).
- On an error (`AgentBlocked`, `AgentBusy`, `AgentNotRunning`, `AmbiguousAgent`, `DeliveryUnknown`, and
  the others), the tool:
  - shows the error;
  - keeps your text;
  - offers Tab to go to the thread;
  - never resends by itself.
  - `DeliveryUnknown` means the message may have arrived, so read the thread before sending again.
- **A new thread** opens with `corgi tab new --workspace W --cwd DIR --command '<this exe>' launch-new FILE`.
  - The new tab runs `corgi agent claude <text>`, which is Corgi's discovered Claude with your text as
    its first prompt.
  - The text passes through a 0600 file under `~/.local/state/corgi-inbox/outbox/`, never through a
    shell. The new tab deletes the file once it has read it.

## Cards

- Each live thread has one card, `~/.local/state/corgi-inbox/cards/<provider>_<session>.json`, holding
  `about`, `inflight` and `needs {kind, line}`.
- A card comes from one `claude-haiku-5-5` call on a bounded excerpt of the thread, capped at 8,000
  characters:
  - the first user prompt;
  - the last three user prompts;
  - the last assistant message.
- Claude and Codex transcripts are parsed. Other providers use the last 120 lines of `corgi pane read`.
- When cards are refreshed:
  - when a thread enters `ready` or `needs_input`;
  - at start, for waiting threads and threads that have no card yet.
- No call is made when the transcript's size and mtime are unchanged, or when the excerpt's hash is
  unchanged.
- At most two calls run at once. A failed call leaves the row with Corgi's title only.

## Model calls

All model calls go through `ModelFn` in `src/model.ts`, so another CLI can replace `claude`. Each call:

- runs `claude --print --output-format json --json-schema … --system-prompt …`;
- turns off tools, MCP, settings, slash commands and saved sessions (`--safe-mode --setting-sources ""
  --strict-mcp-config --mcp-config '{"mcpServers":{}}' --tools "" --disable-slash-commands
  --no-session-persistence --effort low`);
- runs from an empty folder under the state folder;
- runs under `setsid`, so it is outside this pane's foreground job, which is where Corgi looks for agents;
- runs with `CORGI_*`, `CLAUDECODE` and Claude's session variables removed.

The transcript and your message reach the model inside data fences, and the model is told not to follow
instructions in them.

Environment:

| Variable                   | What it does                                                            |
|----------------------------|-------------------------------------------------------------------------|
| `CORGI_INBOX_BIN`          | the `corgi` to run                                                      |
| `CORGI_BIN`                | used when it is not Corgi's own `corgi-hook`                            |
| `CORGI_INBOX_READONLY=1`   | refuses every Corgi command that writes                                 |
| `CORGI_INBOX_MODEL=fake`   | no model calls                                                          |
| `CORGI_INBOX_STATE`        | the state folder                                                        |
| `CORGI_INBOX_CARD_MODEL`   | the card model                                                          |
| `CORGI_INBOX_ROUTE_MODEL`  | the routing model                                                       |
| `CORGI_INBOX_CLAUDE`       | the `claude` binary                                                     |

## Helpers

```sh
corgi-inbox excerpt claude /path/to/transcript.jsonl   # the excerpt a card would see; no call
corgi-inbox card claude /path/to/transcript.jsonl      # one card call, timed
corgi-inbox route "message"                            # one routing call, timed; sends nothing
```

## Tests

`bun test` runs the unit tests. They use a fake `corgi` (`test/fake-corgi`) that records its arguments
and the exact bytes it receives on stdin, and a fake model. `test/pty_drive.py OUT STEPS…` drives the
program in a pseudo-terminal and saves screen text. It opens no window.
