import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'

import { BranchSync, classifySync, describeSync, SyncCounts } from '../domain/branchSync'
import { GitBranchSync } from '../infrastructure/gitBranchSync'

const run = promisify(execFile)
const BRANCH = 'fix/ABC-1'

function counts(overrides: Partial<SyncCounts>): SyncCounts {
  return { localOnly: 0, remoteOnly: 0, localChanges: 0, remoteChanges: 0, localSubjects: [], remoteSubjects: [], ...overrides }
}

describe('classifySync', () => {
  it('calls identical branches in sync', () => {
    assert.equal(classifySync(counts({})).kind, 'in-sync')
  })

  it('calls new local changes unpushed', () => {
    assert.equal(classifySync(counts({ localOnly: 1, localChanges: 1 })).kind, 'unpushed')
  })

  it('calls new remote changes behind', () => {
    assert.equal(classifySync(counts({ remoteOnly: 2, remoteChanges: 2 })).kind, 'behind')
  })

  it('calls local commits whose changes are all on the remote under new ids stale after a rebase', () => {
    assert.equal(classifySync(counts({ localOnly: 2, remoteOnly: 3, remoteChanges: 1 })).kind, 'stale-after-rebase')
  })

  it('calls new changes on both sides diverged', () => {
    assert.equal(classifySync(counts({ localOnly: 1, localChanges: 1, remoteOnly: 1, remoteChanges: 1 })).kind, 'diverged')
  })
})

describe('describeSync', () => {
  it('says a rebased remote leaves nothing to push, and names what the new base added', () => {
    const sync: BranchSync = classifySync(counts({ localOnly: 2, remoteOnly: 3, remoteChanges: 1, remoteSubjects: ['CONN-1363: Close calls'] }))
    const text = describeSync(sync)
    assert.match(text, /rebased/)
    assert.match(text, /nothing here is unpushed/)
    assert.match(text, /"CONN-1363: Close calls"/)
    assert.match(text, /pushing would undo the rebase/)
  })

  it('names the unpushed commits', () => {
    assert.equal(
      describeSync(classifySync(counts({ localOnly: 1, localChanges: 1, localSubjects: ['Fix it'] }))),
      '1 commit here not on the remote: "Fix it"'
    )
  })
})

describe('GitBranchSync against a real remote', () => {
  let root: string
  let worktree: string
  let other: string
  let sync: BranchSync | undefined

  const git = (cwd: string, ...args: string[]): Promise<unknown> =>
    run('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  const commit = async (cwd: string, file: string, message: string): Promise<void> => {
    await fs.writeFile(path.join(cwd, file), message)
    await git(cwd, 'add', file)
    await git(cwd, 'commit', '-q', '-m', message)
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ww-sync-')))
    const remote = path.join(root, 'remote.git')
    worktree = path.join(root, 'here')
    other = path.join(root, 'elsewhere')
    await run('git', ['init', '-q', '--bare', '-b', 'main', remote])
    await run('git', ['clone', '-q', remote, worktree])
    await commit(worktree, 'base.txt', 'base')
    await git(worktree, 'push', '-q', 'origin', 'HEAD:main')
    await git(worktree, 'switch', '-q', '-c', BRANCH)
    await commit(worktree, 'fix.txt', 'ABC-1: the fix')
    await git(worktree, 'push', '-q', '-u', 'origin', BRANCH)
    await run('git', ['clone', '-q', remote, other])
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  describe('after the branch is rebased and force-pushed from elsewhere', () => {
    beforeEach(async () => {
      await commit(other, 'main.txt', 'ABC-2: merged to main')
      await git(other, 'push', '-q', 'origin', 'HEAD:main')
      await git(other, 'switch', '-q', BRANCH)
      await git(other, 'rebase', '-q', 'main')
      await git(other, 'push', '-q', '--force', 'origin', BRANCH)
      sync = await new GitBranchSync().sync(worktree, BRANCH)
    })

    it('sees the local copy as out of date, not as unpushed', () => {
      assert.equal(sync?.kind, 'stale-after-rebase')
      assert.deepEqual(sync?.kind === 'stale-after-rebase' && sync.counts.remoteSubjects, ['ABC-2: merged to main'])
    })
  })

  describe('after a genuinely new local commit', () => {
    beforeEach(async () => {
      await commit(worktree, 'more.txt', 'ABC-1: follow-up')
      sync = await new GitBranchSync().sync(worktree, BRANCH)
    })

    it('calls it unpushed and names it', () => {
      assert.equal(sync?.kind, 'unpushed')
      assert.deepEqual(sync?.kind === 'unpushed' && sync.counts.localSubjects, ['ABC-1: follow-up'])
    })
  })

  describe('when nothing has changed', () => {
    beforeEach(async () => {
      sync = await new GitBranchSync().sync(worktree, BRANCH)
    })

    it('calls it in sync', () => {
      assert.equal(sync?.kind, 'in-sync')
    })
  })
})
