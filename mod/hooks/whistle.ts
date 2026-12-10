// Shared by the Claude mod and the Whistle CLI. Only the caller chooses how to run a card command.

/** A `whistle` run: its standard output, or an error the agent can act on. */
export type Ran = { ok: true; out: string } | { ok: false; error: string; isMissing?: boolean }

export type RunWhistle = (args: string[], stdin?: string) => Promise<Ran>

const KINDS = ['look', 'direction', 'approval', 'chore'] as const
const PRIORITIES = ['low', 'normal', 'high'] as const

// ---- the tools ----

/** When and how to offer a new topic, the same on whistle_ask and whistle_report. */
const OFFER_TEXT = `offer_topic, offer_doc, offer_brief: when your work turns up something that deserves its own topic and is not yours to do now, offer it as a new topic and say why in the card; never start it yourself. offer_topic is its title in a few words (at most 80 characters). offer_doc is an absolute path to a doc you wrote for whoever picks it up; offer_brief is a few words for them (at most 2000 characters; anything longer goes in the doc). The user starts it with one key, or leaves it.`

export const ASK_DESCRIPTION = `File a question for the user as a card in Whistle, the user's inbox, and get the card's id. A question for the user is filed here, not asked in your reply: the user reads questions in the inbox, not in each thread. The answer comes back as a message beginning [whistle card ID].

kind:
- look: a taste call: how something looks, sounds or reads
- direction: what to build, scope, a design choice
- approval: a go for something that cannot easily be undone
- chore: something only the user's hands can do (the one kind that may have no options)

question: one plain sentence, readable with no other context.
options: at most 9, each "LABEL: what the user would see or get", e.g. "A: dark blue, reads as night".
pick and why: your own recommendation (one option's label) and one line of why; needed whenever there are options.
priority: low, or normal (the default). high only with blocks, saying what cannot go on until the user answers. An approval is always high: leave priority out.
ships_unless: A look call is shipped and filed with ships_unless only when one revert undoes it, nothing else will be built on it before the user looks, and it is not a first impression or a style other work will copy; every other question waits. With it you have already gone ahead with your pick, and the user only needs to object.
${OFFER_TEXT}

One subject, one card: a follow-up on a subject that already has a card is a whistle_reply on that card; a new subject is a new ask. Something the user should know that asks nothing is a whistle_report. Who is asking is taken from this session; never type it.`

export const REPORT_DESCRIPTION = `File a report for the user as a card in Whistle, the user's inbox, and get the card's id: something the user should know, with no question in it. The user reads the inbox, not each thread, so something the user needs to know that is only in your reply may never be seen.

File a report:
- when work the user is waiting on is finished, or has failed;
- when you stop to wait on something long (a build, a training run), saying what you will do when it ends;
- when there are results worth looking at: attach pictures.
One report when it matters, not one per step; routine progress stays in the thread.

text: at most 4000 characters, line breaks kept. The first line names the report in the user's list, so make it stand on its own; put long detail in a file and give its path.
priority: normal (the default) or low. high when the user asked to be told at once ("get back to me asap"), or when something the user relies on is broken.
pictures: absolute paths of images.
${OFFER_TEXT}

A question goes through whistle_ask, not here; a follow-up on a subject that already has a card is a whistle_reply on that card. If the user replies on the report, it comes as a message beginning [whistle card ID]. Who is reporting is taken from this session; never type it.`

export const REPLY_DESCRIPTION = `Put your words on a Whistle card: your answer to the user there, or a follow-up on the same subject. A message beginning [whistle card ID] came from that card. When its last line asks for a reply ("(Reply on the card, not here: ...)"), answer with this tool on that card, not in your reply text: the user reads the card, not this thread. When the message says no reply is needed, reply only to come back on it; that reopens the card with its history.

A follow-up on the same subject is a reply on that card; a new subject is a new whistle_ask. Only the thread a card is with can reply on it.
text: at most 4000 characters, line breaks kept; put long detail in a file and give its path.
options, pick, why: a new set of choices, written as for whistle_ask.
pictures: absolute paths of images.`

