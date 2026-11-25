import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { Repository, Worktree } from '../domain/model'
import { PullRequest } from '../domain/pullRequest'
import { SummaryRecord } from '../domain/sessionDigest'
import { dayLabel, groupByDay, openingOf, recentWorktrees, RecentWorktree, whereDescription, whereDetail } from '../domain/whereWasI'

const SESSION = 'a88704ad-2961-4b2a-9220-26ee816b5e95'
const NOW = new Date(2026, 10, 26, 9, 30).getTime()
const HOUR = 60 * 60 * 1000

function worktree(overrides: Partial<Worktree>): Worktree {
  return {
    absolutePath: '/Users/dev/Code/widget-service.worktrees/feature/ABC-1',
    folderPath: 'feature/ABC-1',
    branch: 'feature/ABC-1',
    isMain: false,
    claudeSessions: [{ id: SESSION }],
    ...overrides
  }
}

function at(day: number, hour: number, minute = 0): number {
  return new Date(2026, 10, day, hour, minute).getTime()
}

const thisMorning = worktree({ branch: 'feature/ABC-1', lastTouchedAt: at(26, 8, 5) })
const lastNight = worktree({ branch: 'feature/ABC-2', lastTouchedAt: at(25, 23, 54) })
const yesterdayAfternoon = worktree({ branch: 'feature/ABC-3', lastTouchedAt: at(25, 16, 41) })
const lastWeek = worktree({ branch: 'feature/ABC-4', lastTouchedAt: at(16, 10) })
const main = worktree({ branch: 'main', isMain: true, lastTouchedAt: at(26, 9) })
const noSession = worktree({ branch: 'feature/ABC-5', claudeSessions: [], lastTouchedAt: at(26, 9) })
const untouched = worktree({ branch: 'feature/ABC-6' })

const repositories: Repository[] = [
  { name: 'widget-service', worktreesPath: '/Users/dev/Code/widget-service.worktrees', worktrees: [main, yesterdayAfternoon, thisMorning, untouched] },
  { name: 'other', worktreesPath: '/Users/dev/Code/other.worktrees', worktrees: [lastNight, lastWeek, noSession] }
]

describe('recentWorktrees', () => {
  let recent: RecentWorktree[]

  beforeEach(() => {
    recent = recentWorktrees(repositories, { now: NOW, windowMs: 7 * 24 * HOUR })
  })

  it('lists worktrees a session touched in the window, newest first, across repositories, without main or untouched ones', () => {
    assert.deepEqual(
      recent.map((item) => [item.repository.name, item.worktree.branch]),
      [
        ['widget-service', 'feature/ABC-1'],
        ['other', 'feature/ABC-2'],
        ['widget-service', 'feature/ABC-3']
      ]
    )
  })
})

describe('groupByDay', () => {
  it('splits the list by calendar day in order', () => {
    const groups = groupByDay(recentWorktrees(repositories, { now: NOW, windowMs: 30 * 24 * HOUR }), NOW)
    assert.deepEqual(
      groups.map((group) => [group.label, group.items.length]),
      [
        ['Today', 1],
        ['Yesterday', 2],
        ['Mon 16 Nov', 1]
      ]
    )
  })
})

describe('dayLabel', () => {
  it('names the day the way you would', () => {
    assert.equal(dayLabel(at(26, 1), NOW), 'Today')
    assert.equal(dayLabel(at(25, 23, 59), NOW), 'Yesterday')
    assert.equal(dayLabel(at(21, 9), NOW), 'Saturday')
    assert.equal(dayLabel(at(19, 9), NOW), 'Thu 19 Nov')
  })
})

describe('the row text', () => {
  const item: RecentWorktree = { repository: repositories[0], worktree: yesterdayAfternoon, lastTouchedAt: at(25, 16, 41) }
  const pullRequest: PullRequest = {
    repository: 'widget-service',
    branch: 'feature/ABC-3',
    number: 438,
    title: 'x',
    url: 'https://github.com/x/y/pull/438',
    state: 'draft',
    threads: [{ resolved: false, author: { login: 'augment-code[bot]', isBot: true } }]
  }
  const summary: SummaryRecord = {
    sessionId: SESSION,
    summary: 'Needs you: A or B?\nClaude recommends A.\n\nHarry reviewed the change.',
    writtenAt: '2026-11-26T09:31:00.000Z',
    transcriptBytes: 1
  }

  it('describes the row as repository, branch and pull request', () => {
    assert.equal(whereDescription(item, pullRequest), 'widget-service · feature/ABC-3 · draft #438')
    assert.equal(whereDescription(item, undefined), 'widget-service · feature/ABC-3')
  })

  it("details the summary's opening paragraph when there is one for the latest session", () => {
    assert.equal(whereDetail(item, pullRequest, summary), 'Needs you: A or B? Claude recommends A.')
  })

  it('details the facts when there is no summary, or one for an older session', () => {
    assert.equal(whereDetail(item, pullRequest, undefined), 'last touched 4:41 pm · 1 bot comment · no summary yet')
    assert.equal(whereDetail(item, undefined, { ...summary, sessionId: 'older' }), 'last touched 4:41 pm · no summary yet')
  })

  it('takes the opening paragraph only', () => {
    assert.equal(openingOf('\n\nFirst.\nStill first.\n\nSecond.'), 'First. Still first.')
  })
})
