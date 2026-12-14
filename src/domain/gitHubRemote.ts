/** Where a repository lives on GitHub: the owner and the repository's name there. */
export interface GitHubRepository {
  readonly owner: string
  readonly name: string
}

/**
 * The GitHub repository a remote URL points at, for the HTTPS and SSH forms
 * git writes; anything not on github.com is undefined.
 */
export function parseGitHubRemote(url: string): GitHubRepository | undefined {
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match ? { owner: match[1], name: match[2] } : undefined
}

/** The `url` of `[remote "origin"]` in a git config file. */
export function originUrl(config: string): string | undefined {
  let inOrigin = false
  for (const line of config.split('\n')) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line)
    if (section) {
      inOrigin = /^remote\s+"origin"$/.test(section[1].trim())
      continue
    }
    const url = inOrigin ? /^\s*url\s*=\s*(.+?)\s*$/.exec(line) : null
    if (url) {
      return url[1]
    }
  }
  return undefined
}

/**
 * Whether pull requests are looked up for this owner. An empty allowlist
 * allows every owner; matching ignores case, as GitHub does.
 */
export function isOwnerAllowed(owner: string, allowed: readonly string[]): boolean {
  return allowed.length === 0 || allowed.some((entry) => entry.toLowerCase() === owner.toLowerCase())
}
