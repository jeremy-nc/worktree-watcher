import { tabLabelMatches } from './handoff'
import { Repository } from './model'

/**
 * The session a Claude tab shows, from the tab's label and the titles of the
 * sessions recorded in worktrees. An exact title wins; otherwise a shortened
 * label must fit exactly one title, so two sessions sharing an opening are
 * never confused with each other.
 */
export function sessionForTabLabel(label: string, titles: ReadonlyMap<string, string>): string | undefined {
  const entries = [...titles]
  const exact = entries.filter(([, title]) => title === label)
  if (exact.length > 0) {
    return exact.length === 1 ? exact[0][0] : undefined
  }
  const shortened = entries.filter(([, title]) => tabLabelMatches(label, title))
  return shortened.length === 1 ? shortened[0][0] : undefined
}

/** Every worktree a session is recorded in, across repositories. */
export function worktreePathsOfSession(sessionId: string, repositories: readonly Repository[]): string[] {
  return repositories.flatMap((repository) =>
    repository.worktrees
      .filter((worktree) => worktree.claudeSessions.some((session) => session.id === sessionId))
      .map((worktree) => worktree.absolutePath)
  )
}

/** Every session recorded in any worktree, each once. */
export function recordedSessionIds(repositories: readonly Repository[]): string[] {
  const ids = new Set<string>()
  for (const repository of repositories) {
    for (const worktree of repository.worktrees) {
      for (const session of worktree.claudeSessions) {
        ids.add(session.id)
      }
    }
  }
  return [...ids]
}
