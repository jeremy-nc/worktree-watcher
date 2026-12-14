/**
 * What a Claude session is doing, read from the last entry of its transcript.
 *
 * Pure and deliberately literal: it reports the last thing that happened and
 * nothing more. No inference about whether a session is stuck, stalled or
 * abandoned — the absence of activity is not evidence of anything, and guessing
 * at it would need a timer and would sometimes be wrong.
 *
 * `idle` is not an exception to that. It is not a judgement that a session has
 * been quiet for a while; it is the literal reading of a transcript whose last
 * entry is the assistant finishing its turn. `waiting for you` is reserved for
 * the one case where something is genuinely outstanding on your side.
 */

export interface Activity {
  /** Plain wording: `running detekt`, `thinking`, `idle`. */
  readonly label: string
  /** Epoch ms of the transcript's last write. */
  readonly at: number
  /**
   * Where a running command runs, when the last entry is a command. A session
   * reaches into other worktrees with `cd`, and the row that should say
   * `running detekt` is the one being linted, not the one the session started in.
   */
  readonly directory?: string
}

export interface ParsedActivity {
  readonly label: string
  readonly directory?: string
}

/**
 * Tools that block on a person rather than do work.
 *
 * A tool call normally means the session is busy, which is why the default
 * wording is `running`. These are the exception: the call is outstanding
 * precisely because it is waiting for an answer, so reporting them as running
 * points at the machine when the thing to look at is you.
 */
const BLOCKING_TOOLS = new Set(['AskUserQuestion'])

/**
 * The few kinds of command worth naming on a row. Anything else stays
 * `running Bash`: the row has no room for a description, and these are the
 * long-running ones you wait on.
 */
const COMMAND_TAGS: ReadonlyArray<readonly [tag: string, pattern: RegExp]> = [
  ['detekt', /detekt/i],
  ['tests', /\b(tests?|pytest|jest|vitest|mocha)\b/i],
  ['build', /\b(build|assemble|compile|tsc)\b/i]
]

/**
 * Reads the final meaningful entry from a transcript tail.
 *
 * The tail may begin mid-line, and a live session's final line may be half
 * written, so unparseable lines are skipped rather than treated as an error.
 * `home` expands a leading `~` in a `cd` target.
 */
export function parseActivity(transcriptTail: string, home = ''): ParsedActivity | undefined {
  const entries = parseEntries(transcriptTail)
  const last = lastEntryActivity(entries, home)
  if (last?.label.startsWith('waiting for you')) {
    return last
  }
  // A command started in the background keeps running while the session goes
  // on to write prose or idle, and it is the long one worth reporting.
  return openBackgroundCommand(entries, home) ?? last
}

function parseEntries(transcriptTail: string): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  for (const line of transcriptTail.split('\n')) {
    if (line.trim().length === 0) {
      continue
    }
    try {
      entries.push(JSON.parse(line) as TranscriptEntry)
    } catch {
      // A tail that begins mid-line, or a live session's half-written last line.
    }
  }
  return entries
}

function lastEntryActivity(entries: readonly TranscriptEntry[], home: string): ParsedActivity | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    const content = entry.message?.content
    if (entry.type === 'assistant' && Array.isArray(content)) {
      const call = content.find((part) => part?.type === 'tool_use' && part.name)
      if (!call?.name) {
        // The turn ended with prose. Nothing is pending — the session is simply
        // finished until someone types again.
        return { label: 'idle' }
      }
      if (BLOCKING_TOOLS.has(call.name)) {
        return { label: `waiting for you · ${call.name}` }
      }
      if (call.name === 'Bash') {
        return commandActivity(call.input?.command ?? '', entry.cwd, home)
      }
      // An edit belongs to the worktree holding the file, wherever the session started.
      const file = call.input?.file_path
      return file?.startsWith('/') ? { label: `running ${call.name}`, directory: parentDirectory(file) } : { label: `running ${call.name}` }
    }
    if (entry.type === 'user') {
      // A tool result coming back means the model is about to carry on.
      const isToolResult =
        Array.isArray(content) && content.some((part) => part?.type === 'tool_result')
      return { label: isToolResult ? 'working' : 'thinking' }
    }
  }
  return undefined
}

/**
 * The newest background command with no completion notification yet.
 *
 * Claude Code records a background command as a Bash call with
 * `run_in_background`, and its end as a later user entry holding a
 * `<task-notification>` with the same `<tool-use-id>`, whether it completed or
 * was stopped. One started further back than the tail reaches is not seen,
 * and reads as finished.
 */
function openBackgroundCommand(entries: readonly TranscriptEntry[], home: string): ParsedActivity | undefined {
  const finished = finishedTaskIds(entries)

  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    const content = entry.message?.content
    if (entry.type !== 'assistant' || !Array.isArray(content)) {
      continue
    }
    for (const part of content) {
      if (part?.type === 'tool_use' && part.name === 'Bash' && part.input?.run_in_background && part.id && !finished.has(part.id)) {
        return commandActivity(part.input.command ?? '', entry.cwd, home)
      }
    }
  }
  return undefined
}

