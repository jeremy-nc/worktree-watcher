import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { ActivityStore } from './application/activityStore'
import { PullRequestStore } from './application/pullRequestStore'
import { ReviewRequestStore } from './application/reviewRequestStore'
import { WorktreeStore } from './application/worktreeStore'
import { ClaudeSession, Repository, Worktree, WORKTREES_SUFFIX } from './domain/model'
import { addressBotCommentsPrompt, botThreadsOf, BranchRef, PullRequest } from './domain/pullRequest'
import { BranchState } from './domain/nextActions'
import { NextActionJobs } from './application/nextActionJobs'
import { PullRequestSidecars } from './application/pullRequestSidecars'
import { SessionSummaries } from './application/sessionSummaries'
import { focusOn, summaryFooter, SummaryRecord } from './domain/sessionDigest'
import { groupByDay, recentWorktrees, RecentWorktree, whereDescription, whereDetail } from './domain/whereWasI'
import { ClaudePrintRunner } from './infrastructure/claudePrintRunner'
import { GitBranchSync } from './infrastructure/gitBranchSync'
import { DuDiskUsage } from './infrastructure/duDiskUsage'
import { DiskUsageStore } from './application/diskUsageStore'
import { GhPullRequestReadiness } from './infrastructure/ghPullRequestReadiness'
import { FocusedClaudeTab } from './infrastructure/focusedClaudeTab'
import { FocusedSessionDecorations } from './presentation/focusedSessionDecorations'
import { recordedSessionIds, worktreePathsOfSession } from './domain/focusedSession'
import { FsSummaryStore } from './infrastructure/fsSummaryStore'
import { FsPullRequestSidecarWriter } from './infrastructure/fsPullRequestSidecarWriter'
import { GhPullRequestSource } from './infrastructure/ghPullRequestSource'
import { BuildStore } from './application/buildStore'
import { GoogleIapAuthProvider, IAP_AUTH_PROVIDER_ID } from './infrastructure/iapAuthProvider'
import { TeamCityBuildSource } from './infrastructure/teamCityBuildSource'
import { TranscriptActivityReader } from './infrastructure/transcriptActivityReader'
import { TranscriptIndex } from './infrastructure/transcriptIndex'
import {
  BranchNotMergedError,
  GitWorktreeRemover,
  WorktreeDirtyError
} from './infrastructure/gitWorktreeRemover'
import { planRemoval } from './domain/removal'
import {
  CleanUpCandidate,
  CleanUpOutcome,
  candidateDescription,
  confirmCleanUp,
  selectStale,
  summariseCleanUp
} from './domain/cleanUp'
import {
  CheckoutCandidate,
  CheckoutOutcome,
  QueryOptions,
  ReviewRequest,
  authorIcon,
  botSessionPrompt,
  botSessionTooltip,
  candidateDescription as reviewRequestDescription,
  planCheckouts,
  summariseCheckouts
} from './domain/reviewRequests'
import { GhReviewRequestSource } from './infrastructure/ghReviewRequestSource'
import { FileSharedCache } from './infrastructure/fileSharedCache'
import { SharedFetch } from './application/sharedFetch'
import {
  sharedBuildSource,
  sharedFetcher,
  sharedPullRequestSource
} from './application/sharedSources'
import {
  BranchAlreadyCheckedOutError,
  GitWorktreeCreator
} from './infrastructure/gitWorktreeCreator'
import { chooseDeployTargets, deployProjectOf, describeDeploy, DeployTarget } from './domain/deploy'
import { ClaudeCodeLauncher } from './infrastructure/claudeCodeLauncher'
import { ClaudeTranscriptVerifier } from './infrastructure/claudeTranscriptVerifier'
import { PendingSessionStore } from './infrastructure/pendingSessionStore'
import { FsWorktreeScanner } from './infrastructure/fsWorktreeScanner'
import { OutputLogger } from './infrastructure/outputLogger'
import { tildify, worktreeLabel } from './domain/display'
import {
  FilterContext,
  filterDescription,
  parseFilter,
  sessionsAcross,
  SHOW_ALL,
  WorktreeFilter
} from './domain/worktreeFilter'
import { buildBelongsTo } from './domain/build'
import {
  SECTION,
  VscodeActivitySettings,
  VscodeGitHubSettings,
  VscodeTeamCitySettings,
  VscodeSettings
} from './infrastructure/vscodeSettings'
import { VscodeDirectoryWatcher } from './infrastructure/vscodeDirectoryWatcher'
import { ReviewRequestStatusBar } from './presentation/reviewRequestStatusBar'
import { Node, WorktreeTreeProvider } from './presentation/worktreeTreeProvider'

const VIEW_ID = 'worktreeWatcher.tree'

/** Both the workspace-state key and the context key the title-bar toggle reads. */
const FILTER_KEY = 'worktreeWatcher.filter'

/**
 * Composition root. The only place that knows about every layer: it constructs
 * the adapters, injects them into the store, and wires the tree to VS Code.
 */
