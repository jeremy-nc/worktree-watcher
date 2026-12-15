import {
  applyStateOverrides,
  BranchRef,
  indexPullRequests,
  PullRequest,
  pullRequestKey,
  PullRequestState as State,
  StateOverride
} from '../domain/pullRequest'
import { Emitter } from './emitter'
import { Disposable, GitHubSettings, Logger, PullRequestSource } from './ports'

/** Failures back off rather than hammering a rate-limited or offline API. */
const MAX_BACKOFF_MS = 30 * 60_000

/** How long a confirmed change outlasts polls that have not caught up with it. */
const OVERRIDE_MS = 10 * 60_000

export interface PullRequestState {
  readonly status: 'idle' | 'disabled' | 'unavailable' | 'loading' | 'ready' | 'error'
  readonly byBranch: ReadonlyMap<string, PullRequest>
  readonly fetchedAt?: number
  readonly error?: string
}

/**
 * Polls pull request status for a set of branches.
 *
 * Deliberately separate from `WorktreeStore`: the panel is fully functional
 * without GitHub, so this owns its own lifecycle, its own failure modes and its
 * own enabled flag. Turning it off, or losing `gh`, changes nothing else.
 */
export class PullRequestStore implements Disposable {
  private readonly changed = new Emitter<PullRequestState>()
  readonly onDidChange = this.changed.on.bind(this.changed)

  private state: PullRequestState = { status: 'idle', byBranch: new Map() }
  private refs: readonly BranchRef[] = []
  private timer?: ReturnType<typeof setTimeout>
  /** When the next poll is due, after a success or a backoff; activating sooner waits for it. */
  private nextDueAt = 0
  private overrides = new Map<string, StateOverride>()
  /** What GitHub last said, before confirmed changes are laid over it. */
  private polled: ReadonlyMap<string, PullRequest> = new Map()
  private consumers = 0
  private inFlight = false
  private settingsListener?: Disposable

  constructor(
    private readonly source: PullRequestSource,
    private readonly settings: GitHubSettings,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now
  ) {}

  get current(): PullRequestState {
    return this.state
  }

  /** Look up a worktree's pull request. */
  find(repository: string, branch: string | undefined): PullRequest | undefined {
    return branch ? this.state.byBranch.get(pullRequestKey(repository, branch)) : undefined
  }

  /**
   * Shows a change GitHub just confirmed, such as marking ready for review,
   * at once and without another request, and keeps it while polls lag behind.
   */
  confirmState(repository: string, branch: string, state: State): void {
    this.overrides.set(pullRequestKey(repository, branch), { state, until: this.now() + OVERRIDE_MS })
    this.publish(this.state.status)
  }

  activate(): Disposable {
    if (++this.consumers === 1) {
      this.settingsListener = this.settings.onDidChange(() => {
        this.publish('idle')
        void this.poll()
      })
      // Coming back into view or focus resumes the schedule rather than
      // restarting it: polling at once on every focus change ignored the backoff.
      const wait = this.nextDueAt - this.now()
      if (wait > 0) {
        this.schedule(wait)
      } else {
        void this.poll()
      }
    }
    return {
      dispose: () => {
        if (--this.consumers === 0) {
          this.stop()
        }
      }
    }
  }

  /**
   * Tell the store which branches matter. Called after each worktree scan; a
   * changed set triggers an immediate refresh, an unchanged one does not.
   */
  setBranches(refs: readonly BranchRef[]): void {
    const next = [...refs].sort(compareRefs)
    if (sameRefs(this.refs, next)) {
      return
    }
    this.refs = next
    if (this.consumers > 0) {
      void this.poll()
    }
  }

  refresh(): void {
    if (this.consumers > 0) {
      void this.poll()
    }
  }

  dispose(): void {
    this.stop()
    this.changed.dispose()
  }

  private async poll(): Promise<void> {
    if (this.inFlight) {
      return
    }
    if (!this.settings.enabled) {
      this.publish('disabled', { byBranch: new Map(), fetchedAt: undefined })
      return
    }
    if (this.refs.length === 0) {
      return
    }

    this.inFlight = true
    this.publish('loading')

    try {
      if (!(await this.source.available())) {
        // Not an error: gh simply is not installed or signed in.
        this.logger.info('GitHub polling idle — `gh` is unavailable or not authenticated')
        this.publish('unavailable', { byBranch: new Map(), fetchedAt: undefined })
        this.schedule(this.intervalMs)
        return
      }

      const pullRequests = await this.source.fetch(this.refs)
      this.logger.info(`GitHub: ${pullRequests.length} pull requests for ${this.refs.length} branches`)
      this.publish('ready', { byBranch: indexPullRequests(pullRequests), fetchedAt: Date.now() })
      this.schedule(this.intervalMs)
    } catch (error) {
      this.logger.error('GitHub poll failed', error)
      // Keep the last good results: stale status beats none.
      this.publish('error', { error: describe(error) })
      this.schedule(Math.min(this.intervalMs * 4, MAX_BACKOFF_MS))
    } finally {
      this.inFlight = false
    }
  }

  private get intervalMs(): number {
    return Math.max(1, this.settings.pollMinutes) * 60_000
  }

  private schedule(delayMs: number): void {
    this.nextDueAt = this.now() + delayMs
    clearTimeout(this.timer)
    this.timer = this.consumers > 0 ? setTimeout(() => void this.poll(), delayMs) : undefined
  }

  /**
   * Publishes a status, with a new answer from GitHub when there is one, and
   * otherwise the last one; confirmed changes are laid over it each time.
   */
  private publish(
    status: PullRequestState['status'],
    update: { byBranch?: ReadonlyMap<string, PullRequest>; fetchedAt?: number; error?: string } = {}
  ): void {
    if (update.byBranch) {
      this.polled = update.byBranch
    }
    const { byBranch, overrides } = applyStateOverrides(this.polled, this.overrides, this.now())
    this.overrides = overrides
    this.state = {
      status,
      byBranch,
      fetchedAt: 'fetchedAt' in update ? update.fetchedAt : this.state.fetchedAt,
      ...(update.error !== undefined && { error: update.error })
    }
    this.changed.fire(this.state)
  }

  private stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.settingsListener?.dispose()
    this.settingsListener = undefined
  }
}

function compareRefs(a: BranchRef, b: BranchRef): number {
  return `${a.repository}#${a.branch}`.localeCompare(`${b.repository}#${b.branch}`)
}

function sameRefs(a: readonly BranchRef[], b: readonly BranchRef[]): boolean {
  return (
    a.length === b.length &&
    a.every((ref, index) => ref.repository === b[index].repository && ref.branch === b[index].branch)
  )
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
