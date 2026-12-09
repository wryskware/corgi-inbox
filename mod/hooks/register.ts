// whistle: Whistle's card commands as native tools for a Claude thread, and a
// check at the end of a turn that a card which asked this thread for a reply got one.
//
// 1. `session.start` registers whistle_ask, whistle_report, whistle_reply, whistle_mine,
//    whistle_withdraw and the read-only whistle_topic; the rules for using them are in their descriptions. A
//    `tool.call` hook on each runs the `whistle` program (WHISTLE_EXE, else the one
//    on PATH) with the session's environment, so the program still tells who asks.
// 2. `prompt.submit` (the main conversation's prompts) notes each `[whistle card ID]`
//    message whose last line starts `(Reply on the card`, in `$.state`.
// 3. `turn.complete` of the main conversation stamps those cards with how the turn
//    ended. When the session next goes idle (`session.state`), so the turn has ended
//    and nothing queued is left to run, each card stamped `answer` is looked at with
//    `whistle show ID --json`; if it is still open and no agent message is newer than
//    the owner's last, the agent is told once, by a prompt of this mod's. Every
//    stamped card is then forgotten, told or not, so it never loops. An interrupted or
//    failed turn, a resolved or withdrawn card, and a `whistle` that cannot run say
//    nothing.
// No status line, no model call, no pane, no notification; it never answers for the agent.

import type { EngineInterface, Register } from 'claude-code'

import type { PendingCard } from '../types'
import {
  ASK_DESCRIPTION,
  ASK_SCHEMA,
  MINE_DESCRIPTION,
  MINE_SCHEMA,
  REPLY_DESCRIPTION,
  REPLY_SCHEMA,
  REPORT_DESCRIPTION,
  REPORT_SCHEMA,
  TOPIC_DESCRIPTION,
  TOPIC_SCHEMA,
  WITHDRAW_DESCRIPTION,
  WITHDRAW_SCHEMA,
  callTool, cardsWantingReply, reminder, unanswered, type Ran, type ToolName,
} from './whistle'

const RUN_TIMEOUT_MS = 20_000

/** Runs `whistle ARGS` with the session's environment (CORGI_PANE, the session id), so the program knows who asks. */
async function runWhistle(host: EngineInterface, args: string[], stdin?: string): Promise<Ran> {
  let exe = 'whistle'
  try {
    exe = (await host.env.get('WHISTLE_EXE')) || 'whistle'
  } catch {
    // Unreadable: the one on PATH.
  }
  let env: Record<string, string> = {}
  try {
    env = await host.process.hookEnv()
  } catch {
    // Without the session's variables the program still runs; who asks comes from CORGI_PANE alone.
  }
  try {
    const ran = await host.process.run([exe, ...args], {
      env,
      timeoutMs: RUN_TIMEOUT_MS,
      ...(stdin !== undefined ? { stdin } : {}),
    })
    if (ran.exitCode === 0) return { ok: true, out: ran.stdout.trim() }
    return { ok: false, error: (ran.stderr.trim() || ran.stdout.trim() || `${exe} exited ${ran.exitCode}`) }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      isMissing: true,
      error: `Could not run Whistle (\`${exe}\`: ${why}). Put the \`whistle\` program on PATH, or set WHISTLE_EXE to its full path in the environment Claude Code starts in, then try again. Until then, ask in your reply.`,
    }
  }
}

const PLUGIN = 'whistle'
const pendingRef = { plugin: 'whistle', key: 'pending' } as const

/** One check at a time: a burst of idle states must not tell the agent twice. */
let checking = false

async function pendingOf($: EngineInterface): Promise<PendingCard[]> {
  const { value } = await $.state.get(pendingRef)
  return Array.isArray(value) ? value.filter(card => card && typeof card.id === 'string') : []
}

/** After a turn that got a card's message: tell the agent once about each card left with no reply. */
async function check($: EngineInterface) {
  if (checking) return
  checking = true
  try {
    const pending = await pendingOf($)
    const done = pending.filter(card => card.ended !== undefined)
    if (!done.length) return
    // Forget them first: whatever the check finds, a card is looked at once.
    await $.state.set(
      pendingRef,
      pending.filter(card => card.ended === undefined),
    )
    const ids = done.filter(card => card.ended === 'answer').map(card => card.id)
    if (!ids.length) return
    const waiting = await unanswered(args => runWhistle($, args), ids)
    if (waiting.length) void $.prompt.submit({ text: reminder(waiting) }).catch(() => undefined)
  } catch {
    // Best effort: a check that fails says nothing.
  } finally {
    checking = false
  }
}

