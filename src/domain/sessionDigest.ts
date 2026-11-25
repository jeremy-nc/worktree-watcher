/**
 * What a session has been doing, read from its transcript, for a summary to
 * be written from. Pure — the transcript text comes in, facts come out.
 *
 * The model is never given the transcript. A day's transcript runs to
 * megabytes and is mostly tool output; what a hand-off note needs is what you
 * asked for, what was done, what was last said, and whether anything is
 * waiting on you. Those are a few kilobytes, with their times.
 */
import { commandTag } from './activity'
import { describeWhen } from './display'

export interface DigestEntry {
  readonly at: number
  readonly text: string
}

export interface SessionDigest {
  readonly sessionId: string
  readonly title?: string
  readonly cwd?: string
  /** Earliest and latest entries the digest covers, epoch ms. */
  readonly from?: number
  readonly to?: number
  readonly prompts: readonly DigestEntry[]
  readonly lastSaid: readonly DigestEntry[]
  readonly filesEdited: readonly string[]
  readonly commands: readonly DigestEntry[]
  readonly openQuestion: boolean
  readonly transcriptBytes: number
}

const EDITING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const PROMPTS_KEPT = 12
const PROMPTS_WHEN_QUIET = 3
const LAST_SAID_KEPT = 2
const COMMANDS_KEPT = 15
const PROMPT_CHARS = 240
const SAID_CHARS = 700

export function extractDigest(
  transcript: string,
  options: { readonly sessionId: string; readonly since: number }
): SessionDigest {
  const entries = parseEntries(transcript)
  let title: string | undefined
  let cwd: string | undefined
  let from: number | undefined
  let to: number | undefined
  const prompts: DigestEntry[] = []
  const said: DigestEntry[] = []
  const files = new Set<string>()
  const commands: DigestEntry[] = []
  let lastAssistant: 'text' | 'question' | 'other' | undefined

  for (const entry of entries) {
    if (entry.type === 'custom-title' && entry.customTitle) {
      title = entry.customTitle
    } else if (entry.type === 'ai-title' && entry.aiTitle && !title) {
      title = entry.aiTitle
    }
    if (!cwd && entry.cwd) {
      cwd = entry.cwd
    }
    const at = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN
    if (Number.isNaN(at)) {
      continue
    }
    const recent = at >= options.since

    if (entry.type === 'user' && !entry.isMeta) {
      const text = promptText(entry)
      if (text) {
        prompts.push({ at, text: cut(text, PROMPT_CHARS) })
        noteSpan(at)
      }
      continue
    }
    if (entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) {
      continue
    }
    for (const part of entry.message.content) {
      if (part.type === 'text' && part.text?.trim()) {
        said.push({ at, text: cut(part.text.trim(), SAID_CHARS) })
        lastAssistant = asksSomething(part.text) ? 'question' : 'text'
        noteSpan(at)
      } else if (part.type === 'tool_use' && part.name) {
        lastAssistant = part.name === 'AskUserQuestion' ? 'question' : 'other'
        if (!recent) {
          continue
        }
        noteSpan(at)
        if (EDITING_TOOLS.has(part.name) && part.input?.file_path) {
          files.add(part.input.file_path)
        } else if (part.name === 'Bash') {
          const noted = describeCommand(part.input?.command ?? '', part.input?.description)
          if (noted) {
            commands.push({ at, text: noted })
          }
        }
      }
    }
  }

  function noteSpan(at: number): void {
    if (at < options.since) {
      return
    }
    from = from === undefined ? at : Math.min(from, at)
    to = to === undefined ? at : Math.max(to, at)
  }

  const recentPrompts = prompts.filter((prompt) => prompt.at >= options.since)
  const keptPrompts = (recentPrompts.length > 0 ? recentPrompts : prompts.slice(-PROMPTS_WHEN_QUIET)).slice(-PROMPTS_KEPT)

  return {
    sessionId: options.sessionId,
    title,
    cwd,
    from,
    to,
    prompts: keptPrompts,
    lastSaid: said.slice(-LAST_SAID_KEPT),
    filesEdited: [...files],
    commands: commands.slice(-COMMANDS_KEPT),
    openQuestion: lastAssistant === 'question',
    transcriptBytes: Buffer.byteLength(transcript, 'utf8')
  }
}

/** The text sent to the model: the instructions, then the facts with their times. */
export function digestPrompt(digest: SessionDigest): string {
  const lines: string[] = [
    'You are Claude, the assistant who ran this Claude Code session. Write a short note to the engineer you work with, for when they come back to it.',
    'Speak as yourself ("I") to them ("you"), like a capable assistant handing over at the start of the day: warm, direct, no filler and no greeting.',
    'Two short paragraphs of plain language, two sentences each at most.',
    'First paragraph: where the work got to, what is done and what is not.',
    `Second paragraph: one line starting with "${NEXT_STEP}" giving the single thing you need from them to move the work on: a decision with its options named, a message to send, or simply the go-ahead for you to carry on. Anything you could run yourself, such as a build or a command, you offer to do rather than ask them to do by hand. Close with what you will do once you have their answer.`,
    'Refer to pull requests by number and branches by their ticket, not by full branch name. Never put explanations in brackets, describe what a command, build or tool does, or say who did something before; they know their own work.',
    'Give the time of day where it helps, using the times below.',
    '',
    `Session: ${digest.title ?? digest.sessionId}${digest.cwd ? ` in ${digest.cwd}` : ''}`,
    `Period: ${digest.from !== undefined ? formatWhen(digest.from) : 'unknown'} to ${digest.to !== undefined ? formatWhen(digest.to) : 'unknown'}`,
    `Open question to the engineer: ${digest.openQuestion ? 'yes' : 'no'}`,
    '',
    'The engineer asked:'
  ]
  lines.push(...(digest.prompts.length ? digest.prompts.map((p) => `- ${formatWhen(p.at)}: "${p.text}"`) : ['- (nothing in this period)']))
  lines.push('', 'Done:')
  lines.push(...(digest.commands.length ? digest.commands.map((c) => `- ${formatWhen(c.at)}: ${c.text}`) : ['- (no commands worth noting)']))
  if (digest.filesEdited.length) {
    lines.push(`- files edited: ${digest.filesEdited.slice(0, 20).join(', ')}${digest.filesEdited.length > 20 ? ', …' : ''}`)
  }
  lines.push('', 'Claude last said:')
  lines.push(...(digest.lastSaid.length ? digest.lastSaid.map((s) => `- ${formatWhen(s.at)}: "${s.text}"`) : ['- (nothing)']))
  return lines.join('\n')
}

