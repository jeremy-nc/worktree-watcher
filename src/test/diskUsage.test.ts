import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { DiskUsageStore, SharedResults } from '../application/diskUsageStore'
import { Disposable } from '../application/ports'
import { formatSize } from '../domain/diskUsage'
import { repositoryDescription } from '../domain/display'
import { Repository } from '../domain/model'
import { DuDiskUsage } from '../infrastructure/duDiskUsage'

const MB = 1024 * 1024

function repository(name: string, ...worktrees: string[]): Repository {
  return {
    name,
    worktreesPath: `/Users/dev/Code/${name}.worktrees`,
    worktrees: worktrees.map((folder) => ({
      absolutePath: `/Users/dev/Code/${name}.worktrees/${folder}`,
      folderPath: folder,
      branch: folder,
      isMain: false,
      claudeSessions: []
    }))
  }
}

describe('formatSize', () => {
  it('reads in megabytes below a gigabyte and gigabytes above', () => {
    assert.equal(formatSize(911 * MB), '911 MB')
    assert.equal(formatSize(3.68 * 1024 * MB), '3.7 GB')
    assert.equal(formatSize(12.4 * 1024 * MB), '12 GB')
    assert.equal(formatSize(200 * 1024), '< 1 MB')
  })
})

describe('repositoryDescription', () => {
  it('adds the size once it is known', () => {
    const repo = repository('audience-match-service', 'a', 'b')
    assert.equal(repositoryDescription(repo), '2 worktrees')
    assert.equal(repositoryDescription(repo, 1904 * MB), '2 worktrees  ·  1.9 GB')
  })
})

/** Answers every ask by measuring, like a cache that is always stale. */
const noCache: SharedResults = { get: (_key, _interval, fetcher) => fetcher() }
const logger = { info: () => undefined, error: () => undefined }
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('DiskUsageStore', () => {
  let measured: string[]
  let store: DiskUsageStore
  let active: Disposable
  let inFlight: number
  let mostInFlight: number

  beforeEach(async () => {
    measured = []
    inFlight = 0
    mostInFlight = 0
    const reader = {
      async sizeOf(directory: string): Promise<number> {
        measured.push(path.basename(directory))
        mostInFlight = Math.max(mostInFlight, ++inFlight)
        await settle()
        inFlight--
        return 100 * MB
      }
    }
    store = new DiskUsageStore(reader, noCache, logger)
    active = store.activate()
    store.setRepositories([repository('upside', 'a'), repository('reinz', 'b', 'c')])
    for (let round = 0; round < 6; round++) {
      await settle()
    }
  })

  afterEach(() => {
    active.dispose()
    store.dispose()
  })

  it('measures each repository once, one at a time', () => {
    assert.deepEqual(measured, ['upside.worktrees', 'reinz.worktrees'])
    assert.equal(mostInFlight, 1)
    assert.equal(store.sizeOf('/Users/dev/Code/upside.worktrees'), 100 * MB)
  })

  describe('after a rescan', () => {
    beforeEach(async () => {
      measured = []
      store.setRepositories([repository('upside', 'a'), repository('reinz', 'b', 'c', 'd')])
      for (let round = 0; round < 6; round++) {
        await settle()
      }
    })

    it('measures again only the repository whose worktrees changed', () => {
      assert.deepEqual(measured, ['reinz.worktrees'])
    })
  })
})

describe('DuDiskUsage', () => {
  let directory: string

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ww-du-'))
    await fs.writeFile(path.join(directory, 'big.bin'), Buffer.alloc(2 * MB))
  })

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true })
  })

  it('measures a real folder in bytes', async () => {
    const bytes = await new DuDiskUsage().sizeOf(directory)
    assert.ok(bytes !== undefined && bytes >= 2 * MB && bytes < 3 * MB, `measured ${bytes}`)
  })
})
