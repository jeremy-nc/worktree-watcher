import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { claimsPending, isFolderOpen, PendingSession, pickTabLabel, tabLabelMatches } from '../domain/handoff'

const WORKTREE = '/Users/x/Code/repo.worktrees/chore/thing'

describe('isFolderOpen', () => {
  it('matches the folder itself', () => {
    assert.equal(isFolderOpen(WORKTREE, [WORKTREE]), true)
  })

  it('does not match a folder that merely contains the target, which Claude Code cannot open it from', () => {
    assert.equal(isFolderOpen(WORKTREE, ['/Users/x/Code/repo.worktrees']), false)
  })

  it('does not match an unrelated folder', () => {
    assert.equal(isFolderOpen(WORKTREE, ['/Users/x/Code/scratch']), false)
  })

  it('does not match a sibling sharing a name prefix', () => {
    assert.equal(isFolderOpen(WORKTREE, ['/Users/x/Code/repo.worktrees/chore/thing-two']), false)
  })

  it('is false with no open folders', () => {
    assert.equal(isFolderOpen(WORKTREE, []), false)
  })
})

describe('claimsPending', () => {
  const pending = (requestedAt: number): PendingSession => ({
    sessionId: 'a79ca43a-c779-464d-be69-ea4b2c78888b',
    worktreePath: WORKTREE,
    requestedAt
  })

  it('is claimed by the window that opened the worktree', () => {
    assert.equal(claimsPending(pending(1_000), [WORKTREE], 5_000), true)
  })

  it('is ignored by a window on a different folder', () => {
    assert.equal(claimsPending(pending(1_000), ['/Users/x/Code/scratch'], 5_000), false)
  })

  it('expires rather than firing at a window opened much later', () => {
    assert.equal(claimsPending(pending(1_000), [WORKTREE], 1_000 + 3 * 60_000), false)
  })
})

describe('tabLabelMatches', () => {
  const TITLE = 'CONN board ticket for investigation and solution planning'

  it('matches the full title', () => {
    assert.equal(tabLabelMatches(TITLE, TITLE), true)
  })

  it('matches the shortened label Claude Code gives a long title', () => {
    assert.equal(tabLabelMatches('CONN board ticket for in…', TITLE), true)
  })

  it('does not match a shortened label of a different title', () => {
    assert.equal(tabLabelMatches('CONN board current sprint', TITLE), false)
    assert.equal(tabLabelMatches('Agency reconz data missi…', TITLE), false)
  })

  it('does not match a bare ellipsis', () => {
    assert.equal(tabLabelMatches('…', TITLE), false)
  })
})

describe('pickTabLabel', () => {
  const TITLE = 'CONN board ticket for investigation and solution planning'

  it('picks the shortened label when it is the only one that fits', () => {
    assert.equal(pickTabLabel(['CONN board current sprint', 'CONN board ticket for in…', 'Claude Code'], TITLE), 'CONN board ticket for in…')
  })

  it('prefers an exact label', () => {
    assert.equal(pickTabLabel(['CONN board…', TITLE], TITLE), TITLE)
  })

  it('picks none when two shortened labels could both be it', () => {
    assert.equal(pickTabLabel(['CONN board ticket for in…', 'CONN board…'], TITLE), undefined)
  })
})