export function activate(context: vscode.ExtensionContext): void {
  const logger = new OutputLogger()
  // One index shared by everything that resolves a session id to its transcript.
  const transcriptIndex = new TranscriptIndex(path.join(os.homedir(), '.claude', 'projects'))
  const transcripts = new ClaudeTranscriptVerifier(undefined, transcriptIndex)
  const settings = new VscodeSettings()
  const store = new WorktreeStore(
    new FsWorktreeScanner(transcripts),
    new VscodeDirectoryWatcher(),
    settings,
    logger
  )

  const launcher = new ClaudeCodeLauncher(transcripts, new PendingSessionStore(), new TranscriptActivityReader(transcriptIndex), logger)
  // A cross-window request may have been aimed at this window before it existed.
  void launcher.consumePending()

  // One cache across every window, so several windows showing the panel make
  // one set of requests between them, fetched by whichever window is in use.
  let windowFocused = vscode.window.state.focused
  const sharedCache = new FileSharedCache(logger)
  void sharedCache.prune()
  const shared = new SharedFetch(sharedCache, logger, { isFocused: () => windowFocused })

  const gitHubSettings = new VscodeGitHubSettings()
  const gitHubInterval = (): number => gitHubSettings.pollMinutes * 60_000
  const organisation = gitHubSettings.organisation
  const pullRequests = new PullRequestStore(
    sharedPullRequestSource(
      new GhPullRequestSource(organisation, () => gitHubSettings.allowedOrganisations),
      shared,
      `${organisation}:${gitHubSettings.allowedOrganisations.join(',')}`,
      gitHubInterval
    ),
    gitHubSettings,
    logger
  )

  // Each poll is mirrored into the worktrees it describes, so a session working
  // in one can read its pull request from a file instead of asking GitHub.
  const sidecars = new PullRequestSidecars(
    new FsPullRequestSidecarWriter(),
    () => settings.extraBotLogins,
    logger
  )
  store.onDidChange((state) => sidecars.setWorktrees(state.repositories))
  pullRequests.onDidChange((state) => void sidecars.record(state))

  // A hand-off note per worktree, written by a headless claude -p from a digest
  // of the session's transcript and kept beside the other per-worktree files.
  const summaryStore = new FsSummaryStore()
  const claudePrint = new ClaudePrintRunner(() => ({ model: settings.summaryModel, effort: settings.summaryEffort }), logger)
  const digestOptions = {
    windowMs: () => settings.catchUpHours * 2 * 60 * 60 * 1000,
    focus: (worktree: Worktree) =>
      focusOn(worktree, store.current.repositories, (repository, candidate) => provider.pullRequestFor(repository, candidate)),
    home: os.homedir()
  }
  const summaries = new SessionSummaries(transcripts, claudePrint, summaryStore, digestOptions)
  const nextActions = new NextActionJobs(transcripts, claudePrint, digestOptions)
  context.subscriptions.push(nextActions)

  // One search per cycle, independent of worktree count. Feeds the header text,
  // and the checkout list reads straight off it rather than searching again.
  const reviewRequests = new ReviewRequestStore(
    sharedFetcher(
      () =>
        new GhReviewRequestSource(gitHubSettings.organisation, reviewQueryOptions(settings)).fetch(),
      shared,
      () =>
        `github:reviews:${gitHubSettings.organisation}:${JSON.stringify(reviewQueryOptions(settings))}`,
      gitHubInterval
    ),
    gitHubSettings,
    logger
  )

  const remover = new GitWorktreeRemover()
  const branchSync = new GitBranchSync()
  const activities = new ActivityStore(
    new TranscriptActivityReader(transcriptIndex),
    new VscodeDirectoryWatcher(),
    new VscodeActivitySettings(),
    logger
  )

  // TeamCity sits behind Google IAP, so it needs its own sign-in. Registered as
  // an authentication provider so that lives in VS Code's Accounts menu.
  const teamCitySettings = new VscodeTeamCitySettings()
  const iap = new GoogleIapAuthProvider(context.secrets, () => ({
    clientId: teamCitySettings.iapClientId,
    clientSecret: teamCitySettings.iapClientSecret,
    audience: teamCitySettings.iapAudience || undefined
  }))
  const buildSource = new TeamCityBuildSource(
      teamCitySettings,
      async () => {
        const token = await iap.idToken()
        logger.info(`TeamCity: signed in as ${(await iap.account()) ?? '<unknown>'}`)
        return token
      },
      async () => context.secrets.get(TEAMCITY_TOKEN_KEY)
  )
  const builds = new BuildStore(
    sharedBuildSource(
      buildSource,
      shared,
      () => teamCitySettings.url,
      () => teamCitySettings.pollMinutes * 60_000
    ),
    teamCitySettings,
    logger
  )

  // How much disk each repository's worktrees take, measured in the background.
  const diskUsage = new DiskUsageStore(new DuDiskUsage(), shared, logger)
  context.subscriptions.push(diskUsage)

  // Per window: one window can watch open pull requests while another shows everything.
  let filter = parseFilter(context.workspaceState.get(FILTER_KEY))
  const filterContext = (): FilterContext => ({
    now: Date.now(),
    recentMs: settings.catchUpHours * 60 * 60 * 1000
  })
  const provider = new WorktreeTreeProvider(
    store,
    transcripts,
    pullRequests,
    activities,
    builds,
    () => settings.sessionTitleLength,
    () => filter,
    filterContext,
    () => settings.extraBotLogins,
    nextActions,
    diskUsage
  )
  diskUsage.onDidChange(() => provider.refresh())
  store.onDidChange((state) => diskUsage.setRepositories(state.repositories))
  nextActions.onDidChange(() => provider.refresh())

  // The rows of the session in the focused Claude tab get a subtle mark.
  const decorations = new FocusedSessionDecorations()
  const focusedTab = new FocusedClaudeTab(() => transcripts.titles(recordedSessionIds(store.current.repositories)))
  const highlightFocused = (): void =>
    decorations.highlight(focusedTab.current ? worktreePathsOfSession(focusedTab.current, store.current.repositories) : [])
  focusedTab.onDidChange(highlightFocused)
  store.onDidChange(() => {
    highlightFocused()
    focusedTab.sessionsChanged()
  })
  context.subscriptions.push(decorations, focusedTab, vscode.window.registerFileDecorationProvider(decorations))

  // The poller follows the scan: whatever branches exist are what it asks about.
  store.onDidChange((state) => pullRequests.setBranches(branchRefs(state.repositories)))
  // Redraw when statuses land; the tree reads them synchronously.
  pullRequests.onDidChange(() => provider.refresh())
  store.onDidChange((state) => activities.setSessions(sessionRefs(state.repositories)))
  store.onDidChange((state) => builds.setBranches(branchRefs(state.repositories)))
  builds.onDidChange(() => provider.refresh())
  activities.onDidChange(() => {
    provider.refresh()
    // Activity means the transcript moved, which is when a title appears or is
    // renamed; re-reading on every PR poll instead would be wasted work.
    void provider.refreshTitles()
  })
  const tree = vscode.window.createTreeView<Node>(VIEW_ID, { treeDataProvider: provider })

  const applyFilter = (next: WorktreeFilter): void => {
    filter = next
    void context.workspaceState.update(FILTER_KEY, next)
    // The title-bar icon fills in while any filter is on; the kind is all it needs.
    void vscode.commands.executeCommand('setContext', FILTER_KEY, next.kind)
    tree.description = filterDescription(next, filterContext())
    provider.refresh()
  }
  applyFilter(filter)

  const chooseFilter = async (): Promise<void> => {
    const next = await pickFilter(filter, {
      sessions: () => sessionsAcross(store.current.repositories),
      titles: (ids) => transcripts.titles(ids)
    })
    if (next) {
      applyFilter(next)
    }
  }

  const branchState = async (node: Extract<Node, { kind: 'worktree' }>): Promise<BranchState> => {
    const { branch, absolutePath } = node.worktree
    const [status, sync] = await Promise.all([
      remover.status(absolutePath).catch(() => undefined),
      branch ? branchSync.sync(absolutePath, branch).catch(() => undefined) : undefined
    ])
    const pullRequest = provider.pullRequestFor(node.repository, node.worktree)
    return {
      dirtyFiles: status?.dirtyFiles,
      sync,
      ...(pullRequest && {
        pullRequest: {
          number: pullRequest.number,
          state: pullRequest.state,
          checks: pullRequest.checks,
          review: pullRequest.review,
          botThreads: botThreadsOf(pullRequest, settings.extraBotLogins).count
        }
      }),
      build: builds.find(node.repository.name, node.worktree.branch)?.status
    }
  }

  const readiness = new GhPullRequestReadiness()
  const changeReadiness = async (
    pullRequest: PullRequest,
    state: 'open' | 'draft',
    done: string,
    change: () => Promise<void>
  ): Promise<void> => {
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Updating pull request…' }, change)
      void vscode.window.setStatusBarMessage(done, 4000)
      pullRequests.confirmState(pullRequest.repository, pullRequest.branch, state)
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not update the pull request: ${describeError(error)}`)
    }
  }

  const openLatestSession = async (node: Node): Promise<void> => {
    const session = await chooseSession(node, 'Open which Claude session?', transcripts)
    if (session && node.kind === 'worktree') {
      await launcher.open(session.id, node.worktree.absolutePath)
    }
  }
  const summaryDeps = (node: Extract<Node, { kind: 'worktree' }>): Parameters<typeof showSummary>[2] => ({
    summaries,
    title: async () => {
      const latest = node.worktree.claudeSessions[0]
      return (latest && (await transcripts.title(latest.id))) ?? worktreeLabel(node.worktree)
    },
    pullRequest: () => provider.pullRequestFor(node.repository, node.worktree),
    openSession: () => openLatestSession(node)
  })

  // Scan and watch only while the view is on screen.
  let active = tree.visible ? activateAll() : undefined
  tree.onDidChangeVisibility(() => {
    active?.dispose()
    active = tree.visible ? activateAll() : undefined
    syncFocusedPolling()
  })

  function activateAll(): vscode.Disposable {
    const running = [
      store.activate(),
      activities.activate(),
      builds.activate(),
      reviewRequests.activate(),
      diskUsage.activate()
    ]
    return new vscode.Disposable(() => running.forEach((item) => item.dispose()))
  }

  // Pull requests keep polling while this window is in use, panel or not: a
  // session waiting on its worktree's pull-request.json wakes only when a poll
  // writes it. The poll needs the branch list, and only a scan produces one, so
  // the scan runs on the same terms; it is a few milliseconds and a handful of
  // non-recursive watchers. The shared cache keeps the requests to one per
  // interval across windows, and nothing polls while VS Code is in the background.
  let focusedPolling: vscode.Disposable | undefined
  function syncFocusedPolling(): void {
    const wanted = tree.visible || windowFocused
    if (wanted && !focusedPolling) {
      const running = [store.activate(), pullRequests.activate()]
      focusedPolling = new vscode.Disposable(() => running.forEach((item) => item.dispose()))
    } else if (!wanted && focusedPolling) {
      focusedPolling.dispose()
      focusedPolling = undefined
    }
  }
  syncFocusedPolling()

  store.onDidChange((state) => {
    tree.message = state.status === 'error' ? `Scan failed: ${state.error}` : undefined
  })

  // Asking again costs nothing when the cache is fresh, so every trigger below
  // simply re-polls and lets the shared rules decide whether that means the
  // network.
  const refreshRemote = (): void => {
    pullRequests.refresh()
    builds.refresh()
    reviewRequests.refresh()
  }
  context.subscriptions.push(
    // Gaining focus makes this the window allowed to fetch, so anything that
    // went stale while it sat in the background is refreshed straight away.
    vscode.window.onDidChangeWindowState((state) => {
      const gained = state.focused && !windowFocused
      windowFocused = state.focused
      syncFocusedPolling()
      if (gained) {
        refreshRemote()
      }
    }),
    // Another window published something: repaint from it now, rather than on
    // this window's next tick.
    sharedCache.onPeerWrite(refreshRemote)
  )

  context.subscriptions.push(
    tree,
    store,
    logger,
    // Same command as the title-bar button, so either route opens the list.
    new ReviewRequestStatusBar(reviewRequests, 'worktreeWatcher.checkOutReviewRequests'),
    new vscode.Disposable(() => active?.dispose()),
    new vscode.Disposable(() => focusedPolling?.dispose()),
    pullRequests,
    activities,
    builds,
    reviewRequests,
    iap,
    vscode.authentication.registerAuthenticationProvider(
      IAP_AUTH_PROVIDER_ID,
      'TeamCity (Google IAP)',
      iap
    ),
    vscode.commands.registerCommand('worktreeWatcher.connectTeamCity', async () => {
      await connectTeamCity(context, teamCitySettings.url, () => buildSource.verify())
      builds.refresh()
    }),
    vscode.commands.registerCommand('worktreeWatcher.triggerDeploy', async (node?: Node) => {
      if (node?.kind !== 'worktree' || !node.worktree.branch) {
        return
      }
      const repositoryName = node.repository.name
      await triggerDeploy(node.worktree.branch, {
        // This branch's own builds are the cheapest source of the project.
        knownBuilds: builds.find(repositoryName, node.worktree.branch)?.builds,
        // Otherwise ask TeamCity about a branch that certainly has built: the
        // repository's main checkout. Its builds carry the same project.
        discoverProject: async () => {
          const mainBranch = node.repository.worktrees.find((w) => w.isMain)?.branch
          if (!mainBranch) {
            return undefined
          }
          const found = await buildSource.buildsForBranch(mainBranch)
          return deployProjectOf(found.filter((b) => buildBelongsTo(b, repositoryName)))
        },
        buildTypesIn: (projectId) => buildSource.buildTypesIn(projectId),
        trigger: (buildTypeId, branch) => buildSource.trigger(buildTypeId, branch),
        preference: teamCitySettings.deployBuildTypeNames,
        environment: teamCitySettings.deployEnvironment,
        onTriggered: () => builds.refresh(),
        logger
      })
    }),
    vscode.commands.registerCommand('worktreeWatcher.openBuild', (node?: Node) => {
      if (node?.kind !== 'worktree') {
        return
      }
      const found = builds.find(node.repository.name, node.worktree.branch)
      if (found?.builds[0]?.webUrl) {
        void vscode.env.openExternal(vscode.Uri.parse(found.builds[0].webUrl))
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.catchUp', () => applyFilter({ kind: 'catch-up' })),
    vscode.commands.registerCommand('worktreeWatcher.catchUpOff', () => applyFilter(SHOW_ALL)),
    vscode.commands.registerCommand('worktreeWatcher.chooseFilter', chooseFilter),
    vscode.commands.registerCommand('worktreeWatcher.chooseFilterActive', chooseFilter),
    vscode.commands.registerCommand('worktreeWatcher.showSessionWorktrees', async (node?: Node) => {
      const session = await chooseSession(node, 'Show the worktrees of which session?', transcripts)
      if (session) {
        applyFilter({ kind: 'session', sessionId: session.id, title: await transcripts.title(session.id) })
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.refresh', () => {
      store.refresh()
      pullRequests.refresh()
      builds.refresh()
    }),
    vscode.commands.registerCommand('worktreeWatcher.markReadyForReview', async (node?: Node) => {
      const pullRequest = node?.kind === 'worktree' ? provider.pullRequestFor(node.repository, node.worktree) : undefined
      if (!pullRequest || pullRequest.state !== 'draft') {
        return
      }
      // Reviewers are notified the moment it is ready, which cannot be taken back.
      const choice = await vscode.window.showWarningMessage(
        `Mark #${pullRequest.number} ready for review?`,
        { modal: true, detail: `${pullRequest.title}\n\nIts reviewers will be notified.` },
        'Mark Ready'
      )
      if (choice === 'Mark Ready') {
        await changeReadiness(pullRequest, 'open', `#${pullRequest.number} is ready for review`, () => readiness.markReady(pullRequest.url))
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.convertToDraft', async (node?: Node) => {
      const pullRequest = node?.kind === 'worktree' ? provider.pullRequestFor(node.repository, node.worktree) : undefined
      if (pullRequest?.state === 'open') {
        await changeReadiness(pullRequest, 'draft', `#${pullRequest.number} is a draft again`, () => readiness.convertToDraft(pullRequest.url))
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.openPullRequest', (node?: Node) => {
      if (node?.kind !== 'worktree') {
        return
      }
      const pullRequest = pullRequests.find(node.repository.name, node.worktree.branch)
      if (pullRequest) {
        void vscode.env.openExternal(vscode.Uri.parse(pullRequest.url))
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.reveal', () =>
      vscode.commands.executeCommand(`${VIEW_ID}.focus`)
    ),
    vscode.commands.registerCommand('worktreeWatcher.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', SECTION)
    ),
    vscode.commands.registerCommand('worktreeWatcher.openInNewWindow', (node?: Node) =>
      withPath(node, (uri) =>
        vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true })
      )
    ),
    vscode.commands.registerCommand('worktreeWatcher.addToWorkspace', (node?: Node) =>
      withPath(node, (uri) => {
        vscode.workspace.updateWorkspaceFolders(
          vscode.workspace.workspaceFolders?.length ?? 0,
          0,
          { uri }
        )
      })
    ),
    vscode.commands.registerCommand('worktreeWatcher.revealInFinder', (node?: Node) =>
      withPath(node, (uri) => vscode.commands.executeCommand('revealFileInOS', uri))
    ),
    vscode.commands.registerCommand('worktreeWatcher.copyPath', (node?: Node) =>
      withPath(node, (uri) => vscode.env.clipboard.writeText(uri.fsPath))
    ),
    vscode.commands.registerCommand('worktreeWatcher.openClaudeSession', async (node?: Node) => {
      const session = await chooseSession(node, 'Open which Claude session?', transcripts)
      if (session && node?.kind === 'worktree') {
        await launcher.open(session.id, node.worktree.absolutePath)
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.summariseSession', async (node?: Node) => {
      if (node?.kind === 'worktree') {
        await showSummary(node, false, summaryDeps(node))
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.suggestNextActions', async (node?: Node) => {
      if (node?.kind !== 'worktree') {
        return
      }
      const job = await nextActions.ask(node.worktree, () => branchState(node))
      if (job?.kind === 'failed') {
        nextActions.clear(node.worktree.absolutePath)
        void vscode.window.showWarningMessage(`Could not work out next actions for ${worktreeLabel(node.worktree)}: ${job.message}`)
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.nextActionsRunning', () => undefined),
    vscode.commands.registerCommand('worktreeWatcher.sendNextAction', async (node?: Node) => {
      if (node?.kind !== 'nextAction' || !node.action.instruction) {
        return
      }
      // The answer is spent once the session acts on one of it.
      nextActions.clear(node.worktree.absolutePath)
      await launcher.open(node.sessionId, node.worktree.absolutePath, node.action.instruction)
    }),
    vscode.commands.registerCommand('worktreeWatcher.copyNextAction', async (node?: Node) => {
      if (node?.kind === 'nextAction' && node.action.instruction) {
        await vscode.env.clipboard.writeText(node.action.instruction)
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.dismissNextActions', (node?: Node) => {
      if (node?.kind === 'worktree') {
        nextActions.clear(node.worktree.absolutePath)
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.whereWasI', () =>
      whereWasI({
        recent: () =>
          recentWorktrees(store.current.repositories, {
            now: Date.now(),
            windowMs: settings.whereWasIDays * 24 * 60 * 60 * 1000
          }),
        titles: (ids) => transcripts.titles(ids),
        summary: (item) => (item.worktree.metadataPath ? summaryStore.read(item.worktree.metadataPath) : Promise.resolve(undefined)),
        summarise: (item) => summaries.summarise(item.worktree),
        pullRequest: (item) => provider.pullRequestFor(item.repository, item.worktree),
        extraBotLogins: () => settings.extraBotLogins,
        openSession: (item) => openLatestSession({ kind: 'worktree', ...item }),
        showSummary: (item) => {
          const node: Node = { kind: 'worktree', repository: item.repository, worktree: item.worktree }
          return showSummary(node, false, summaryDeps(node))
        }
      })
    ),
    vscode.commands.registerCommand('worktreeWatcher.addressBotComments', async (node?: Node) => {
      if (node?.kind !== 'worktree') {
        return
      }
      const pullRequest = provider.pullRequestFor(node.repository, node.worktree)
      if (!pullRequest) {
        return
      }
      // The session that wrote the code gets the prompt typed in; a worktree
      // with no session gets a new one seeded the same way. Enter is yours.
      const prompt = addressBotCommentsPrompt(pullRequest, settings.addressPrompt)
      if (node.worktree.claudeSessions.length === 0) {
        await launcher.start(prompt, node.worktree.absolutePath)
        return
      }
      const session = await chooseSession(node, 'Address them in which Claude session?', transcripts)
      if (session) {
        await launcher.open(session.id, node.worktree.absolutePath, prompt)
      }
    }),
    vscode.commands.registerCommand('worktreeWatcher.removeWorktree', async (node?: Node) => {
      if (node?.kind !== 'worktree' || node.worktree.isMain) {
        return
      }
      await removeWorktree(node, {
        remover,
        pullRequest: pullRequests.find(node.repository.name, node.worktree.branch),
        logger,
        onRemoved: () => store.refresh()
      })
    }),
    vscode.commands.registerCommand('worktreeWatcher.checkOutReviewRequests', async () => {
      await checkOutReviewRequests({
        // Reuses the polled result, so the list opens instantly instead of
        // repeating a search the store has already run.
        source: reviewRequests,
        creator: new GitWorktreeCreator(),
        rootPath: settings.rootPath,
        organisation: gitHubSettings.organisation,
        botWorkspace: settings.botWorkspace,
        sessionPrompt: settings.sessionPrompt,
        transcripts,
        launcher,
        logger,
        onCreated: () => {
          store.refresh()
          // One fewer waiting on you, so the badge should say so now.
          reviewRequests.refresh()
        }
      })
    }),
    vscode.commands.registerCommand('worktreeWatcher.cleanUpWorktrees', async (node?: Node) => {
      if (node?.kind !== 'repository') {
        return
      }
      await cleanUpWorktrees(node.repository, {
        remover,
        staleDays: settings.staleDays,
        pullRequest: (branch) => pullRequests.find(node.repository.name, branch),
        logger,
        onRemoved: () => store.refresh()
      })
    }),
    vscode.commands.registerCommand('worktreeWatcher.copySessionId', async (node?: Node) => {
      const session = await chooseSession(node, 'Copy which session id?', transcripts)
      if (session) {
        await vscode.env.clipboard.writeText(session.id)
      }
    })
  )
}

/**
 * The filter pick: the two fixed choices, then every session found in the tree.
 *
 * Sessions are a second list because there can be many, and because their
 * titles are read from transcripts at pick time, so a session renamed in Claude
 * Code shows its new name without waiting for a rescan.
 */
async function pickFilter(
  current: WorktreeFilter,
  deps: {
    sessions: () => ReturnType<typeof sessionsAcross>
    titles: (ids: readonly string[]) => Promise<Map<string, string>>
  }
): Promise<WorktreeFilter | undefined> {
  const mark = (kind: WorktreeFilter['kind']): string | undefined =>
    current.kind === kind ? 'current' : undefined
  const choice = await vscode.window.showQuickPick(
    [
      { label: '$(list-flat) All worktrees', description: mark('all'), filterKind: 'all' as const },
      { label: '$(git-pull-request) Open pull requests', description: mark('open-pull-requests'), filterKind: 'open-pull-requests' as const },
      {
        label: '$(history) Catch up',
        description: mark('catch-up'),
        detail: 'Worktrees touched recently, newest first, main checkouts hidden',
        filterKind: 'catch-up' as const
      },
      {
        label: '$(comment-discussion) Session…',
        description: current.kind === 'session' ? filterDescription(current) : undefined,
        detail: 'Only the worktrees one Claude session started in or created, across repositories',
        filterKind: 'session' as const
      }
    ],
    { title: 'Filter worktrees', placeHolder: 'What to show' }
  )
  if (!choice) {
    return undefined
  }
  if (choice.filterKind !== 'session') {
    return choice.filterKind === 'all' ? SHOW_ALL : { kind: choice.filterKind }
  }

  const sessions = deps.sessions()
  if (sessions.length === 0) {
    void vscode.window.showInformationMessage('No worktree has recorded a Claude session yet.')
    return undefined
  }
  const titles = await deps.titles(sessions.map((session) => session.id))
  const picked = await vscode.window.showQuickPick(
    sessions.map((session) => ({
      label: titles.get(session.id) ?? session.id,
      description: `${session.worktrees} ${session.worktrees === 1 ? 'worktree' : 'worktrees'}`,
      detail: [session.id, session.at].filter(Boolean).join('  ·  '),
      session
    })),
    { title: 'Show the worktrees of which session?', matchOnDetail: true, matchOnDescription: true }
  )
  if (!picked) {
    return undefined
  }
  return { kind: 'session', sessionId: picked.session.id, title: titles.get(picked.session.id) }
}

interface WhereWasIDeps {
  recent: () => RecentWorktree[]
  titles: (ids: readonly string[]) => Promise<Map<string, string>>
  summary: (item: RecentWorktree) => Promise<SummaryRecord | undefined>
  summarise: (item: RecentWorktree) => Promise<unknown>
  pullRequest: (item: RecentWorktree) => PullRequest | undefined
  extraBotLogins: () => readonly string[]
  openSession: (item: RecentWorktree) => Promise<void>
  showSummary: (item: RecentWorktree) => Promise<void>
}

type WhereItem = vscode.QuickPickItem & { item?: RecentWorktree }

const SUMMARISE_ALL: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('book'), tooltip: 'Summarise the sessions that have no note yet' }
const SHOW_NOTE: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('book'), tooltip: 'Show the note' }

/**
 * The morning list: sessions touched in the last days, newest first and split
 * by day, each with its note's opening line or the facts the panel has.
 * Enter opens the session; the row's book shows the note; the title's book
 * writes the notes that are missing, with progress, and redraws.
 */
async function whereWasI(deps: WhereWasIDeps): Promise<void> {
  const recent = deps.recent()
  if (recent.length === 0) {
    void vscode.window.showInformationMessage('No Claude session has touched a worktree recently.')
    return
  }
  const titles = await deps.titles(recent.map((item) => item.worktree.claudeSessions[0].id))

  const pick = vscode.window.createQuickPick<WhereItem>()
  pick.title = 'Where was I'
  pick.placeholder = 'Open a session, or show its note'
  pick.matchOnDescription = true
  pick.matchOnDetail = true
  pick.buttons = [SUMMARISE_ALL]

  const redraw = async (): Promise<void> => {
    const now = Date.now()
    const summaries = await Promise.all(recent.map((item) => deps.summary(item)))
    const items: WhereItem[] = []
    for (const group of groupByDay(recent, now)) {
      items.push({ label: group.label, kind: vscode.QuickPickItemKind.Separator })
      for (const item of group.items) {
        const pullRequest = deps.pullRequest(item)
        items.push({
          label: titles.get(item.worktree.claudeSessions[0].id) ?? worktreeLabel(item.worktree),
          description: whereDescription(item, pullRequest),
          detail: whereDetail(item, pullRequest, summaries[recent.indexOf(item)], deps.extraBotLogins()),
          buttons: [SHOW_NOTE],
          item
        })
      }
    }
    pick.items = items
  }

  const summariseMissing = async (): Promise<void> => {
    const missing: RecentWorktree[] = []
    for (const item of recent) {
      const summary = await deps.summary(item)
      if (summary?.sessionId !== item.worktree.claudeSessions[0].id) {
        missing.push(item)
      }
    }
    if (missing.length === 0) {
      void vscode.window.showInformationMessage('Every recent session already has a note.')
      return
    }
    pick.busy = true
    const failures: string[] = []
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Summarising sessions', cancellable: true },
      async (progress, token) => {
        for (const [index, item] of missing.entries()) {
          if (token.isCancellationRequested) {
            return
          }
          progress.report({ message: `${index + 1} of ${missing.length}: ${worktreeLabel(item.worktree)}`, increment: 100 / missing.length })
          try {
            await deps.summarise(item)
          } catch (error) {
            failures.push(`${worktreeLabel(item.worktree)}: ${describeError(error)}`)
          }
          await redraw()
        }
      }
    )
    pick.busy = false
    if (failures.length > 0) {
      void vscode.window.showWarningMessage(`Could not summarise ${failures.length === 1 ? failures[0] : `${failures.length} sessions`}.`)
    }
  }

  await new Promise<void>((resolve) => {
    pick.onDidTriggerButton(() => void summariseMissing())
    pick.onDidTriggerItemButton((event) => {
      if (event.item.item) {
        pick.hide()
        void deps.showSummary(event.item.item)
      }
    })
    pick.onDidAccept(() => {
      const chosen = pick.selectedItems[0]?.item
      pick.hide()
      if (chosen) {
        void deps.openSession(chosen)
      }
    })
    pick.onDidHide(() => {
      pick.dispose()
      resolve()
    })
    void redraw().then(() => pick.show())
  })
}

/**
 * Summarises the worktree's latest session and shows the note in a dialog,
 * with the two things you do next from it. Refresh ignores the cache.
 */
async function showSummary(
  node: Extract<Node, { kind: 'worktree' }>,
  force: boolean,
  deps: {
    summaries: SessionSummaries
    title: () => Promise<string>
    pullRequest: () => PullRequest | undefined
    openSession: () => Promise<void>
  }
): Promise<void> {
  const label = worktreeLabel(node.worktree)
  let outcome
  try {
    outcome = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Summarising ${label}…` },
      () => deps.summaries.summarise(node.worktree, force)
    )
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not summarise ${label}: ${describeError(error)}`)
    return
  }
  if (outcome.kind === 'no-session') {
    void vscode.window.showInformationMessage(`${label} has no Claude session recorded.`)
    return
  }
  if (outcome.kind === 'no-transcript') {
    void vscode.window.showInformationMessage(`The transcript for ${label}'s session could not be found.`)
    return
  }

  const pullRequest = deps.pullRequest()
  const actions = ['Open Session', ...(pullRequest ? ['Open Pull Request'] : []), 'Refresh']
  const choice = await vscode.window.showInformationMessage(
    await deps.title(),
    { modal: true, detail: `${outcome.record.summary}\n\n${summaryFooter(outcome.record, Date.now())}${outcome.kind === 'cached' ? ' · unchanged since' : ''}` },
    ...actions
  )
  if (choice === 'Open Session') {
    await deps.openSession()
  } else if (choice === 'Open Pull Request' && pullRequest) {
    void vscode.env.openExternal(vscode.Uri.parse(pullRequest.url))
  } else if (choice === 'Refresh') {
    await showSummary(node, true, deps)
  }
}

/**
 * Single session resolves immediately; several prompt, newest first.
 *
 * Titles are read at pick time rather than during the scan, so a session renamed
 * in Claude Code's sidebar shows its new name without waiting for a rescan.
 */
async function chooseSession(
  node: Node | undefined,
  placeHolder: string,
  transcripts: ClaudeTranscriptVerifier
): Promise<ClaudeSession | undefined> {
  if (node?.kind !== 'worktree') {
    return undefined
  }
  const sessions = node.worktree.claudeSessions
  if (sessions.length <= 1) {
    return sessions[0]
  }

  const titles = await transcripts.titles(sessions.map((session) => session.id))

  const picked = await vscode.window.showQuickPick(
    sessions.map((session, index) => ({
      label: titles.get(session.id) ?? session.id,
      description: index === 0 ? 'most recent' : undefined,
      // The id stays visible, since it is what `claude --resume` takes.
      detail: [session.id, session.at].filter(Boolean).join('  ·  '),
      session
    })),
    { placeHolder, matchOnDetail: true, matchOnDescription: true }
  )
  return picked?.session
}

/**
 * Finds the deploy configuration for this branch's project and, after an explicit
 * confirmation naming it, queues it.
 *
 * The confirmation is not ceremony: this is the extension's only write to CI, the
 * button sits beside ones that merely open a window, and the configurations next
 * to the right one include Rollback and Flyway.
 */
async function triggerDeploy(
  branch: string,
  deps: {
    knownBuilds?: readonly { projectId?: string }[]
    discoverProject: () => Promise<string | undefined>
    buildTypesIn: (projectId: string) => Promise<readonly { id: string; name: string; projectId?: string; projectName?: string }[]>
    trigger: (buildTypeId: string, branch: string) => Promise<string | undefined>
    preference: readonly string[]
    environment: string
    onTriggered: () => void
    logger: OutputLogger
  }
): Promise<void> {
  let target: DeployTarget | undefined
  try {
    // A brand-new branch has no builds, so fall back to discovering the project
    // from the repository's main checkout — which has certainly built.
    const projectId =
      (deps.knownBuilds && deployProjectOf(deps.knownBuilds)) ??
      (await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Finding the TeamCity project…' },
        () => deps.discoverProject()
      ))

    if (!projectId) {
      void vscode.window.showWarningMessage(
        'No TeamCity project found for this repository — nothing on any of its branches has built.'
      )
      return
    }

    const targets = chooseDeployTargets(
      await deps.buildTypesIn(projectId),
      deps.preference,
      deps.environment
    )
    if (targets.length === 0) {
      void vscode.window.showWarningMessage(
        `No ${deps.environment || 'matching'} deploy configuration in ${projectId} matched ` +
          `${deps.preference.join(' or ')}.`
      )
      return
    }

    // Several environments can pass the guard; ask rather than choose.
    target =
      targets.length === 1
        ? targets[0]
        : (
            await vscode.window.showQuickPick(
              targets.map((candidate) => ({
                label: candidate.name,
                description: candidate.projectName,
                candidate
              })),
              { placeHolder: 'Which deploy configuration?' }
            )
          )?.candidate
    if (!target) {
      return
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not read TeamCity configurations: ${describeError(error)}`)
    return
  }

  const confirmed = await vscode.window.showWarningMessage(
    'Trigger a deploy?',
    { modal: true, detail: describeDeploy(target, branch) },
    'Trigger'
  )
  if (!confirmed) {
    return
  }

  try {
    const url = await deps.trigger(target.buildTypeId, branch)
    deps.logger.info(`triggered ${target.buildTypeId} on ${branch}`)
    const open = await vscode.window.showInformationMessage(
      `Queued ${target.name} for ${branch}.`,
      ...(url ? ['Open in TeamCity'] : [])
    )
    if (open && url) {
      void vscode.env.openExternal(vscode.Uri.parse(url))
    }
    deps.onTriggered()
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not trigger the build: ${describeError(error)}`)
  }
}

/**
 * Confirms, then removes. The dialog carries the facts that differ per worktree —
 * a generic "are you sure?" just trains you to click through it.
 */
/**
 * Lists pull requests waiting on your review and checks out worktrees for the
 * ones you tick.
 *
 * The inverse of everything else here: these branches have no worktree yet, which
 * is the whole point — the alternative is copying a branch name out of a browser
 * for each one.
 */
async function checkOutReviewRequests(deps: {
  source: { ensure(): Promise<readonly ReviewRequest[]> }
  creator: GitWorktreeCreator
  rootPath: string
  organisation: string
  botWorkspace: string
  sessionPrompt: string
  transcripts: ClaudeTranscriptVerifier
  launcher: ClaudeCodeLauncher
  logger: OutputLogger
  onCreated: () => void
}): Promise<void> {
  if (!deps.organisation) {
    void vscode.window.showWarningMessage(
      'Set “worktreeWatcher.github.organisation” before looking for review requests.'
    )
    return
  }

  let pullRequests
  try {
    // Usually resolves from the polled result without touching the network, so
    // the progress notification never appears.
    pullRequests = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: 'Finding pull requests awaiting your review…'
      },
      () => deps.source.ensure()
    )
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not reach GitHub: ${describeError(error)}`)
    return
  }

  if (pullRequests.length === 0) {
    void vscode.window.showInformationMessage(
      'No pull requests are waiting on your review.'
    )
    return
  }

  // Resolving each repository is a couple of stats, so it runs for all of them
  // at once rather than blocking the list on a sequential walk.
  const local = new Map<string, { mainCheckout?: string; worktreeExists: boolean }>()
  await Promise.all(
    pullRequests.map(async (pullRequest) => {
      const mainCheckout = await deps.creator.mainCheckout(deps.rootPath, pullRequest.repository)
      const worktreeExists = mainCheckout
        ? await deps.creator.exists(
            `${mainCheckout}${WORKTREES_SUFFIX}/${pullRequest.branch}`
          )
        : false
      local.set(`${pullRequest.repository}#${pullRequest.branch}`, { mainCheckout, worktreeExists })
    })
  )

  const candidates = planCheckouts(
    pullRequests,
    (pullRequest) =>
      local.get(`${pullRequest.repository}#${pullRequest.branch}`) ?? { worktreeExists: false }
  )

  // Which pull requests already have a session, read before the list is shown so
  // each row can say whether its button resumes or starts. Keyed by pull request
  // URL: a branch name would be ambiguous, since Dependabot opens identically
  // named branches in every repository it touches.
  const botSessions = await deps.transcripts.sessionsByMention(
    deps.botWorkspace,
    candidates
      .filter((candidate) => candidate.pullRequest.authorIsBot)
      .map((candidate) => candidate.pullRequest.url)
  )
  const botTitles = await deps.transcripts.titles(
    [...botSessions.values()].map((found) => found[0].id)
  )

  const selected = await pickReviewRequests(candidates, {
    botWorkspace: deps.botWorkspace,
    botSessions,
    botTitles,
    logger: deps.logger,
    openBotSession: (pullRequest) =>
      openBotWorkspaceSession(pullRequest, botSessions.get(pullRequest.url) ?? [], {
        workspace: deps.botWorkspace,
        prompt: deps.sessionPrompt,
        transcripts: deps.transcripts,
        launcher: deps.launcher,
        logger: deps.logger
      })
  })
  if (selected.length === 0) {
    return
  }
  const blocked = selected.filter((candidate) => !candidate.ready)
  if (blocked.length === selected.length) {
    void vscode.window.showWarningMessage(
      'Nothing to do — every selected pull request is already checked out or its repository is not cloned.'
    )
    return
  }

  const outcomes = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Creating worktrees…' },
    (progress) => createEach(selected, deps.creator, deps.logger, progress)
  )

  deps.onCreated()
  reportCheckouts(outcomes)
}



