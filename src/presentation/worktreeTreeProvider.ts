import * as os from 'node:os'
import * as vscode from 'vscode'

import { NextActionsJob } from '../application/nextActionJobs'
import { rowUri } from './focusedSessionDecorations'
import { NextAction } from '../domain/nextActions'
import { SessionTitleReader } from '../application/ports'
import { State, WorktreeStore } from '../application/worktreeStore'
import {
  compareByLastTouched,
  compareRepositoriesByLastTouched,
  compareWorktrees,
  describeWhen,
  repositoryDescription,
  tildify,
  worktreeDescription,
  labelWithSession,
  worktreeLabel
} from '../domain/display'
import { Repository, Worktree } from '../domain/model'
import { Activity } from '../domain/activity'
import { BranchBuilds, buildSummary, buildTypeLabel } from '../domain/build'
import {
  botThreadsOf,
  botThreadsSummary,
  displayedPullRequest,
  isFinished,
  PullRequest,
  pullRequestSummary,
  reviewSummary
} from '../domain/pullRequest'
import { FilterContext, passesFilter, showsRepository, WorktreeFilter } from '../domain/worktreeFilter'

/** Looks up what a session is doing, if the feature is on. */
export interface ActivityLookup {
  find(sessionId: string): Activity | undefined
  /** What any session is running inside a directory, if anything. */
  findInDirectory(directory: string): Activity | undefined
}

/** Looks up the next-action suggestions being worked out, or waiting, for a worktree. */
export interface NextActionLookup {
  get(worktreePath: string): NextActionsJob | undefined
}

/** Looks up CI build status for a worktree branch, if the feature is on. */
export interface BuildLookup {
  find(repository: string, branch: string | undefined): BranchBuilds | undefined
}

/** Looks up the pull request for a worktree branch, if the feature is on. */
export interface PullRequestLookup {
  find(repository: string, branch: string | undefined): PullRequest | undefined
  /** Whether a poll has answered yet, which decides if a worktree's last known state shows. */
  readonly current: { readonly status: string; readonly fetchedAt?: number }
}

export type Node =
  | { readonly kind: 'repository'; readonly repository: Repository }
  | { readonly kind: 'worktree'; readonly repository: Repository; readonly worktree: Worktree }
  | {
      readonly kind: 'nextAction'
      readonly repository: Repository
      readonly worktree: Worktree
      readonly sessionId: string
      readonly action: NextAction
      readonly recommended: boolean
    }
  | { readonly kind: 'dismissNextActions'; readonly repository: Repository; readonly worktree: Worktree }

/**
 * Thin mapping from domain objects onto TreeItem. All wording and ordering comes
 * from `domain/display`; this layer only decides icons, collapsibility and commands.
 */
