import { worktreeSetKey } from '../domain/diskUsage'
import { Repository } from '../domain/model'
import { Emitter } from './emitter'
import { Disposable, DiskUsageReader, Logger } from './ports'

/** Results shared between windows, so one window measures and the rest read. */
export interface SharedResults {
  get<T>(key: string, intervalMs: number, fetcher: () => Promise<T>): Promise<T>
}

/** Sizes drift as builds run; this is how often a repository is measured again. */
const REMEASURE_MS = 30 * 60_000

/**
 * How much disk each repository's worktrees take, measured in the background.
 *
 * Measuring walks every file, build output included, so repositories are done
 * one at a time while the panel is in use, again when their worktrees change,
 * and otherwise every half hour. Other windows read the same results.
 */
export class DiskUsageStore implements Disposable {
  private readonly changed = new Emitter<void>()
  readonly onDidChange = this.changed.on.bind(this.changed)

  private readonly sizes = new Map<string, number>()
  private repositories: readonly Repository[] = []
  private measured = new Map<string, string>()
  private queue: Repository[] = []
  private running = false
  private consumers = 0
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private readonly reader: DiskUsageReader,
    private readonly shared: SharedResults,
    private readonly logger: Logger
  ) {}

  /** Bytes the repository's worktrees take, once measured. */
  sizeOf(worktreesPath: string): number | undefined {
    return this.sizes.get(worktreesPath)
  }

  setRepositories(repositories: readonly Repository[]): void {
    this.repositories = repositories
    if (this.consumers > 0) {
      this.enqueue(repositories.filter((repository) => this.measured.get(repository.worktreesPath) !== worktreeSetKey(repository)))
    }
  }

  activate(): Disposable {
    if (++this.consumers === 1) {
      this.setRepositories(this.repositories)
      this.timer = setInterval(() => this.enqueue(this.repositories), REMEASURE_MS)
    }
    return {
      dispose: () => {
        if (--this.consumers === 0) {
          clearInterval(this.timer)
          this.timer = undefined
          this.queue = []
        }
      }
    }
  }

  dispose(): void {
    clearInterval(this.timer)
    this.queue = []
    this.changed.dispose()
  }

  private enqueue(repositories: readonly Repository[]): void {
    const waiting = new Set(this.queue.map((repository) => repository.worktreesPath))
    this.queue.push(...repositories.filter((repository) => !waiting.has(repository.worktreesPath)))
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    try {
      for (let next = this.queue.shift(); next && this.consumers > 0; next = this.queue.shift()) {
        await this.measure(next)
      }
    } finally {
      this.running = false
    }
  }

  private async measure(repository: Repository): Promise<void> {
    const key = worktreeSetKey(repository)
    try {
      const bytes = await this.shared.get(`disk:${key}`, REMEASURE_MS, () => this.reader.sizeOf(repository.worktreesPath))
      this.measured.set(repository.worktreesPath, key)
      if (bytes !== undefined && bytes !== this.sizes.get(repository.worktreesPath)) {
        this.sizes.set(repository.worktreesPath, bytes)
        this.changed.fire()
      }
    } catch (error) {
      this.logger.error(`could not measure ${repository.worktreesPath}`, error)
    }
  }
}