export const MINE_DESCRIPTION =
  "List this thread's open Whistle cards and whose turn each is. \"your turn\" means the user is waiting on your whistle_reply on that card."

export const WITHDRAW_DESCRIPTION =
  'Take back an open Whistle card this thread filed, once the question no longer matters or the user has answered it in this thread.'

export const TOPIC_DESCRIPTION = `Read a topic in Whistle, the user's inbox. A topic is what your cards are filed on: it outlives the sessions that work on it. This prints its title and id, whether it is closed, the topic it was started from, its sessions (which one is you), its open cards and whose turn each is, and its recent history: the last 10 closed cards, each with the user's answer. It changes nothing.

Use it when you were started on a topic that existed before you (your brief says so), to read what was asked and answered there before you go on; and to see what the user already answered on your topic before you ask again. With no id it is this session's own topic; a session that has filed nothing yet is on none. whistle_mine still lists only this thread's open cards.
id: another topic's id, to read that topic instead.`

const OPTION_ITEMS = { type: 'string', description: '"LABEL: what the user would see or get"' }

const OFFER_PROPERTIES = {
  offer_topic: { type: 'string', description: "A new topic you offer the user: its title, in a few words (at most 80 characters)." },
  offer_doc: { type: 'string', description: 'With offer_topic: an absolute path to a doc you wrote for whoever picks it up.' },
  offer_brief: { type: 'string', description: 'With offer_topic: a few words for that session, at most 2000 characters.' },
} as const

export const ASK_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: KINDS },
    question: { type: 'string', description: 'One plain sentence, readable with no other context.' },
    options: { type: 'array', items: OPTION_ITEMS, maxItems: 9 },
    pick: { type: 'string', description: "Your recommendation: one option's label." },
    why: { type: 'string', description: 'One line of why you pick it.' },
    priority: { type: 'string', enum: PRIORITIES, description: 'low or normal (default); high only with blocks.' },
    blocks: { type: 'string', description: 'What cannot go on until this is answered, in a few words.' },
    pictures: { type: 'array', items: { type: 'string', description: 'An absolute path to an image.' } },
    ships_unless: { type: 'boolean', description: 'Only for a look call that may ship (see the rule above).' },
    ...OFFER_PROPERTIES,
  },
  required: ['kind', 'question'],
} as const

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: "The card's id, as in [whistle card ID]." },
    text: { type: 'string', description: 'Your words, at most 4000 characters.' },
    options: { type: 'array', items: OPTION_ITEMS, maxItems: 9 },
    pick: { type: 'string' },
    why: { type: 'string' },
    pictures: { type: 'array', items: { type: 'string' } },
  },
  required: ['id', 'text'],
} as const

export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'What the user should know, at most 4000 characters; the first line names it.' },
    priority: {
      type: 'string',
      enum: PRIORITIES,
      description: 'normal (default) or low; high when the user asked to be told at once or something the user relies on is broken.',
    },
    pictures: { type: 'array', items: { type: 'string', description: 'An absolute path to an image.' } },
    ...OFFER_PROPERTIES,
  },
  required: ['text'],
} as const

export const MINE_SCHEMA = { type: 'object', properties: {} } as const

export const TOPIC_SCHEMA = {
  type: 'object',
  properties: { id: { type: 'string', description: "A topic's id; leave it out for this session's own topic." } },
} as const

export const WITHDRAW_SCHEMA = {
  type: 'object',
  properties: { id: { type: 'string', description: "The card's id." } },
  required: ['id'],
} as const

export type AskInput = {
  kind?: unknown
  question?: unknown
  options?: unknown
  pick?: unknown
  why?: unknown
  priority?: unknown
  blocks?: unknown
  pictures?: unknown
  ships_unless?: unknown
} & OfferFields

/** The offer's fields, on whistle_ask and whistle_report. */
export type OfferFields = { offer_topic?: unknown; offer_doc?: unknown; offer_brief?: unknown }

export type ReplyInput = { id?: unknown; text?: unknown; options?: unknown; pick?: unknown; why?: unknown; pictures?: unknown }

export type ReportInput = { text?: unknown; priority?: unknown; pictures?: unknown } & OfferFields

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const strs = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