export class WorktreeTreeProvider implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>()
  readonly onDidChangeTreeData = this.changed.event

  private readonly home = os.homedir()

  /**
   * Title of each row's most recent session, by session id. Held here because
   * a label is built synchronously and a title needs a transcript read.
   */
  private sessionTitles: ReadonlyMap<string, string> = new Map()

  constructor(
    private readonly store: WorktreeStore,
    private readonly titles: SessionTitleReader,
    private readonly pullRequests: PullRequestLookup,
    private readonly activities: ActivityLookup,
    private readonly builds: BuildLookup,
    private readonly sessionTitleLength: () => number,
    private readonly filter: () => WorktreeFilter,
    private readonly filterContext: () => FilterContext,
    private readonly extraBotLogins: () => readonly string[],
    private readonly nextActions: NextActionLookup,
    private readonly diskUsage: { sizeOf(worktreesPath: string): number | undefined }
  ) {
    this.store.onDidChange((state: State) => {
      if (state.status !== 'scanning') {
        this.changed.fire(undefined)
        void this.refreshTitles()
      }
    })
  }

  /**
   * Re-reads the titles of the sessions the rows show, redrawing only if one
   * changed. Called after a scan and whenever a session's activity moves — a
   * title is generated, or renamed, while the session is being used.
   */
  async refreshTitles(): Promise<void> {
    const ids = this.store.current.repositories
      .flatMap((repository) => repository.worktrees)
      .map((worktree) => worktree.claudeSessions[0]?.id)
      .filter((id): id is string => id !== undefined)

    const next = await this.titles.titles(ids)
    if (!sameEntries(next, this.sessionTitles)) {
      this.sessionTitles = next
      this.changed.fire(undefined)
    }
  }

  /** Redraw without rescanning — used when pull request status lands, or the filter changes. */
  refresh(): void {
    this.changed.fire(undefined)
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'nextAction') {
      return this.nextActionItem(node)
    }
    if (node.kind === 'dismissNextActions') {
      return dismissNextActionsItem(node)
    }
    return node.kind === 'repository' ? this.repositoryItem(node) : this.worktreeItem(node)
  }

  getChildren(node?: Node): Node[] {
    const filter = this.filter()
    const context = this.filterContext()
    const catchingUp = filter.kind === 'catch-up'
    if (!node) {
      const repositories = this.store.current.repositories.filter((repository) =>
        showsRepository(filter, repository, context)
      )
      return (catchingUp ? [...repositories].sort(compareRepositoriesByLastTouched) : repositories).map(
        (repository) => ({ kind: 'repository', repository })
      )
    }
    if (node.kind === 'repository') {
      const { repository } = node
      return repository.worktrees
        .filter((worktree) =>
          passesFilter(filter, worktree, this.pullRequestFor(repository, worktree), context)
        )
        .sort(catchingUp ? compareByLastTouched : compareWorktrees)
        .map((worktree) => ({ kind: 'worktree', repository, worktree }))
    }
    if (node.kind === 'worktree') {
      const job = this.nextActions.get(node.worktree.absolutePath)
      if (job?.kind !== 'ready') {
        return []
      }
      const actions: Node[] = job.actions.map((action, index) => ({
        kind: 'nextAction',
        repository: node.repository,
        worktree: node.worktree,
        sessionId: job.sessionId,
        action,
        recommended: index === 0
      }))
      return [...actions, { kind: 'dismissNextActions', repository: node.repository, worktree: node.worktree }]
    }
    return []
  }

  /** The pull request a row shows: live once polled, else the worktree's last known. */
  pullRequestFor(repository: Repository, worktree: Worktree): PullRequest | undefined {
    if (worktree.isMain) {
      return undefined
    }
    return displayedPullRequest(
      this.pullRequests.find(repository.name, worktree.branch),
      worktree.lastKnownPullRequest,
      this.pullRequests.current
    )
  }

  /**
   * Builds the hover tooltip. VS Code only calls this when `tooltip` was left
   * undefined, and only once per TreeItem — so titles refresh on the next scan,
   * while the session picker reads them live.
   */
  async resolveTreeItem(
    item: vscode.TreeItem,
    node: Node
  ): Promise<vscode.TreeItem> {
    if (node.kind !== 'worktree') {
      return item
    }
    const { worktree } = node

    const tooltip = new vscode.MarkdownString()
    tooltip.appendMarkdown(`**${worktreeLabel(worktree)}**\n\n`)
    tooltip.appendMarkdown(`\`${tildify(worktree.absolutePath, this.home)}\`\n\n`)
    tooltip.appendMarkdown(
      worktree.isMain ? '_Main checkout_' : `_Worktree of ${node.repository.name}_`
    )

    const pullRequest = this.pullRequestFor(node.repository, worktree)
    if (pullRequest) {
      tooltip.appendMarkdown(`\n\n**Pull request**\n\n`)
      tooltip.appendMarkdown(`[#${pullRequest.number} ${pullRequest.title}](${pullRequest.url})  \n`)
      const facts = [
        pullRequest.state,
        pullRequest.checks && `checks ${pullRequest.checks}`,
        pullRequest.review?.replace('-', ' ')
      ].filter(Boolean)
      tooltip.appendMarkdown(`${facts.join(' · ')}\n`)
      if (isFinished(pullRequest)) {
        tooltip.appendMarkdown(`\n_Nothing left to push — this worktree can probably go._\n`)
      }
      const bots = botThreadsOf(pullRequest, this.extraBotLogins())
      if (bots.count > 0 && !isFinished(pullRequest)) {
        tooltip.appendMarkdown(`\n**Unresolved bot comments**\n\n`)
        for (const [login, count] of bots.byLogin) {
          tooltip.appendMarkdown(`- ${login}: ${count}\n`)
        }
      }
    }

    const branchBuilds = worktree.isMain
      ? undefined
      : this.builds.find(node.repository.name, worktree.branch)
    if (branchBuilds) {
      tooltip.appendMarkdown(`\n\n**TeamCity**\n\n`)
      // Worst first, so a failure is the first thing read.
      for (const build of branchBuilds.builds.slice(0, 6)) {
        const mark = build.status === 'success' ? '✓' : build.status === 'failure' ? '✗' : '•'
        tooltip.appendMarkdown(`- ${mark} [${buildTypeLabel(build)}](${build.webUrl}) — ${build.status}\n`)
      }
      if (branchBuilds.builds.length > 6) {
        tooltip.appendMarkdown(`- …and ${branchBuilds.builds.length - 6} more\n`)
      }
    }

    // Computed on hover, so the elapsed time here is accurate when read.
    const activity = this.activityFor(worktree)
    if (activity) {
      const when = new Date(activity.at)
      tooltip.appendMarkdown(`\n\n**Activity**\n\n`)
      tooltip.appendMarkdown(
        `${activity.label} — ${when.toLocaleTimeString()} (${describeAge(Date.now() - activity.at)})\n`
      )
    }

    const sessions = worktree.claudeSessions
    if (sessions.length > 0) {
      const titles = await this.titles.titles(sessions.map((session) => session.id))
      const heading = sessions.length === 1 ? 'Claude session' : `${sessions.length} Claude sessions`
      tooltip.appendMarkdown(`\n\n**${heading}**\n\n`)

      for (const session of sessions.slice(0, 5)) {
        const title = titles.get(session.id)
        const when = session.at ? ` — ${session.at}` : ''
        tooltip.appendMarkdown(
          title
            ? `- **${title}**  \n  \`${session.id}\`${when}\n`
            : `- \`${session.id}\`${when}\n`
        )
      }
      if (sessions.length > 5) {
        tooltip.appendMarkdown(`- …and ${sessions.length - 5} more\n`)
      }
    }

    item.tooltip = tooltip
    return item
  }

  /**
   * A command running in this worktree shows here, whichever session runs it.
   * Otherwise the most recent session's activity, except that its command
   * running in some other worktree is that worktree's news, not this one's.
   */
  private activityFor(worktree: Worktree): Activity | undefined {
    const here = this.activities.findInDirectory(worktree.absolutePath)
    if (here) {
      return here
    }
    const latest = worktree.claudeSessions[0]
    const own = latest ? this.activities.find(latest.id) : undefined
    if (own?.directory && !isWithin(own.directory, worktree.absolutePath)) {
      return { ...own, label: 'working' }
    }
    return own
  }

  getParent(node: Node): Node | undefined {
    if (node.kind === 'nextAction' || node.kind === 'dismissNextActions') {
      return { kind: 'worktree', repository: node.repository, worktree: node.worktree }
    }
    return node.kind === 'worktree' ? { kind: 'repository', repository: node.repository } : undefined
  }

  /** One suggested action under its worktree; the send button types it into the session. */
  private nextActionItem(node: Extract<Node, { kind: 'nextAction' }>): vscode.TreeItem {
    const item = new vscode.TreeItem(node.action.label, vscode.TreeItemCollapsibleState.None)
    item.id = `${node.worktree.absolutePath}#next:${node.action.label}`
    item.description = node.action.why
    item.iconPath = node.action.instruction
      ? new vscode.ThemeIcon(node.recommended ? 'star-full' : 'circle-small', new vscode.ThemeColor('charts.yellow'))
      : new vscode.ThemeIcon('person', new vscode.ThemeColor('charts.yellow'))
    const tooltip = new vscode.MarkdownString()
    if (node.action.why) {
      tooltip.appendMarkdown(`${node.action.why}\n\n`)
    }
    if (node.action.instruction) {
      tooltip.appendMarkdown('**Types into the session:**\n\n')
      tooltip.appendText(node.action.instruction)
    } else {
      tooltip.appendMarkdown('_For you to do; nothing to type into the session._')
    }
    item.tooltip = tooltip
    // `.promptable` is what shows the send button: an action for you alone has nothing to send.
    item.contextValue = node.action.instruction ? 'worktreeWatcher.nextAction.promptable' : 'worktreeWatcher.nextAction'
    return item
  }

  private repositoryItem(node: Extract<Node, { kind: 'repository' }>): vscode.TreeItem {
    const item = new vscode.TreeItem(
      node.repository.name,
      vscode.TreeItemCollapsibleState.Expanded
    )
    item.id = node.repository.worktreesPath
    item.description = repositoryDescription(node.repository, this.diskUsage.sizeOf(node.repository.worktreesPath))
    item.iconPath = new vscode.ThemeIcon('repo')
    item.contextValue = 'worktreeWatcher.repository'
    item.resourceUri = vscode.Uri.file(node.repository.worktreesPath)
    item.tooltip = new vscode.MarkdownString(
      `**${node.repository.name}**\n\n\`${tildify(node.repository.worktreesPath, this.home)}\``
    )
    return item
  }

  private worktreeItem(node: Extract<Node, { kind: 'worktree' }>): vscode.TreeItem {
    const { worktree } = node
    const latest = worktree.claudeSessions[0]
    const item = new vscode.TreeItem(
      labelWithSession(
        worktreeLabel(worktree),
        latest && this.sessionTitles.get(latest.id),
        this.sessionTitleLength()
      ),
      vscode.TreeItemCollapsibleState.None
    )
    item.id = worktree.absolutePath
    const nextActions = this.nextActions.get(worktree.absolutePath)
    if (nextActions?.kind === 'ready') {
      item.collapsibleState = vscode.TreeItemCollapsibleState.Expanded
    }
    const pullRequest = this.pullRequestFor(node.repository, worktree)
    // The activity word alone, with no elapsed time: nothing re-renders on a
    // timer, so a duration here would freeze and start lying.
    const activity = this.activityFor(worktree)
    const branchBuilds = worktree.isMain
      ? undefined
      : this.builds.find(node.repository.name, worktree.branch)
    item.description = [
      worktreeDescription(worktree, this.home),
      pullRequest && pullRequestSummary(pullRequest),
      pullRequest && reviewSummary(pullRequest),
      pullRequest && botThreadsSummary(pullRequest, this.extraBotLogins()),
      branchBuilds && buildSummary(branchBuilds),
      activity?.label,
      nextActionsSummary(nextActions),
      worktree.lastTouchedAt !== undefined && describeWhen(worktree.lastTouchedAt, Date.now())
    ]
      .filter(Boolean)
      .join('  ·  ')
    item.resourceUri = rowUri(worktree.absolutePath)
    item.iconPath = new vscode.ThemeIcon(
      worktree.isMain ? 'home' : worktree.branch ? 'git-branch' : 'git-commit',
      worktree.claudeSessions.length > 0 ? new vscode.ThemeColor('charts.purple') : undefined
    )
    // The `.claude` suffix is what reveals the resume action in the context menu.
    const base = worktree.isMain ? 'worktreeWatcher.mainCheckout' : 'worktreeWatcher.worktree'
    const claude = worktree.claudeSessions.length > 0 ? `${base}.claude` : base
    // `.pr.draft` and `.pr.open` choose which way the readiness toggle points.
    const withPr = pullRequest ? `${claude}.pr.${pullRequest.state}` : claude
    const withBuild = branchBuilds ? `${withPr}.build` : withPr
    // `.bots` reveals Address Bot Comments; only on a draft, which is the one
    // state draft-to-ready works on.
    const addressable =
      pullRequest?.state === 'draft' && botThreadsSummary(pullRequest, this.extraBotLogins())
    const withBots = addressable ? `${withBuild}.bots` : withBuild
    // `.next-running` and `.next-ready` swap the next-action button for a
    // spinner, or for dismissing the actions listed under the row.
    item.contextValue =
      nextActions?.kind === 'running' || nextActions?.kind === 'ready' ? `${withBots}.next-${nextActions.kind}` : withBots

    // Left undefined so VS Code calls resolveTreeItem on hover: session titles
    // need an async read, and this keeps it off the render path entirely.
    return item
  }
}

function dismissNextActionsItem(node: Extract<Node, { kind: 'dismissNextActions' }>): vscode.TreeItem {
  const item = new vscode.TreeItem('Dismiss all', vscode.TreeItemCollapsibleState.None)
  item.id = `${node.worktree.absolutePath}#next:dismiss`
  item.iconPath = new vscode.ThemeIcon('close')
  item.tooltip = 'Clear these suggestions without sending any'
  item.command = {
    command: 'worktreeWatcher.dismissNextActions',
    title: 'Dismiss Next Actions',
    arguments: [{ kind: 'worktree', repository: node.repository, worktree: node.worktree }]
  }
  return item
}

function nextActionsSummary(job: NextActionsJob | undefined): string | undefined {
  if (job?.kind === 'running') {
    return 'working out next…'
  }
  if (job?.kind === 'ready') {
    return job.actions.length === 1 ? '1 next action' : `${job.actions.length} next actions`
  }
  return undefined
}

function isWithin(directory: string, root: string): boolean {
  return directory === root || directory.startsWith(`${root}/`)
}

function describeAge(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 90) {
    return `${seconds}s ago`
  }
  const minutes = Math.round(seconds / 60)
  return minutes < 90 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`
}

function sameEntries(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value)
}
