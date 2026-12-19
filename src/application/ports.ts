/**
 * Ports — the interfaces the application layer depends on. Every one of these is
 * implemented in `infrastructure/` against VS Code or the filesystem, and can be
 * replaced by a fake in tests. Nothing here imports `vscode`.
 */
import { ClaudeSession, Scan } from '../domain/model'
import { BranchRef, PullRequest } from '../domain/pullRequest'
import { PullRequestSidecar } from '../domain/pullRequestSidecar'
import { SummaryRecord } from '../domain/sessionDigest'
import { BranchSync } from '../domain/branchSync'
import { WorktreeStatus } from '../domain/removal'
import { Activity } from '../domain/activity'
import { ReviewScope } from '../domain/reviewRequests'
import { Build } from '../domain/build'
import { CacheEntry } from '../domain/sharedCache'

export interface Disposable {
  dispose(): void
}

export interface ScanOptions {
  readonly rootPath: string
  readonly maxDepth: number
}

export interface WorktreeScanner {
  scan(options: ScanOptions): Promise<Scan>
}

export interface DirectoryWatcher {
  /**
   * Watch each path for direct-child changes only. Implementations must not
   * recurse: the paths supplied are container directories, and recursing would
   * mean watching every file in every checked-out repository.
   */
  watch(paths: readonly string[], onChange: () => void): Disposable

  /** As `watch`, but ignoring content changes — only entries added or removed. */
  watchStructure(paths: readonly string[], onChange: () => void): Disposable
}

export interface Settings {
  readonly rootPath: string
  readonly maxDepth: number
  readonly showEmptyRepositories: boolean
  /** Characters of session title shown ahead of the branch; 0 hides it. */
  readonly sessionTitleLength: number
  /** Idle days after which clean-up offers a worktree for removal. */
  readonly staleDays: number
  /** Whose review requests to list. */
  readonly reviewScope: ReviewScope
  readonly excludeDraftReviews: boolean
  readonly excludeReviewedByMe: boolean
  /** Scratch directory for working on dependency-bump pull requests. */
  readonly botWorkspace: string
  /** Opening message for a session started against a pull request. */
  readonly sessionPrompt: string
  onDidChange(listener: () => void): Disposable
}

/**
 * Drops recorded sessions that are not actually resumable.
 *
 * A session id firing SessionStart does not guarantee a resumable conversation —
 * some sessions start and never write a transcript, and `claude --resume` on one
 * of those fails. The filter has to happen on read: at SessionStart the
 * transcript does not exist yet, so the hook cannot know.
 *
 * Implementations must be conservative: drop a session only when it can be
 * positively shown to be dead, and return the input unchanged when verification
 * is impossible.
 */
export interface SessionVerifier {
  resumable(sessions: readonly ClaudeSession[]): Promise<readonly ClaudeSession[]>

  /** Directory whose contents determine which sessions exist for this worktree. */
  transcriptDirectory(worktreePath: string): string

  /** When any of these sessions' transcripts was last written, as epoch ms. */
  lastWriteAt(sessionIds: readonly string[]): Promise<number | undefined>
}

/** Reads the titles Claude Code displays for sessions. */
export interface SessionTitleReader {
  titles(sessionIds: readonly string[]): Promise<Map<string, string>>
}

/** Reads pull request status for a set of branches. */
export interface PullRequestSource {
  /** False when the client is missing or unauthenticated — not an error. */
  available(): Promise<boolean>
  fetch(refs: readonly BranchRef[]): Promise<readonly PullRequest[]>
}

/** Reads a session's whole transcript, for a digest to be taken from. */
export interface TranscriptReader {
  transcript(sessionId: string): Promise<{ readonly text: string; readonly bytes: number } | undefined>
}

/** Measures how much disk a folder takes, in bytes. */
export interface DiskUsageReader {
  sizeOf(directory: string): Promise<number | undefined>
}

/** Moves a pull request between draft and ready for review. */
export interface PullRequestReadiness {
  markReady(url: string): Promise<void>
  convertToDraft(url: string): Promise<void>
}

