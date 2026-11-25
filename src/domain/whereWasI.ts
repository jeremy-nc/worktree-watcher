/**
 * The morning list: which worktrees a Claude session touched recently, newest
 * first, grouped by the day it happened. Pure — the panel's scan comes in,
 * rows for a quick pick come out.
 */
import { formatTime, worktreeLabel } from './display'
import { Repository, Worktree } from './model'
import { botThreadsSummary, PullRequest } from './pullRequest'
import { SummaryRecord } from './sessionDigest'

export interface RecentWorktree {
  readonly repository: Repository
  readonly worktree: Worktree
  readonly lastTouchedAt: number
}

export interface DayGroup {
  readonly label: string
  readonly items: readonly RecentWorktree[]
}

/** Worktrees with a session touched within the window, newest first; main checkouts are not work. */
export function recentWorktrees(
  repositories: readonly Repository[],
  context: { readonly now: number; readonly windowMs: number }
): RecentWorktree[] {
  const found: RecentWorktree[] = []
  for (const repository of repositories) {
    for (const worktree of repository.worktrees) {
      if (worktree.isMain || worktree.lastTouchedAt === undefined || worktree.claudeSessions.length === 0) {
        continue
      }
      if (context.now - worktree.lastTouchedAt <= context.windowMs) {
        found.push({ repository, worktree, lastTouchedAt: worktree.lastTouchedAt })
      }
    }
  }
  return found.sort((a, b) => b.lastTouchedAt - a.lastTouchedAt)
}

export function groupByDay(items: readonly RecentWorktree[], now: number): DayGroup[] {
  const groups: { label: string; items: RecentWorktree[] }[] = []
  for (const item of items) {
    const label = dayLabel(item.lastTouchedAt, now)
    const last = groups[groups.length - 1]
    if (last && last.label === label) {
      last.items.push(item)
    } else {
      groups.push({ label, items: [item] })
    }
  }
  return groups
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function dayLabel(at: number, now: number): string {
  const then = new Date(at)
  const days = calendarDaysBetween(then, new Date(now))
  if (days <= 0) {
    return 'Today'
  }
  if (days === 1) {
    return 'Yesterday'
  }
  if (days < 7) {
    return WEEKDAYS[then.getDay()]
  }
  return `${WEEKDAYS[then.getDay()].slice(0, 3)} ${then.getDate()} ${MONTHS[then.getMonth()]}`
}

/** `offline-data-sync · feature/DOS-464 · draft #438` */
export function whereDescription(item: RecentWorktree, pullRequest: PullRequest | undefined): string {
  const parts = [item.repository.name, worktreeLabel(item.worktree)]
  if (pullRequest) {
    parts.push(`${pullRequest.state} #${pullRequest.number}`)
  }
  return parts.join(' · ')
}

const DETAIL_CHARS = 160

/**
 * One line under the row: the summary's opening when there is one, otherwise
 * the facts the panel already has. The summary is only trusted while it is
 * for the latest session.
 */
export function whereDetail(
  item: RecentWorktree,
  pullRequest: PullRequest | undefined,
  summary: SummaryRecord | undefined,
  extraBotLogins: readonly string[] = []
): string {
  const latest = item.worktree.claudeSessions[0]
  if (summary && latest && summary.sessionId === latest.id) {
    return cut(openingOf(summary.summary), DETAIL_CHARS)
  }
  const facts = [`last touched ${formatTime(new Date(item.lastTouchedAt))}`]
  const bots = pullRequest && botThreadsSummary(pullRequest, extraBotLogins)
  if (bots) {
    facts.push(bots)
  }
  facts.push('no summary yet')
  return facts.join(' · ')
}

export function openingOf(summary: string): string {
  const paragraph = summary.trim().split(/\n\s*\n/)[0] ?? ''
  return paragraph.replace(/\s+/g, ' ').trim()
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function calendarDaysBetween(earlier: Date, later: Date): number {
  const start = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  return Math.round((start(later) - start(earlier)) / (24 * 60 * 60 * 1000))
}