/**
 * Opens a Claude session in the workspace kept for dependency bumps.
 *
 * The same shape as the worktree row's **Open Claude Session**: sessions for the
 * directory, one resolved straight away, several offered as a list. The only
 * difference is where the sessions come from — a worktree has a git sidecar, a
 * plain directory has its Claude project folder.
 *
 * The workspace is created if missing. It is a scratch directory by design: a
 * bot's pull request is a dependency bump to be judged, and the repository it
 * belongs to is reached through a worktree from here, not by working in place.
 */
async function openBotWorkspaceSession(
  pullRequest: ReviewRequest,
  sessions: readonly ClaudeSession[],
  deps: {
    workspace: string
    prompt: string
    transcripts: ClaudeTranscriptVerifier
    launcher: ClaudeCodeLauncher
    logger: OutputLogger
  }
): Promise<void> {
  // Case three, and it comes first because the other two both need it: the
  // workspace may never have been used.
  try {
    await fs.mkdir(deps.workspace, { recursive: true })
  } catch (error) {
    void vscode.window.showErrorMessage(
      `Could not create ${deps.workspace}: ${describeError(error)}`
    )
    return
  }

  // Case one: this pull request already has a session. Open VS Code on the
  // workspace and focus it, exactly as a worktree row does.
  if (sessions.length > 0) {
    const session = await chooseSessionFrom(
      sessions,
      deps.transcripts,
      `Which session for ${pullRequest.repository} #${pullRequest.number}?`
    )
    if (session) {
      deps.logger.info(`resuming ${session.id} for ${pullRequest.url}`)
      await deps.launcher.open(session.id, deps.workspace)
    }
    return
  }

  // Case two: it has none. Open VS Code on the workspace and start one, seeded
  // with the pull request so the new conversation knows what it is for — and so
  // the next visit can find it by that same marker.
  deps.logger.info(`starting a session for ${pullRequest.url}`)
  await deps.launcher.start(botSessionPrompt(pullRequest, deps.prompt), deps.workspace)
}