/** A tool hook that failed inside the mod still answers the call. */
const failed = () => ({ deny: 'The whistle mod failed on this call. Try again, or run the `whistle` program from the shell.' })

async function handle($: EngineInterface, name: ToolName, e: unknown) {
  const ran = await callTool((args, stdin) => runWhistle($, args, stdin), name, e as Record<string, unknown>)
  return ran.ok ? { result: ran.out } : { deny: ran.error }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'whistle_ask',
      description: ASK_DESCRIPTION,
      inputSchema: ASK_SCHEMA,
      isDeferred: false,
      title: 'Whistle ask',
    })
    await $.tool.register({
      name: 'whistle_report',
      description: REPORT_DESCRIPTION,
      inputSchema: REPORT_SCHEMA,
      isDeferred: false,
      title: 'Whistle report',
    })
    await $.tool.register({
      name: 'whistle_reply',
      description: REPLY_DESCRIPTION,
      inputSchema: REPLY_SCHEMA,
      isDeferred: false,
      title: 'Whistle reply',
    })
    await $.tool.register({
      name: 'whistle_mine',
      description: MINE_DESCRIPTION,
      inputSchema: MINE_SCHEMA,
      isReadOnly: true,
      title: 'Whistle mine',
      searchHint: "this thread's open Whistle cards for the user",
    })
    await $.tool.register({
      name: 'whistle_withdraw',
      description: WITHDRAW_DESCRIPTION,
      inputSchema: WITHDRAW_SCHEMA,
      title: 'Whistle withdraw',
      searchHint: 'take back a Whistle card for the user',
    })
    await $.tool.register({
      name: 'whistle_topic',
      description: TOPIC_DESCRIPTION,
      inputSchema: TOPIC_SCHEMA,
      isReadOnly: true,
      title: 'Whistle topic',
      searchHint: "this session's Whistle topic: its open cards and the user's answers",
    })
    return next(e)
  })

  on('tool.call', { tool: 'mcp__whistle__whistle_ask' }, async ($, e) => handle($, 'whistle_ask', e)).catch(failed)
  on('tool.call', { tool: 'mcp__whistle__whistle_report' }, async ($, e) => handle($, 'whistle_report', e)).catch(failed)
  on('tool.call', { tool: 'mcp__whistle__whistle_reply' }, async ($, e) => handle($, 'whistle_reply', e)).catch(failed)
  on('tool.call', { tool: 'mcp__whistle__whistle_mine' }, async ($, e) => handle($, 'whistle_mine', e)).catch(failed)
  on('tool.call', { tool: 'mcp__whistle__whistle_withdraw' }, async ($, e) => handle($, 'whistle_withdraw', e)).catch(failed)
  on('tool.call', { tool: 'mcp__whistle__whistle_topic' }, async ($, e) => handle($, 'whistle_topic', e)).catch(failed)

  // 2. A card's message that wants a reply: remember it until its turn has ended.
  on('prompt.submit', async ($, e, next) => {
    try {
      if (!(e.origin.kind === 'plugin' && e.origin.name === PLUGIN)) {
        const ids = cardsWantingReply(e.text)
        if (ids.length) {
          const pending = await pendingOf($)
          const kept = pending.filter(card => !ids.includes(card.id))
          await $.state.set(pendingRef, [...kept, ...ids.map(id => ({ id }))])
        }
      }
    } catch {
      // Not remembered: no reminder for it, and the prompt goes on.
    }
    return next(e)
  }).catch(($, e, next) => next(e)) // never holds a prompt back

  // 3. The main conversation's turn ended: stamp how, and check once the session is idle.
  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    if (e.agentId !== undefined) return ended
    try {
      const pending = await pendingOf($)
      if (pending.length) await $.state.set(pendingRef, pending.map(card => ({ ...card, ended: e.reason })))
    } catch {
      // Unstamped cards wait for the next turn's end.
    }
    return ended
  })

  on('session.state', async ($, e, next) => {
    const state = await next(e)
    if (e.status === 'idle') await check($)
    return state
  })
}
