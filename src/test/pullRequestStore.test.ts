import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { PullRequestStore } from '../application/pullRequestStore'
import { Disposable, GitHubSettings, PullRequestSource } from '../application/ports'
import { BranchRef, PullRequest } from '../domain/pullRequest'

class FailingSource implements PullRequestSource {
  fetches = 0
  async available(): Promise<boolean> {
    return true
  }
  async fetch(_refs: readonly BranchRef[]): Promise<readonly PullRequest[]> {
    this.fetches++
    throw new Error('gh: API rate limit exceeded')
  }
}

const settings: GitHubSettings = {
  enabled: true,
  organisation: 'acme',
  pollMinutes: 5,
  onDidChange: () => ({ dispose: () => undefined })
} as unknown as GitHubSettings

const logger = { info: () => undefined, error: () => undefined }
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('PullRequestStore after a failed poll', () => {
  let source: FailingSource
  let store: PullRequestStore
  let now: number
  let active: Disposable

  beforeEach(async () => {
    now = 1_000_000
    source = new FailingSource()
    store = new PullRequestStore(source, settings, logger, () => now)
    store.setBranches([{ repository: 'widget-service', branch: 'chore/one' }])
    active = store.activate()
    await settle()
    active.dispose()
    now += 60_000
    active = store.activate()
    await settle()
  })

  afterEach(() => {
    active.dispose()
    store.dispose()
  })

  it('does not poll again when reactivated before its backoff is over, as a window regaining focus does', () => {
    assert.equal(source.fetches, 1)
  })
})

class ScriptedSource implements PullRequestSource {
  answers: (readonly PullRequest[])[] = []
  async available(): Promise<boolean> {
    return true
  }
  async fetch(_refs: readonly BranchRef[]): Promise<readonly PullRequest[]> {
    return this.answers.shift() ?? []
  }
}

function pullRequest(state: PullRequest['state']): PullRequest {
  return { repository: 'platform-dbs', branch: 'feature/CONN-1387', number: 157, title: 'x', url: 'u', state }
}

describe('PullRequestStore after a confirmed change', () => {
  let source: ScriptedSource
  let store: PullRequestStore
  let now: number
  let active: Disposable

  beforeEach(async () => {
    now = 1_000_000
    source = new ScriptedSource()
    source.answers.push([pullRequest('draft')])
    store = new PullRequestStore(source, settings, logger, () => now)
    store.setBranches([{ repository: 'platform-dbs', branch: 'feature/CONN-1387' }])
    active = store.activate()
    await settle()
  })

  afterEach(() => {
    active.dispose()
    store.dispose()
  })

  describe('marking it ready', () => {
    beforeEach(() => {
      store.confirmState('platform-dbs', 'feature/CONN-1387', 'open')
    })

    it('shows the new state at once, with no request', () => {
      assert.equal(store.find('platform-dbs', 'feature/CONN-1387')?.state, 'open')
    })
  })

  describe('a poll that has not caught up yet', () => {
    beforeEach(async () => {
      store.confirmState('platform-dbs', 'feature/CONN-1387', 'open')
      source.answers.push([pullRequest('draft')])
      store.refresh()
      await settle()
    })

    it('does not undo the change', () => {
      assert.equal(store.find('platform-dbs', 'feature/CONN-1387')?.state, 'open')
    })
  })

  describe('ten minutes on, with polls still behind', () => {
    beforeEach(async () => {
      store.confirmState('platform-dbs', 'feature/CONN-1387', 'open')
      now += 10 * 60_000
      source.answers.push([pullRequest('draft')])
      store.refresh()
      await settle()
    })

    it('goes back to what GitHub says', () => {
      assert.equal(store.find('platform-dbs', 'feature/CONN-1387')?.state, 'draft')
    })
  })

  describe('once a poll agrees, and the pull request later changes on GitHub', () => {
    beforeEach(async () => {
      store.confirmState('platform-dbs', 'feature/CONN-1387', 'open')
      source.answers.push([pullRequest('open')], [pullRequest('merged')])
      store.refresh()
      await settle()
      store.refresh()
      await settle()
    })

    it('follows GitHub again', () => {
      assert.equal(store.find('platform-dbs', 'feature/CONN-1387')?.state, 'merged')
    })
  })
})