/** As `chooseSession`, but over sessions already in hand. */
async function chooseSessionFrom(
  sessions: readonly ClaudeSession[],
  transcripts: ClaudeTranscriptVerifier,
  placeHolder: string
): Promise<ClaudeSession | undefined> {
  if (sessions.length <= 1) {
    return sessions[0]
  }

  const titles = await transcripts.titles(sessions.map((session) => session.id))
  const picked = await vscode.window.showQuickPick(
    sessions.map((session, index) => ({
      label: titles.get(session.id) ?? session.id,
      description: index === 0 ? 'most recent' : undefined,
      detail: [session.id, session.at].filter(Boolean).join('  ·  '),
      session
    })),
    { placeHolder, matchOnDetail: true, matchOnDescription: true }
  )
  return picked?.session
}

/** Per-item actions. Identity matters — the handler compares by reference. */
const OPEN_ON_GITHUB: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon('link-external'),
  tooltip: 'Open on GitHub'
}
interface ReviewQuickPickItem extends vscode.QuickPickItem {
  readonly candidate: CheckoutCandidate
}

/**
 * The checklist, with per-item buttons.
 *
 * Built with `createQuickPick` rather than `showQuickPick` because item buttons
 * are only rendered by the former — the typings say so outright. The extra cost
 * is owning the lifetime, which is why everything resolves through one promise
 * and disposes in `onDidHide`.
 *
 * The buttons exist because the row itself cannot carry these actions: with
 * `canSelectMany`, clicking a row toggles its checkbox. Anything else has to be
 * a button.
 */