/** The note's last line begins with this; the quick pick shows that line. */
export const NEXT_STEP = 'Next:'

/** The action line, when the model kept the shape; otherwise the opening paragraph. */
export function nextStepOf(summary: string): string {
  const paragraphs = summary.trim().split(/\n\s*\n/).map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
  return paragraphs.find((paragraph) => paragraph.startsWith(NEXT_STEP)) ?? paragraphs[0] ?? ''
}

export interface SummaryRecord {
  readonly sessionId: string
  readonly summary: string
  /** ISO-8601, when the summary was written. */
  readonly writtenAt: string
  /** ISO-8601, the latest transcript entry the summary covers. */
  readonly coversTo?: string
  readonly transcriptBytes: number
}

export function serialiseSummary(record: SummaryRecord): string {
  return [
    '---',
    `sessionId: ${record.sessionId}`,
    `writtenAt: ${record.writtenAt}`,
    ...(record.coversTo ? [`coversTo: ${record.coversTo}`] : []),
    `transcriptBytes: ${record.transcriptBytes}`,
    '---',
    record.summary.trim(),
    ''
  ].join('\n')
}

export function parseSummary(text: string): SummaryRecord | undefined {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  if (!match) {
    return undefined
  }
  const fields = new Map<string, string>()
  for (const line of match[1].split('\n')) {
    const colon = line.indexOf(':')
    if (colon > 0) {
      fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
    }
  }
  const sessionId = fields.get('sessionId')
  const writtenAt = fields.get('writtenAt')
  const bytes = Number(fields.get('transcriptBytes'))
  if (!sessionId || !writtenAt || !Number.isFinite(bytes)) {
    return undefined
  }
  return {
    sessionId,
    summary: match[2].trim(),
    writtenAt,
    ...(fields.get('coversTo') && { coversTo: fields.get('coversTo') }),
    transcriptBytes: bytes
  }
}

/** `Written 2m ago · covers to yesterday 4:41 pm`, for under the summary. */
export function summaryFooter(record: SummaryRecord, now: number): string {
  const parts = [`Written ${describeWhen(Date.parse(record.writtenAt), now)}`]
  if (record.coversTo) {
    parts.push(`covers to ${describeWhen(Date.parse(record.coversTo), now)}`)
  }
  return parts.join(' · ')
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `Tue 25 Nov 4:41 pm`: absolute, for facts the model reads. */
export function formatWhen(at: number): string {
  const date = new Date(at)
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`
}

function describeCommand(command: string, description: string | undefined): string | undefined {
  const what = description?.trim()
  if (/\bgh\s+pr\s+create\b/.test(command)) {
    return `opened a pull request${what ? ` (${what})` : ''}`
  }
  if (/\bgit\s+push\b/.test(command)) {
    return `pushed${what ? ` (${what})` : ''}`
  }
  if (/\bgit\s+commit\b/.test(command)) {
    return `committed${what ? ` (${what})` : ''}`
  }
  const tag = commandTag(command)
  if (tag) {
    return `ran ${tag}${what ? ` (${what})` : ''}`
  }
  return undefined
}

/** Your own words only: system-injected text and interruptions start with `<` or `[`. */
function promptText(entry: TranscriptEntry): string | undefined {
  const content = entry.message?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('\n')
        : ''
  const trimmed = text.trim()
  if (!trimmed || trimmed.startsWith('<') || trimmed.startsWith('[')) {
    return undefined
  }
  return trimmed
}

/** A question in the closing lines, not one answered further up the message. */
function asksSomething(text: string): boolean {
  const closing = text.trim().split('\n').slice(-3).join('\n')
  return closing.includes('?')
}

function cut(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ')
  return collapsed.length <= max ? collapsed : `${collapsed.slice(0, max - 1)}…`
}

function parseEntries(transcript: string): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  for (const line of transcript.split('\n')) {
    if (!line.trim()) {
      continue
    }
    try {
      entries.push(JSON.parse(line) as TranscriptEntry)
    } catch {
      // A half-written last line is normal while a session is live.
    }
  }
  return entries
}

interface TranscriptEntry {
  type?: string
  timestamp?: string
  cwd?: string
  isMeta?: boolean
  customTitle?: string
  aiTitle?: string
  message?: {
    content?: string | Array<{ type?: string; text?: string; name?: string; input?: { command?: string; description?: string; file_path?: string } }>
  }
}
