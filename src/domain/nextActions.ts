/**
 * Up to three things the engineer could tell a worktree's session to do next,
 * worked out from what the session did and where the branch stands now.
 * Pure — facts come in, a prompt goes out, and the model's answer is parsed.
 */
import { BranchSync, describeSync } from './branchSync'
import { BuildStatus } from './build'
import { CheckState, PullRequestState, ReviewDecision } from './pullRequest'
import { digestFacts, SessionDigest } from './sessionDigest'

export const MAX_NEXT_ACTIONS = 3

export interface NextAction {
  /** A few words for the picker, imperative: "Mark #723 ready for review". */
  readonly label: string
  /** One sentence on why this is worth doing now. */
  readonly why: string
  /**
   * What gets typed into the session, written as the engineer to Claude.
   * Absent for something only the engineer can do, such as talking to a person.
   */
  readonly instruction?: string
}

/** Where the branch stands right now, beyond what the transcript says. */
export interface BranchState {
  readonly dirtyFiles?: number
  readonly sync?: BranchSync
  readonly pullRequest?: {
    readonly number: number
    readonly state: PullRequestState
    readonly checks?: CheckState
    readonly review?: ReviewDecision
    readonly botThreads: number
  }
  readonly build?: BuildStatus
}

export function nextActionsPrompt(digest: SessionDigest, state: BranchState): string {
  return [
    'You help an engineer decide what their Claude Code session should do next on one branch.',
    `Suggest between one and ${MAX_NEXT_ACTIONS} next actions for the branch in focus, best first. Each must move this branch forward from where it stands now; skip anything already done.`,
    'Most actions are an instruction the engineer will send to the Claude session that did this work: something that session can carry out, or a decision it needs from them phrased as the go-ahead for one option. An action only the engineer can do, such as asking a person for a review or approving something themselves, has no instruction.',
    'Prefer what the facts point to: an open question to answer, failing checks to fix, bot or reviewer comments to address, unpushed work to push, a draft ready to mark ready, or a stack to rebase.',
    'Suggest pushing only when the comparison with the remote branch says commits here are not on the remote. When it says the local copy is only out of date, the action, if any, is to bring the worktree up to date with the remote, never to push.',
    'Each "why" says what is true now in plain words a person can check, not a git count: name the commits or changes it is about.',
    'Answer with only a JSON array, no prose and no code fence. Each element: {"label": "imperative, at most 7 words", "why": "one short sentence", "instruction": "what the engineer types to Claude, first person, one to three sentences"}, leaving out "instruction" for an action only the engineer can do.',
    'Refer to pull requests as #723 and branches by their ticket. No brackets in any text.',
    '',
    'Branch now:',
    ...describeState(state),
    '',
    ...digestFacts(digest)
  ].join('\n')
}

export function describeState(state: BranchState): string[] {
  const lines: string[] = []
  if (state.dirtyFiles !== undefined) {
    lines.push(`- uncommitted files: ${state.dirtyFiles}`)
  }
  if (state.sync) {
    lines.push(`- compared with the remote branch: ${describeSync(state.sync)}`)
  }
  const pullRequest = state.pullRequest
  if (pullRequest) {
    lines.push(`- pull request #${pullRequest.number}: ${pullRequest.state}`)
    lines.push(`- checks: ${pullRequest.checks ?? 'none reported'}`)
    lines.push(`- review: ${pullRequest.review ?? 'none'}`)
    lines.push(`- unresolved bot review threads: ${pullRequest.botThreads}`)
  } else {
    lines.push('- no pull request')
  }
  if (state.build) {
    lines.push(`- latest TeamCity build: ${state.build}`)
  }
  return lines
}

/**
 * The actions in the model's answer, tolerating a code fence or stray prose
 * around the array; an entry with no label is dropped.
 */
export function parseNextActions(answer: string): NextAction[] {
  const start = answer.indexOf('[')
  const end = answer.lastIndexOf(']')
  if (start < 0 || end <= start) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(answer.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  return parsed
    .filter(
      (entry): entry is NextAction =>
        typeof entry === 'object' &&
        entry !== null &&
        isText((entry as NextAction).label)
    )
    .map((entry) => ({
      label: entry.label.trim(),
      why: isText(entry.why) ? entry.why.trim() : '',
      ...(isText(entry.instruction) && { instruction: entry.instruction.trim() })
    }))
    .slice(0, MAX_NEXT_ACTIONS)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