async function pickReviewRequests(
  candidates: readonly CheckoutCandidate[],
  deps: {
    botWorkspace: string
    botSessions: ReadonlyMap<string, readonly ClaudeSession[]>
    botTitles: ReadonlyMap<string, string>
    openBotSession: (pullRequest: ReviewRequest) => Promise<void>
    logger: OutputLogger
  }
): Promise<readonly CheckoutCandidate[]> {
  const now = Date.now()
  const workspace = tildify(deps.botWorkspace, os.homedir())

  // One button per row rather than one shared: whether it resumes or starts is
  // now a fact about that pull request, not about the workspace. The handler
  // matches by reference, so each must be a distinct object.
  const botButtons = new Map<string, vscode.QuickInputButton>()
  for (const candidate of candidates) {
    const { pullRequest } = candidate
    if (!pullRequest.authorIsBot) {
      continue
    }
    const found = deps.botSessions.get(pullRequest.url) ?? []
    botButtons.set(pullRequest.url, {
      // Tinted when there is a conversation to go back to, plain when this
      // would be the first — the same signal the worktree rows give.
      iconPath: new vscode.ThemeIcon(
        found.length > 0 ? 'comment-discussion' : 'add',
        found.length > 0 ? new vscode.ThemeColor('charts.purple') : undefined
      ),
      tooltip: botSessionTooltip({
        count: found.length,
        latestTitle: found[0] ? deps.botTitles.get(found[0].id) : undefined,
        workspace
      })
    })
  }
  const quickPick = vscode.window.createQuickPick<ReviewQuickPickItem>()
  quickPick.title = 'Pull requests awaiting your review'
  quickPick.placeholder = 'Ticked items get a worktree under <repo>.worktrees/'
  quickPick.canSelectMany = true
  quickPick.matchOnDescription = true
  quickPick.matchOnDetail = true

  quickPick.items = candidates.map((candidate) => ({
    // The codicon marks bot against human at a glance, which is the first thing
    // you sort a review queue by.
    label: `${authorIcon(candidate.pullRequest)}  ${candidate.pullRequest.title}`,
    description: reviewRequestDescription(candidate, now),
    detail: candidate.warning ?? candidate.pullRequest.branch,
    buttons: candidate.pullRequest.authorIsBot
      ? [OPEN_ON_GITHUB, botButtons.get(candidate.pullRequest.url) as vscode.QuickInputButton]
      : // The bot workspace is for dependency bumps; a colleague's pull request
        // belongs in its own repository's worktree, not a shared scratch folder.
        [OPEN_ON_GITHUB],
    candidate
  }))
  // Only ones that can actually be created start ticked.
  quickPick.selectedItems = quickPick.items.filter((item) => item.candidate.ready)

  return new Promise<readonly CheckoutCandidate[]>((resolve) => {
    let accepted: readonly CheckoutCandidate[] = []

    quickPick.onDidTriggerItemButton(async (event) => {
      const { pullRequest } = event.item.candidate
      if (event.button === OPEN_ON_GITHUB) {
        await vscode.env.openExternal(vscode.Uri.parse(pullRequest.url))
        return
      }
      if (event.button === botButtons.get(pullRequest.url)) {
        // Hide first: opening a window while the picker is up leaves it
        // stranded over the new editor.
        quickPick.hide()
        await deps.openBotSession(pullRequest)
      }
    })

    quickPick.onDidAccept(() => {
      accepted = quickPick.selectedItems.map((item) => item.candidate)
      quickPick.hide()
    })

    quickPick.onDidHide(() => {
      quickPick.dispose()
      resolve(accepted)
    })

    quickPick.show()
  })
}