/** Compares a worktree's branch with the same branch on the remote. */
export interface BranchSyncReader {
  sync(worktreePath: string, branch: string): Promise<BranchSync | undefined>
}

/** Answers a self-contained prompt with text, headless and with no tools. */
export interface PromptRunner {
  run(prompt: string): Promise<string>
}

/** Keeps `summary.md` in a worktree's metadata directory. */
export interface SummaryStore {
  read(metadataPath: string): Promise<SummaryRecord | undefined>
  write(metadataPath: string, record: SummaryRecord): Promise<void>
}

/** Keeps `pull-request.json` in a worktree's metadata directory. */
export interface PullRequestSidecarWriter {
  write(metadataPath: string, sidecar: PullRequestSidecar): Promise<void>
  remove(metadataPath: string): Promise<void>
}

export interface GitHubSettings {
  readonly enabled: boolean
  readonly organisation: string
  readonly pollMinutes: number
  onDidChange(listener: () => void): Disposable
}

/**
 * Removes worktrees. Implementations must not force anything implicitly: git's
 * own refusals are the safety net and are surfaced for explicit confirmation.
 */
export interface WorktreeRemover {
  status(worktreePath: string): Promise<WorktreeStatus>
  /** Resolve before removing — afterwards the worktree directory is gone. */
  mainRepository(worktreePath: string): Promise<string>
  remove(mainRepository: string, worktreePath: string, force: boolean): Promise<void>
  deleteBranch(mainRepository: string, branch: string, force: boolean): Promise<void>
}

export interface ActivitySnapshot {
  readonly activity?: Activity
  /** The session's background subagents still at work, each read from its own transcript. */
  readonly agents?: readonly Activity[]
  /** Where those subagents' transcripts are, once the session has started any. */
  readonly agentsDirectory?: string
  /**
   * Directory holding the transcript that was actually read, so the store
   * watches where the session really is rather than where it was recorded.
   */
  readonly directory?: string
}

/** Reads what a session is doing from its transcript. */
export interface ActivityReader {
  read(sessionId: string): Promise<ActivitySnapshot>
}

export interface ActivitySettings {
  readonly enabled: boolean
  onDidChange(listener: () => void): Disposable
}

/** Reads build status from a CI server. */
export interface BuildSource {
  /** False when unconfigured or not signed in — not an error. */
  available(): Promise<boolean>
  buildsForBranch(branch: string): Promise<readonly Build[]>
}

export interface TeamCitySettings {
  readonly enabled: boolean
  readonly url: string
  readonly iapClientId: string
  readonly iapClientSecret: string
  /** Optional override when IAP expects an audience other than the client id. */
  readonly iapAudience: string
  /** Build configuration names the deploy button looks for, in order. */
  readonly deployBuildTypeNames: readonly string[]
  /** Environments the deploy button may target. Empty removes the guard. */
  readonly deployEnvironment: string
  readonly pollMinutes: number
  onDidChange(listener: () => void): Disposable
}

/**
 * A cache visible to every VS Code window on this machine, with a per-key lock
 * so two windows do not fetch the same thing at once.
 *
 * Implementations must fail open. A cache that cannot be read reports nothing
 * cached, a lock that cannot be taken for a reason other than contention reports
 * success, and a failed write is dropped. Every failure then degrades to the
 * window fetching for itself — the behaviour before there was a cache — and
 * never to serving something wrong.
 */
export interface SharedCache {
  read<T>(key: string): Promise<CacheEntry<T> | undefined>
  write<T>(key: string, value: T, fetchedAt: number): Promise<void>
  /** True when this window now holds the lock. */
  tryLock(key: string): Promise<boolean>
  unlock(key: string): Promise<void>
  /** True when some window holds a live lock on this key. */
  isLocked(key: string): Promise<boolean>
}

export interface Logger {
  info(message: string): void
  error(message: string, error?: unknown): void
}