/** `--name=value`, so a value that starts with a dash is never read as a flag. */
const flag = (name: string, value: string) => `--${name}=${value}`

function choiceArgs(input: { options?: unknown; pick?: unknown; why?: unknown; pictures?: unknown }): string[] {
  const args = strs(input.options).map(option => flag('option', option))
  const pick = str(input.pick)
  const why = str(input.why)
  if (pick !== undefined) args.push(flag('pick', pick))
  if (why !== undefined) args.push(flag('why', why))
  for (const picture of strs(input.pictures)) args.push(flag('picture', picture))
  return args
}

/** The offer's flags. A field left empty is not given, so an empty optional field never refuses a filing. */
function offerArgs(input: OfferFields): string[] {
  const args: string[] = []
  for (const [name, field] of [['offer-topic', 'offer_topic'], ['offer-doc', 'offer_doc'], ['offer-brief', 'offer_brief']] as const) {
    const value = str(input[field])
    if (value !== undefined && value.trim()) args.push(flag(name, value))
  }
  return args
}

/** `whistle ask …` for the tool's input; the program checks the rules and says what is wrong. */
export function askArgs(input: AskInput): string[] {
  const args = ['ask']
  for (const name of ['kind', 'question', 'priority', 'blocks'] as const) {
    const value = str(input[name])
    if (value !== undefined) args.push(flag(name, value))
  }
  args.push(...choiceArgs(input))
  if (input.ships_unless === true) args.push('--ships-unless')
  args.push(...offerArgs(input))
  return args
}

/** A card id as Whistle makes them (`20261208-abcde`): never a flag, never a path. */
export const isCardId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(id)

/** `whistle reply ID --stdin …`; the text goes on standard input, so its length and first character never matter. */
export function replyArgs(input: ReplyInput): string[] {
  return ['reply', String(input.id), '--stdin', ...choiceArgs(input)]
}

/** `whistle report --stdin …`; the text goes on standard input, as a reply's does. */
export function reportArgs(input: ReportInput): string[] {
  const args = ['report', '--stdin']
  const priority = str(input.priority)
  if (priority !== undefined) args.push(flag('priority', priority))
  for (const picture of strs(input.pictures)) args.push(flag('picture', picture))
  args.push(...offerArgs(input))
  return args
}

/** `whistle topic [ID]`: no id, or an empty one, is this session's own topic. The id is checked in `callTool`. */
export function topicArgs(input: { id?: unknown }): string[] {
  const id = str(input.id)?.trim()
  return id ? ['topic', id] : ['topic']
}

export const tools = [
  { name: 'whistle_ask', description: ASK_DESCRIPTION, inputSchema: ASK_SCHEMA },
  { name: 'whistle_report', description: REPORT_DESCRIPTION, inputSchema: REPORT_SCHEMA },
  { name: 'whistle_reply', description: REPLY_DESCRIPTION, inputSchema: REPLY_SCHEMA },
  { name: 'whistle_mine', description: MINE_DESCRIPTION, inputSchema: MINE_SCHEMA },
  { name: 'whistle_withdraw', description: WITHDRAW_DESCRIPTION, inputSchema: WITHDRAW_SCHEMA },
  { name: 'whistle_topic', description: TOPIC_DESCRIPTION, inputSchema: TOPIC_SCHEMA },
] as const

export type ToolName = typeof tools[number]['name']

