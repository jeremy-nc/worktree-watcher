/**
 * How a worktree's branch compares with the same branch on the remote, in
 * terms of changes rather than commit ids. A rebase on the remote gives the
 * same changes new ids; counting ids alone calls them unpushed, and pushing
 * them would then undo the rebase.
 */

export interface SyncCounts {
  /** Commits on the local branch and not on the remote branch, by id. */
  readonly localOnly: number
  /** Commits on the remote branch and not on the local branch, by id. */
  readonly remoteOnly: number
  /** Of `localOnly`, those whose change is not on the remote under any id. */
  readonly localChanges: number
  /** Of `remoteOnly`, those whose change is not here under any id. */
  readonly remoteChanges: number
  /** Subjects of the `localChanges` commits, newest first. */
  readonly localSubjects: readonly string[]
  /** Subjects of the `remoteChanges` commits, newest first. */
  readonly remoteSubjects: readonly string[]
}

export type BranchSync =
  | { readonly kind: 'in-sync' }
  | { readonly kind: 'no-remote-branch'; readonly unpushed: number }
  | { readonly kind: 'unpushed'; readonly counts: SyncCounts }
  | { readonly kind: 'behind'; readonly counts: SyncCounts }
  | { readonly kind: 'stale-after-rebase'; readonly counts: SyncCounts }
  | { readonly kind: 'diverged'; readonly counts: SyncCounts }

export function classifySync(counts: SyncCounts): BranchSync {
  if (counts.localOnly === 0 && counts.remoteOnly === 0) {
    return { kind: 'in-sync' }
  }
  if (counts.localChanges > 0 && counts.remoteOnly === 0) {
    return { kind: 'unpushed', counts }
  }
  if (counts.localChanges > 0) {
    return { kind: 'diverged', counts }
  }
  if (counts.localOnly > 0) {
    return { kind: 'stale-after-rebase', counts }
  }
  return { kind: 'behind', counts }
}

/** One plain sentence for a model or a person: what differs, and what that means. */
export function describeSync(sync: BranchSync): string {
  switch (sync.kind) {
    case 'in-sync':
      return 'the local branch matches the remote branch; nothing to push or pull'
    case 'no-remote-branch':
      return sync.unpushed > 0
        ? `the branch has never been pushed; ${commits(sync.unpushed)} exist only here`
        : 'the branch has never been pushed and has no commits of its own yet'
    case 'unpushed':
      return `${commits(sync.counts.localChanges)} here not on the remote: ${quote(sync.counts.localSubjects)}`
    case 'behind':
      return `the remote branch has ${commits(sync.counts.remoteChanges)} this worktree does not: ${quote(sync.counts.remoteSubjects)}; nothing here is unpushed`
    case 'stale-after-rebase':
      return [
        'the remote branch was rebased: every local commit is already on it with a new id, so nothing here is unpushed',
        sync.counts.remoteChanges > 0 ? `; it also has ${commits(sync.counts.remoteChanges)} from its new base: ${quote(sync.counts.remoteSubjects)}` : '',
        '. The local copy is only out of date; pushing would undo the rebase'
      ].join('')
    case 'diverged':
      return `${commits(sync.counts.localChanges)} here not on the remote (${quote(sync.counts.localSubjects)}) and the remote has ${commits(sync.counts.remoteChanges)} not here (${quote(sync.counts.remoteSubjects)})`
  }
}

function commits(count: number): string {
  return count === 1 ? '1 commit' : `${count} commits`
}

function quote(subjects: readonly string[]): string {
  const shown = subjects.slice(0, 3).map((subject) => `"${subject}"`)
  return subjects.length > 3 ? `${shown.join(', ')} and ${subjects.length - 3} more` : shown.join(', ')
}
