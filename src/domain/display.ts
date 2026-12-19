/**
 * Display policy. Decides what text appears for a repository or worktree, with no
 * knowledge of how it will be rendered — so the rules are unit-testable and the
 * presentation layer stays a thin mapping onto TreeItem.
 */
import { Repository, Worktree } from './model'
import { formatSize } from './diskUsage'

export function worktreeLabel(worktree: Worktree): string {
  if (worktree.branch) {
    return worktree.branch
  }
  if (worktree.detachedHead) {
    return `detached at ${worktree.detachedHead.slice(0, 7)}`
  }
  return worktree.folderPath
}

/** Characters of session title shown ahead of the branch; 0 hides it. */
export const DEFAULT_SESSION_TITLE_LENGTH = 28

/**
 * `Create always-visible VSCod… feature/ABC-123` — the session's title leading,
 * cut to `maxLength`, then the branch.
 *
 * The title goes first because it says what the work *is*, which a branch name
 * like `dependabot/gradle/minor-and-patch-8e69e0ae7a` does not; truncating keeps
 * the branch in view however long the title runs. Two spaces separate them,
 * since an untruncated title has no ellipsis to mark where it ends.
 */
export function labelWithSession(
  label: string,
  title: string | undefined,
  maxLength: number
): string {
  const shown = title ? truncate(title, maxLength) : ''
  return shown ? `${shown}  ${label}` : label
}

/**
 * Cuts to `maxLength` characters including a trailing `…`.
 *
 * Counts code points rather than UTF-16 units, so an emoji in a title is never
 * split into a broken half. Runs of whitespace collapse first, so a title with
 * a line break in it does not produce a gap.
 */
export function truncate(text: string, maxLength: number): string {
  const characters = [...text.replace(/\s+/g, ' ').trim()]
  if (maxLength <= 0) {
    return ''
  }
  if (characters.length <= maxLength) {
    return characters.join('')
  }
  return `${characters.slice(0, Math.max(0, maxLength - 1)).join('').trimEnd()}…`
}

/**
 * The dimmed right-hand text.
 *
 * For a worktree this is the on-disk folder, shown *only when it differs from the
 * branch* — that divergence is the thing worth surfacing, and showing it always
 * would be noise for the majority that match.
 */
export function worktreeDescription(worktree: Worktree, homePath: string): string | undefined {
  if (worktree.isMain) {
    return tildify(worktree.absolutePath, homePath)
  }
  return worktree.branch && worktree.folderPath !== worktree.branch ? worktree.folderPath : undefined
}

export function repositoryDescription(repository: Repository, bytes?: number): string | undefined {
  const count = repository.worktrees.filter((worktree) => !worktree.isMain).length
  if (count === 0) {
    return 'no worktrees'
  }
  const worktrees = count === 1 ? '1 worktree' : `${count} worktrees`
  return bytes === undefined ? worktrees : `${worktrees}  ·  ${formatSize(bytes)}`
}

/** Main checkout first, then branches alphabetically. */
export function compareWorktrees(a: Worktree, b: Worktree): number {
  if (a.isMain !== b.isMain) {
    return a.isMain ? -1 : 1
  }
  return worktreeLabel(a).localeCompare(worktreeLabel(b), undefined, { sensitivity: 'base' })
}

export function compareRepositories(a: Repository, b: Repository): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
}

export function tildify(absolutePath: string, homePath: string): string {
  if (homePath.length > 0 && absolutePath.startsWith(homePath)) {
    return `~${absolutePath.slice(homePath.length)}`
  }
  return absolutePath
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const HOUR_MS = 60 * 60 * 1000

/**
 * When something last happened, as a person says it: `2h ago` within the day,
 * `yesterday 4:41 pm`, a weekday within the week, a date beyond it.
 */
export function describeWhen(at: number, now: number): string {
  const then = new Date(at)
  const days = calendarDaysBetween(then, new Date(now))
  const elapsed = now - at
  // "Ago" only within the same day: seen the next morning, "yesterday 4:41 pm"
  // places it and "17h ago" does not.
  if (days <= 0) {
    if (elapsed < 60_000) {
      return 'just now'
    }
    if (elapsed < HOUR_MS) {
      return `${Math.round(elapsed / 60_000)}m ago`
    }
    return `${Math.round(elapsed / HOUR_MS)}h ago`
  }
  if (days === 1) {
    return `yesterday ${formatTime(then)}`
  }
  if (days < 7) {
    return `${WEEKDAYS[then.getDay()]} ${formatTime(then)}`
  }
  return `${then.getDate()} ${MONTHS[then.getMonth()]}`
}

function calendarDaysBetween(earlier: Date, later: Date): number {
  const start = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  return Math.round((start(later) - start(earlier)) / (24 * HOUR_MS))
}

export function formatTime(date: Date): string {
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`
}

/** Most recently touched first; never touched last; ties by label. */
export function compareByLastTouched(a: Worktree, b: Worktree): number {
  return (b.lastTouchedAt ?? 0) - (a.lastTouchedAt ?? 0) || compareWorktrees(a, b)
}

export function repositoryLastTouched(repository: Repository): number | undefined {
  const times = repository.worktrees
    .map((worktree) => worktree.lastTouchedAt)
    .filter((time): time is number => time !== undefined)
  return times.length > 0 ? Math.max(...times) : undefined
}

/** Repositories with the most recently touched worktree first. */
export function compareRepositoriesByLastTouched(a: Repository, b: Repository): number {
  return (repositoryLastTouched(b) ?? 0) - (repositoryLastTouched(a) ?? 0) || compareRepositories(a, b)
}