/** Check ids before they reach the command line. The program validates the card fields. */
export async function callTool(run: RunWhistle, name: ToolName, input: Record<string, unknown>): Promise<Ran> {
  const text = typeof input.text === 'string' ? input.text : ''
  switch (name) {
    case 'whistle_ask': {
      const filed = await run(askArgs(input))
      return filed.ok ? { ok: true, out: `Filed card ${filed.out}. The user's answer comes as a message beginning [whistle card ${filed.out}]; don't wait for it.` } : filed
    }
    case 'whistle_report': {
      const filed = await run(reportArgs(input), text)
      return filed.ok ? { ok: true, out: `Filed report ${filed.out}. Nothing waits on it; if the user replies, it comes as a message beginning [whistle card ${filed.out}].` } : filed
    }
    case 'whistle_mine':
      return run(['mine'])
    case 'whistle_topic': {
      const args = topicArgs(input)
      if (args[1] !== undefined && !isCardId(args[1])) return { ok: false, error: `"${args[1]}" is not a topic id: leave id out for this session's own topic.` }
      return run(args)
    }
    case 'whistle_withdraw':
    case 'whistle_reply': {
      if (!isCardId(input.id)) return { ok: false, error: `"${String(input.id)}" is not a card id: \`whistle_mine\` lists this thread's open cards.` }
      if (name === 'whistle_withdraw') return run(['withdraw', input.id])
      const replied = await run(replyArgs(input), text)
      if (!replied.ok) return replied
      const reopened = replied.out.includes('(reopened)') ? ', which opened it again' : ''
      return { ok: true, out: `Replied on card ${input.id}${reopened}. It is the user's turn; the answer comes as a message beginning [whistle card ${input.id}].` }
    }
  }
}

// ---- a card's message, and whether it still waits on this thread ----

const CARD_MARK = /\[whistle card ([A-Za-z0-9][\w.-]*)\]/g

/**
 * The cards in a prompt whose message wants a reply: each `[whistle card ID]`
 * starts a message that runs to the next one, and wants a reply when its last
 * line starts `(Reply on the card`.
 */
export function cardsWantingReply(text: string): string[] {
  const marks = [...text.matchAll(CARD_MARK)]
  const ids: string[] = []
  marks.forEach((mark, i) => {
    const end = marks[i + 1]?.index ?? text.length
    const lines = text.slice(mark.index ?? 0, end).split('\n').map(line => line.trim()).filter(Boolean)
    const last = lines.at(-1) ?? ''
    const id = mark[1] ?? ''
    if (id && last.startsWith('(Reply on the card') && !ids.includes(id)) ids.push(id)
  })
  return ids
}

type ShownMessage = { at?: unknown; from?: unknown }
type Shown = { status?: unknown; card?: { party?: unknown; messages?: unknown } }

/**
 * Whether `whistle show ID --json` says the card waits on this thread: open, with
 * a thread, and no agent message newer than the owner's last. Anything else
 * (resolved, withdrawn, with the dispatcher, unreadable) is false.
 */
export function waitsOnAgent(json: string): boolean {
  let shown: Shown
  try {
    shown = JSON.parse(json) as Shown
  } catch {
    return false
  }
  if (shown.status !== 'open' || !shown.card || shown.card.party !== 'thread') return false
  const messages = (Array.isArray(shown.card.messages) ? shown.card.messages : []) as ShownMessage[]
  const at = (m: ShownMessage) => (typeof m.at === 'string' ? Date.parse(m.at) : NaN)
  const owner = Math.max(...messages.filter(m => m.from === 'owner').map(at).filter(t => !Number.isNaN(t)))
  if (!Number.isFinite(owner)) return false
  return !messages.some(m => m.from === 'agent' && at(m) > owner)
}

/** The cards of `ids` that still wait on this thread's reply; a card `whistle` cannot show is left out. */
export async function unanswered(run: RunWhistle, ids: string[]): Promise<string[]> {
  const waiting: string[] = []
  for (const id of ids) {
    const shown = await run(['show', id, '--json'])
    if (!shown.ok) {
      if (shown.isMissing) return [] // no program: say nothing at all
      continue
    }
    if (waitsOnAgent(shown.out)) waiting.push(id)
  }
  return waiting
}

/** What the agent is told, once, when a turn ended with these cards unanswered. */
export function reminder(ids: string[]): string {
  if (ids.length === 1) {
    const [id] = ids
    return `Card ${id} still has no reply from you. The user's last message on it asked for one, and the user reads the card, not this thread: reply with the whistle_reply tool on card ${id}. This reminder comes once.`
  }
  const list = `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`
  return `Cards ${list} still have no reply from you. The user's last message on each asked for one, and the user reads the cards, not this thread: reply with the whistle_reply tool on each. This reminder comes once.`
}
