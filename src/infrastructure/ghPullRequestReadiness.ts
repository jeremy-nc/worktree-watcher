import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { PullRequestReadiness } from '../application/ports'

const run = promisify(execFile)
const TIMEOUT_MS = 30_000

/** `gh pr ready` takes the pull request's URL, so the repository needs no separate lookup. */
export function readinessArgs(url: string, ready: boolean): string[] {
  return ['pr', 'ready', url, ...(ready ? [] : ['--undo'])]
}

/** Flips a pull request between draft and ready for review with `gh`. */
export class GhPullRequestReadiness implements PullRequestReadiness {
  async markReady(url: string): Promise<void> {
    await run('gh', readinessArgs(url, true), { timeout: TIMEOUT_MS })
  }

  async convertToDraft(url: string): Promise<void> {
    await run('gh', readinessArgs(url, false), { timeout: TIMEOUT_MS })
  }
}
