import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { BranchSyncReader } from '../application/ports'
import { BranchSync, classifySync } from '../domain/branchSync'

const run = promisify(execFile)
const FETCH_TIMEOUT_MS = 15_000
const TIMEOUT_MS = 10_000

/**
 * Compares a worktree's branch with `origin/<branch>` after fetching it, so
 * the answer is about the remote as it is now rather than as last fetched.
 * Equivalent changes are matched by patch, which is what tells a rebased
 * remote apart from genuinely unpushed work.
 */
export class GitBranchSync implements BranchSyncReader {
  async sync(worktreePath: string, branch: string): Promise<BranchSync | undefined> {
    const git = (args: readonly string[], timeout = TIMEOUT_MS): Promise<string> =>
      run('git', ['-C', worktreePath, ...args], { timeout }).then(({ stdout }) => stdout.trim())

    // A failed fetch leaves the last fetched state, which is still the best answer available.
    await git(['fetch', '--quiet', 'origin', branch], FETCH_TIMEOUT_MS).catch(() => undefined)
    const remote = `origin/${branch}`
    const hasRemote = await git(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}`])
      .then(() => true)
      .catch(() => false)
    if (!hasRemote) {
      const unpushed = await git(['rev-list', '--count', 'HEAD', '--not', '--remotes']).catch(() => '0')
      return { kind: 'no-remote-branch', unpushed: Number.parseInt(unpushed, 10) || 0 }
    }

    const range = `HEAD...${remote}`
    const [localOnly, remoteOnly, local, remoteSide] = await Promise.all([
      git(['rev-list', '--count', '--left-only', range]),
      git(['rev-list', '--count', '--right-only', range]),
      git(['log', '--format=%s', '--left-only', '--cherry-pick', range]),
      git(['log', '--format=%s', '--right-only', '--cherry-pick', range])
    ])
    const localSubjects = lines(local)
    const remoteSubjects = lines(remoteSide)
    return classifySync({
      localOnly: Number.parseInt(localOnly, 10) || 0,
      remoteOnly: Number.parseInt(remoteOnly, 10) || 0,
      localChanges: localSubjects.length,
      remoteChanges: remoteSubjects.length,
      localSubjects,
      remoteSubjects
    })
  }
}

function lines(output: string): string[] {
  return output.split('\n').filter((line) => line.trim().length > 0)
}
