import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { recordedSessionIds, sessionForTabLabel, worktreePathsOfSession } from '../domain/focusedSession'
import { Repository, Worktree } from '../domain/model'

const CONN = '89794aa4-8263-44d6-9797-92f4fd012727'
const SPRINT = '3f19c204-8d51-4e2a-91bb-77c0e4a1b9de'
const TITLES = new Map([
  [CONN, 'CONN board ticket for investigation and solution planning'],
  [SPRINT, 'CONN board current sprint']
])

function worktree(repository: string, name: string, ...sessions: string[]): Worktree {
  return {
    absolutePath: `/Users/dev/Code/${repository}.worktrees/${name}`,
    folderPath: name,
    branch: name,
    isMain: false,
    claudeSessions: sessions.map((id) => ({ id }))
  }
}

const repositories: Repository[] = [
  { name: 'reinz', worktreesPath: '/Users/dev/Code/reinz.worktrees', worktrees: [worktree('reinz', 'a', CONN), worktree('reinz', 'b', SPRINT, CONN), worktree('reinz', 'c')] },
  { name: 'other', worktreesPath: '/Users/dev/Code/other.worktrees', worktrees: [worktree('other', 'd', CONN)] }
]

describe('sessionForTabLabel', () => {
  it('finds the session from its full title', () => {
    assert.equal(sessionForTabLabel('CONN board current sprint', TITLES), SPRINT)
  })

  it('finds the session from the shortened label Claude Code gives a long title', () => {
    assert.equal(sessionForTabLabel('CONN board ticket for in…', TITLES), CONN)
  })

  it('finds nothing for a label two titles could both be', () => {
    assert.equal(sessionForTabLabel('CONN board…', TITLES), undefined)
  })

  it('finds nothing for an untitled new chat', () => {
    assert.equal(sessionForTabLabel('Claude Code', TITLES), undefined)
  })

  it('finds nothing when two sessions share the exact title', () => {
    assert.equal(sessionForTabLabel('Same', new Map([['x', 'Same'], ['y', 'Same']])), undefined)
  })
})

describe('worktreePathsOfSession', () => {
  it('lists every worktree the session is recorded in, across repositories, not only as the latest', () => {
    assert.deepEqual(worktreePathsOfSession(CONN, repositories), [
      '/Users/dev/Code/reinz.worktrees/a',
      '/Users/dev/Code/reinz.worktrees/b',
      '/Users/dev/Code/other.worktrees/d'
    ])
  })
})

describe('recordedSessionIds', () => {
  it('lists each recorded session once', () => {
    assert.deepEqual(recordedSessionIds(repositories), [CONN, SPRINT])
  })
})