/**
 * Creates each worktree in turn.
 *
 * Sequential for the same reason clean-up is: `git worktree add` writes to the
 * shared `.git/worktrees` administrative directory. Several of these may also be
 * fetching from the same repository, where parallelism buys nothing anyway.
 */
async function createEach(
  selected: readonly CheckoutCandidate[],
  creator: GitWorktreeCreator,
  logger: OutputLogger,
  progress: vscode.Progress<{ message?: string }>
): Promise<CheckoutOutcome[]> {
  const outcomes: CheckoutOutcome[] = []
  const actionable = selected.filter((candidate) => candidate.ready)

  for (const [index, candidate] of actionable.entries()) {
    const { pullRequest, targetPath } = candidate
    const label = `${pullRequest.repository} #${pullRequest.number}`
    progress.report({ message: `${index + 1}/${actionable.length} — ${label}` })

    if (!targetPath) {
      outcomes.push({ label, created: false, reason: 'no local clone' })
      continue
    }

    try {
      const mainCheckout = targetPath.slice(0, targetPath.indexOf(WORKTREES_SUFFIX))
      await creator.create(mainCheckout, pullRequest.branch, targetPath)
      logger.info(`created worktree ${targetPath}`)
      outcomes.push({ label, created: true, path: targetPath })
    } catch (error) {
      const reason =
        error instanceof BranchAlreadyCheckedOutError
          ? 'branch already checked out in another worktree'
          : describeError(error)
      logger.info(`could not create worktree for ${label}: ${reason}`)
      outcomes.push({ label, created: false, reason })
    }
  }

  return outcomes
}

