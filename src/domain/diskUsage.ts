import { Repository } from './model'

const KB = 1024
const MB = KB * 1024
const GB = MB * 1024

/** `940 MB`, `3.7 GB`, `12 GB`: one decimal only where it still says something. */
export function formatSize(bytes: number): string {
  if (bytes >= GB) {
    const gigabytes = bytes / GB
    return `${gigabytes < 10 ? gigabytes.toFixed(1) : Math.round(gigabytes)} GB`
  }
  if (bytes >= MB) {
    return `${Math.round(bytes / MB)} MB`
  }
  return '< 1 MB'
}

/**
 * Identifies a repository's set of worktrees, so adding or removing one,
 * which is when its size changes most, asks for a fresh measurement.
 */
export function worktreeSetKey(repository: Repository): string {
  const paths = repository.worktrees
    .filter((worktree) => !worktree.isMain)
    .map((worktree) => worktree.absolutePath)
    .sort()
  return `${repository.worktreesPath}|${paths.join(',')}`
}
