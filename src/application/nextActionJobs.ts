import { Worktree } from '../domain/model'
import { BranchState, NextAction, nextActionsPrompt, parseNextActions } from '../domain/nextActions'
import { DigestFocus, extractDigest } from '../domain/sessionDigest'
import { Emitter } from './emitter'
import { Disposable, PromptRunner, TranscriptReader } from './ports'

export type NextActionsJob =
  | { readonly kind: 'running' }
  | { readonly kind: 'ready'; readonly sessionId: string; readonly actions: readonly NextAction[]; readonly at: number }
  | { readonly kind: 'failed'; readonly message: string }

const DEFAULT_CONCURRENCY = 2

/**
 * Next-action suggestions per worktree, worked out in the background so
 * several rows can be thinking at once and nothing interrupts you: a row
 * shows its own job, and its answer waits there until you open it.
 *
 * Asking again for the same worktree supersedes the earlier ask; an answer
 * that arrives after a newer ask is dropped. Runs are capped so a burst of
 * clicks queues rather than starting a model run per row.
 */
export class NextActionJobs implements Disposable {
  private readonly changed = new Emitter<string>()
  readonly onDidChange = this.changed.on.bind(this.changed)
  private readonly jobs = new Map<string, NextActionsJob>()
  private readonly generations = new Map<string, number>()
  private readonly waiting: (() => void)[] = []
  private running = 0

  constructor(
    private readonly transcripts: TranscriptReader,
    private readonly runner: PromptRunner,
    private readonly options: {
      readonly windowMs: () => number
      readonly focus?: (worktree: Worktree) => DigestFocus | undefined
      readonly home?: string
      readonly concurrency?: number
      readonly now?: () => number
    }
  ) {}

  get(worktreePath: string): NextActionsJob | undefined {
    return this.jobs.get(worktreePath)
  }

  clear(worktreePath: string): void {
    this.generations.set(worktreePath, (this.generations.get(worktreePath) ?? 0) + 1)
    if (this.jobs.delete(worktreePath)) {
      this.changed.fire(worktreePath)
    }
  }

  /** Resolves with the job this ask settled into, or undefined when a newer ask superseded it. */
  async ask(worktree: Worktree, state: () => Promise<BranchState>): Promise<NextActionsJob | undefined> {
    const key = worktree.absolutePath
    const generation = (this.generations.get(key) ?? 0) + 1
    this.generations.set(key, generation)
    this.set(key, { kind: 'running' })

    await this.slot()
    try {
      if (this.generations.get(key) !== generation) {
        return undefined
      }
      const settled = await this.work(worktree, state)
      if (this.generations.get(key) !== generation) {
        return undefined
      }
      this.set(key, settled)
      return settled
    } finally {
      this.release()
    }
  }

  dispose(): void {
    this.changed.dispose()
  }

  private async work(worktree: Worktree, state: () => Promise<BranchState>): Promise<NextActionsJob> {
    const latest = worktree.claudeSessions[0]
    if (!latest) {
      return { kind: 'failed', message: 'no Claude session is recorded for it' }
    }
    try {
      const [transcript, branch] = await Promise.all([this.transcripts.transcript(latest.id), state()])
      if (!transcript) {
        return { kind: 'failed', message: "its session's transcript could not be found" }
      }
      const now = (this.options.now ?? Date.now)()
      const digest = extractDigest(transcript.text, {
        sessionId: latest.id,
        since: now - this.options.windowMs(),
        focus: this.options.focus?.(worktree),
        home: this.options.home
      })
      const actions = parseNextActions(await this.runner.run(nextActionsPrompt(digest, branch)))
      if (actions.length === 0) {
        return { kind: 'failed', message: 'the answer held no usable actions' }
      }
      return { kind: 'ready', sessionId: latest.id, actions, at: now }
    } catch (error) {
      return { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
  }

  private set(key: string, job: NextActionsJob): void {
    this.jobs.set(key, job)
    this.changed.fire(key)
  }

  private slot(): Promise<void> {
    if (this.running < (this.options.concurrency ?? DEFAULT_CONCURRENCY)) {
      this.running++
      return Promise.resolve()
    }
    return new Promise((resolve) => this.waiting.push(() => {
      this.running++
      resolve()
    }))
  }

  private release(): void {
    this.running--
    this.waiting.shift()?.()
  }
}