/** Says what happened, offering to open a single new worktree straight away. */
function reportCheckouts(outcomes: readonly CheckoutOutcome[]): void {
  const created = outcomes.filter((outcome) => outcome.created)
  const failed = outcomes.filter((outcome) => !outcome.created)
  const summary = summariseCheckouts(outcomes)

  if (failed.length > 0) {
    void vscode.window
      .showWarningMessage(summary, 'Show Details')
      .then((choice) => {
        if (choice) {
          void vscode.window.showWarningMessage(summary, {
            modal: true,
            detail: failed.map((outcome) => `${outcome.label} — ${outcome.reason}`).join('\n')
          })
        }
      })
    return
  }

  // One worktree has an obvious next step; several do not.
  const single = created.length === 1 ? created[0] : undefined
  void vscode.window
    .showInformationMessage(summary, ...(single ? ['Open in New Window'] : []))
    .then((choice) => {
      if (choice && single?.path) {
        void vscode.commands.executeCommand(
          'vscode.openFolder',
          vscode.Uri.file(single.path),
          { forceNewWindow: true }
        )
      }
    })
}

/**
 * Offers every worktree in a repository that has gone quiet, and removes the
 * ones you tick.
 *
 * Deliberately narrower than the single-worktree flow: it never forces past a
 * dirty tree and never deletes a branch. Both are reasonable answers for one
 * worktree you are looking straight at, and a poor bet across a checklist —
 * so a dirty worktree is reported as skipped and left for the per-item flow,
 * which asks about discarding changes by name.
 */
