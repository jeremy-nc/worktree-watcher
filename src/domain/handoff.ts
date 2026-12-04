/**
 * Rules for handing a session request to another VS Code window.
 *
 * A session belongs to a folder, so opening one may mean opening a window first.
 * The request is parked until a window lands on the matching folder and claims
 * it. Pure, so the matching is testable without a VS Code host.
 */

/** A handoff older than this is stale — the user has moved on. */
export const PENDING_TTL_MS = 2 * 60_000

/**
 * A request parked for another window.
 *
 * A `sessionId` resumes a conversation that exists; a `prompt` alone starts one
 * that does not, which cannot be identified by id because it has none yet. Both
 * together resume with the text typed in.
 */
export interface PendingSession {
  readonly sessionId?: string
  /** Text to type into the conversation, new or resumed. */
  readonly prompt?: string
  readonly worktreePath: string
  readonly requestedAt: number
}

/** True when the request names something to act on. */
export function isActionable(pending: Partial<PendingSession>): boolean {
  return typeof pending.sessionId === 'string' || typeof pending.prompt === 'string'
}

/**
 * True when the target is one of the open folders, exactly.
 *
 * Not a folder that merely contains it: Claude Code lists a window's sessions
 * from that window's own folder, so a session that ran in a subfolder cannot
 * be opened from the parent. A request for it has to reach a window on the
 * subfolder itself.
 */
export function isFolderOpen(target: string, folders: readonly string[]): boolean {
  return folders.includes(target)
}

/** A pending request belongs to this window if the folder matches and it is fresh. */
export function claimsPending(
  pending: PendingSession,
  folders: readonly string[],
  now: number
): boolean {
  if (now - pending.requestedAt > PENDING_TTL_MS) {
    return false
  }
  return isFolderOpen(pending.worktreePath, folders)
}

const ELLIPSIS = '…'

/**
 * Whether a Claude tab's label is this session's title. Claude Code shortens
 * a long title to its first characters and an ellipsis, so a shortened label
 * matches any title it is the start of.
 */
export function tabLabelMatches(label: string, title: string): boolean {
  if (label === title) {
    return true
  }
  return label.endsWith(ELLIPSIS) && label.length > 1 && title.startsWith(label.slice(0, -ELLIPSIS.length))
}

/**
 * The one label that is this session's tab: an exact match first, otherwise a
 * shortened one, but only when no other shortened label could be it too —
 * two sessions sharing an opening would otherwise be confused.
 */
export function pickTabLabel(labels: readonly string[], title: string): string | undefined {
  if (labels.includes(title)) {
    return title
  }
  const shortened = labels.filter((label) => tabLabelMatches(label, title))
  return shortened.length === 1 ? shortened[0] : undefined
}