function commandActivity(command: string, cwd: string | undefined, home: string): ParsedActivity {
  const tag = commandTag(command)
  return {
    label: `running ${tag ?? 'Bash'}`,
    directory: commandDirectory(command, cwd, home)
  }
}


/** `detekt`, `tests`, `build`, `detekt + tests`, or undefined for anything else. */
export function commandTag(command: string): string | undefined {
  const tags = COMMAND_TAGS.filter(([, pattern]) => pattern.test(command)).map(([tag]) => tag)
  return tags.length > 0 ? tags.slice(0, 2).join(' + ') : undefined
}

/**
 * The directory a command runs in: a leading `cd <path>` or `git -C <path>`
 * wins, otherwise the session's own directory. Relative targets are left to
 * the session's directory too, since resolving them is a guess.
 */
export function commandDirectory(
  command: string,
  cwd: string | undefined,
  home: string
): string | undefined {
  const target =
    /^\s*\(?\s*cd\s+("([^"]+)"|'([^']+)'|(\S+))/.exec(command) ??
    /\bgit\s+-C\s+("([^"]+)"|'([^']+)'|(\S+))/.exec(command)
  const raw = target?.[2] ?? target?.[3] ?? target?.[4]
  if (!raw) {
    return cwd
  }
  const expanded = raw === '~' ? home : raw.startsWith('~/') ? `${home}${raw.slice(1)}` : raw
  if (!expanded.startsWith('/')) {
    return cwd
  }
  return expanded.replace(/\/+$/, '')
}

/**
 * The activity happening inside a directory, from any session: the command
 * runs there, or somewhere beneath it. The newest wins when several do.
 */
export function activityIn(
  directory: string,
  activities: Iterable<Activity>
): Activity | undefined {
  let found: Activity | undefined
  for (const activity of activities) {
    const where = activity.directory
    if (!where || !(where === directory || where.startsWith(`${directory}/`))) {
      continue
    }
    if (!found || activity.at > found.at) {
      found = activity
    }
  }
  return found
}

/**
 * Ids of background work the session has been told is over: the tool use and
 * task ids in each `<task-notification>`, and the sender of each subagent
 * hand-back. Claude Code has recorded these as user entries, attachments and
 * queue operations, so every entry is searched, whatever its kind.
 */
function finishedTaskIds(entries: readonly TranscriptEntry[]): Set<string> {
  const finished = new Set<string>()
  for (const entry of entries) {
    const text = JSON.stringify(entry)
    if (text.includes('<task-notification>')) {
      for (const match of text.matchAll(/<(?:tool-use-id|task-id)>([^<]+)<\/(?:tool-use-id|task-id)>/g)) {
        finished.add(match[1])
      }
    }
    for (const match of text.matchAll(/<agent-message from=\\?"([^"\\]+)\\?"/g)) {
      finished.add(match[1])
    }
  }
  return finished
}

/** The background work in a session's transcript tail that has been reported finished. */
export function finishedBackgroundWork(transcriptTail: string): ReadonlySet<string> {
  return finishedTaskIds(parseEntries(transcriptTail))
}

/**
 * What a background subagent is doing, from its own transcript, or nothing
 * once it has finished: its parent was told so, or its last entry is its
 * closing message.
 */
export function agentActivity(
  transcriptTail: string,
  ids: { readonly agentId: string; readonly toolUseId?: string },
  finished: ReadonlySet<string>,
  home = ''
): ParsedActivity | undefined {
  if (finished.has(ids.agentId) || (ids.toolUseId !== undefined && finished.has(ids.toolUseId))) {
    return undefined
  }
  const activity = parseActivity(transcriptTail, home)
  return activity && activity.label !== 'idle' ? activity : undefined
}

/**
 * A session's own reading, with its busy subagents taken into account: a
 * session that ended its turn while agents it started are still at work is
 * not idle.
 */
export function withAgents(own: Activity | undefined, agents: readonly Activity[]): Activity | undefined {
  if (agents.length === 0 || (own !== undefined && own.label !== 'idle')) {
    return own
  }
  return {
    label: agents.length === 1 ? '1 agent working' : `${agents.length} agents working`,
    at: Math.max(...agents.map((agent) => agent.at))
  }
}

function parentDirectory(file: string): string {
  return file.slice(0, file.lastIndexOf('/')) || '/'
}

interface TranscriptEntry {
  type?: string
  cwd?: string
  message?: {
    content?:
      | string
      | Array<{
          type?: string
          name?: string
          id?: string
          text?: string
          input?: { command?: string; run_in_background?: boolean; file_path?: string }
        }>
  }
}
