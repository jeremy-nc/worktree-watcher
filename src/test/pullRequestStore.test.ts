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