async function cleanUpWorktrees(
  repository: Repository,
  deps: {
    remover: GitWorktreeRemover
    staleDays: number
    pullRequest: (branch: string | undefined) => PullRequest | undefined
    logger: OutputLogger
    onRemoved: () => void
  }
): Promise<void> {
  const { remover } = deps
  const worktrees = repository.worktrees.filter((worktree) => !worktree.isMain)
  if (worktrees.length === 0) {
    void vscode.window.showInformationMessage(`${repository.name} has no worktrees.`)
    return
  }

  // Inspecting is several git calls per worktree, so it runs behind progress and
  // all at once rather than in sequence.
  const inspected = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Checking ${worktrees.length} worktree(s) in ${repository.name}…`
    },
    () =>
      Promise.all(
        worktrees.map(async (worktree) => ({
          worktree,
          ...(await remover.age(worktree.absolutePath)),
          // A worktree git cannot read is reported as clean; `selectStale` still
          // needs an age before it will offer it, so this cannot invent a victim.
          status: await remover
            .status(worktree.absolutePath)
            .catch(() => ({ dirtyFiles: 0, unpushedCommits: 0 })),
          pullRequest: deps.pullRequest(worktree.branch)
        }))
      )
  )

  const candidates = selectStale(inspected, { now: Date.now(), staleDays: deps.staleDays })
  if (candidates.length === 0) {
    void vscode.window.showInformationMessage(
      `No worktrees in ${repository.name} have been idle for ${deps.staleDays} days.`
    )
    return
  }

  const picked = await vscode.window.showQuickPick(
    candidates.map((candidate) => ({
      label: worktreeLabel(candidate.worktree),
      description: candidateDescription(candidate),
      detail: candidate.warning,
      // Only clean, fully pushed worktrees start ticked. Anything that could
      // strand work is an explicit choice.
      picked: candidate.safe,
      candidate
    })),
    {
      canPickMany: true,
      title: `Idle worktrees in ${repository.name}`,
      placeHolder: `Idle for ${deps.staleDays} days or more — ticked items will be removed`,
      matchOnDescription: true,
      matchOnDetail: true
    }
  )
  if (!picked || picked.length === 0) {
    return
  }

  const selected = picked.map((item) => item.candidate)
  const confirmation = confirmCleanUp(repository.name, selected)
  const choice = await vscode.window.showWarningMessage(
    confirmation.title,
    { modal: true, detail: confirmation.detail },
    `Remove ${selected.length}`
  )
  if (!choice) {
    return
  }

  const outcomes = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Removing worktrees…' },
    () => removeEach(selected, remover, deps.logger)
  )

  deps.onRemoved()
  reportCleanUp(outcomes)
}

/**
 * Removes each selection in turn.
 *
 * Sequential on purpose: `git worktree remove` writes to the shared
 * `.git/worktrees` administrative directory, so parallel removals in one
 * repository race each other.
 */
async function removeEach(
  selected: readonly CleanUpCandidate[],
  remover: GitWorktreeRemover,
  logger: OutputLogger
): Promise<CleanUpOutcome[]> {
  const outcomes: CleanUpOutcome[] = []

  for (const candidate of selected) {
    const label = worktreeLabel(candidate.worktree)
    try {
      // Resolved per worktree and before removal — afterwards the directory,
      // and the pointer back to the main checkout, are gone.
      const main = await remover.mainRepository(candidate.worktree.absolutePath)
      await remover.remove(main, candidate.worktree.absolutePath, false)
      logger.info(`cleaned up worktree ${candidate.worktree.absolutePath}`)
      outcomes.push({ label, removed: true })
    } catch (error) {
      const reason =
        error instanceof WorktreeDirtyError ? 'uncommitted changes' : describeError(error)
      logger.info(`could not remove ${candidate.worktree.absolutePath}: ${reason}`)
      outcomes.push({ label, removed: false, reason })
    }
  }

  return outcomes
}

/** Says what happened, and shows the detail only when something went wrong. */
function reportCleanUp(outcomes: readonly CleanUpOutcome[]): void {
  const failed = outcomes.filter((outcome) => !outcome.removed)
  const summary = summariseCleanUp(outcomes)

  if (failed.length === 0) {
    void vscode.window.showInformationMessage(summary)
    return
  }

  void vscode.window
    .showWarningMessage(summary, 'Show Details')
    .then((choice) => {
      if (choice) {
        void vscode.window.showWarningMessage(summary, {
          modal: true,
          detail: failed.map((outcome) => `${outcome.label} — ${outcome.reason}`).join('\n')
        })
      }
    })
}

async function removeWorktree(
  node: Extract<Node, { kind: 'worktree' }>,
  deps: {
    remover: GitWorktreeRemover
    pullRequest?: PullRequest
    logger: OutputLogger
    onRemoved: () => void
  }
): Promise<void> {
  const { worktree } = node
  const { remover } = deps

  let mainRepository: string
  let status
  try {
    ;[mainRepository, status] = await Promise.all([
      remover.mainRepository(worktree.absolutePath),
      remover.status(worktree.absolutePath)
    ])
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not inspect the worktree: ${describeError(error)}`)
    return
  }

  const plan = planRemoval({
    label: worktreeLabel(worktree),
    absolutePath: worktree.absolutePath,
    branch: worktree.branch,
    pullRequest: deps.pullRequest,
    status,
    homePath: os.homedir()
  })

  const actions = plan.canDeleteBranch ? ['Remove', 'Remove and Delete Branch'] : ['Remove']
  const choice = await vscode.window.showWarningMessage(
    plan.title,
    { modal: true, detail: plan.detail },
    ...actions
  )
  if (!choice) {
    return
  }

  try {
    await remover.remove(mainRepository, worktree.absolutePath, false)
  } catch (error) {
    if (!(error instanceof WorktreeDirtyError)) {
      void vscode.window.showErrorMessage(`Could not remove the worktree: ${describeError(error)}`)
      return
    }
    // Git refused because of uncommitted work. Force only after saying so.
    const forced = await vscode.window.showWarningMessage(
      `“${worktreeLabel(worktree)}” has uncommitted changes.`,
      {
        modal: true,
        detail: `${status.dirtyFiles} file(s) would be discarded permanently. This cannot be undone.`
      },
      'Discard Changes and Remove'
    )
    if (!forced) {
      return
    }
    try {
      await remover.remove(mainRepository, worktree.absolutePath, true)
    } catch (forceError) {
      void vscode.window.showErrorMessage(`Could not remove the worktree: ${describeError(forceError)}`)
      return
    }
  }

  deps.logger.info(`removed worktree ${worktree.absolutePath}`)

  if (choice === 'Remove and Delete Branch' && worktree.branch) {
    await deleteBranch(mainRepository, worktree.branch, remover)
  }
  deps.onRemoved()
}

async function deleteBranch(
  mainRepository: string,
  branch: string,
  remover: GitWorktreeRemover
): Promise<void> {
  try {
    await remover.deleteBranch(mainRepository, branch, false)
  } catch (error) {
    if (!(error instanceof BranchNotMergedError)) {
      void vscode.window.showWarningMessage(`Worktree removed, but the branch was not deleted: ${describeError(error)}`)
      return
    }
    // Squash-merged PRs look unmerged to git, so this is common — but still ask.
    const forced = await vscode.window.showWarningMessage(
      `Branch “${branch}” is not fully merged locally.`,
      {
        modal: true,
        detail: 'This is normal for squash-merged pull requests. Delete it anyway?'
      },
      'Delete Branch'
    )
    if (forced) {
      try {
        await remover.deleteBranch(mainRepository, branch, true)
      } catch (forceError) {
        void vscode.window.showWarningMessage(`Branch not deleted: ${describeError(forceError)}`)
      }
    }
  }
}

/** Reads the review-request filters out of settings in one place. */
function reviewQueryOptions(settings: VscodeSettings): QueryOptions {
  return {
    scope: settings.reviewScope,
    excludeDrafts: settings.excludeDraftReviews,
    excludeReviewed: settings.excludeReviewedByMe
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const TEAMCITY_TOKEN_KEY = 'worktreeWatcher.teamCity.token'

/**
 * Collects the two credentials TeamCity needs: its own access token (kept in the
 * OS keychain, never in settings) and a Google sign-in for the proxy in front of
 * it. Deliberately a command rather than anything in the Settings screen — VS Code
 * sanitises command links there, so a button in Settings cannot work.
 */
async function connectTeamCity(
  context: vscode.ExtensionContext,
  url: string,
  verify: () => Promise<string | undefined>
): Promise<void> {
  if (!url) {
    void vscode.window.showErrorMessage('Set worktreeWatcher.teamCity.url first.')
    return
  }

  const token = await vscode.window.showInputBox({
    title: 'TeamCity access token',
    prompt: `Create one in TeamCity → Your Profile → Access Tokens (${url})`,
    password: true,
    ignoreFocusOut: true
  })
  if (!token) {
    return
  }
  await context.secrets.store(TEAMCITY_TOKEN_KEY, token.trim())

  try {
    // createIfNone drives the browser consent through the registered provider.
    await vscode.authentication.getSession(IAP_AUTH_PROVIDER_ID, [], { createIfNone: true })
  } catch (error) {
    void vscode.window.showErrorMessage(
      `Google sign-in failed: ${error instanceof Error ? error.message : String(error)}`
    )
    return
  }

  // Prove it works now rather than leaving a silent failure for the next poll.
  const failure = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Checking TeamCity access…' },
    () => verify()
  )

  if (failure) {
    void vscode.window.showErrorMessage(`Connected, but TeamCity refused the request. ${failure}`)
    return
  }
  void vscode.window.showInformationMessage(
    'TeamCity connected and verified. Set worktreeWatcher.teamCity.enabled to show build status.'
  )
}

/** Every recorded session, so its transcript can be watched and read. */
function sessionRefs(
  repositories: readonly { worktrees: readonly { absolutePath: string; claudeSessions: readonly { id: string }[] }[] }[]
): Array<{ sessionId: string; worktreePath: string }> {
  return repositories.flatMap((repository) =>
    repository.worktrees.flatMap((worktree) =>
      worktree.claudeSessions.map((session) => ({
        sessionId: session.id,
        worktreePath: worktree.absolutePath
      }))
    )
  )
}

/** Every non-main worktree with a branch, as something the poller can look up. */
function branchRefs(repositories: readonly Repository[]): BranchRef[] {
  return repositories.flatMap((repository) =>
    repository.worktrees
      .filter((worktree) => !worktree.isMain && worktree.branch)
      .map((worktree) => ({
        repository: repository.name,
        branch: worktree.branch as string,
        ...(repository.gitHub && { gitHub: repository.gitHub })
      }))
  )
}

function withPath(node: Node | undefined, action: (uri: vscode.Uri) => unknown): void {
  if (!node) {
    return
  }
  const target =
    node.kind === 'repository' ? node.repository.worktreesPath : node.worktree.absolutePath
  void action(vscode.Uri.file(target))
}

export function deactivate(): void {}
