import * as vscode from 'vscode'

import { ActivityReader, Logger } from '../application/ports'
import { isFolderOpen, pickTabLabel } from '../domain/handoff'
import { ClaudeTranscriptVerifier } from './claudeTranscriptVerifier'
import { PendingSessionStore } from './pendingSessionStore'

/**
 * Claude Code's own command, taking `(sessionId, initialPrompt)`.
 *
 * With an id it resumes that conversation; with no id and a prompt it starts a
 * new one already seeded. Both paths here go through it, so a session is never
 * opened in a terminal.
 */
const OPEN_SESSION_COMMAND = 'claude-vscode.primaryEditor.open'

/** Claude Code's own command that puts the cursor in the conversation's input box. */
const FOCUS_INPUT_COMMAND = 'claude-vscode.focus'

/** How long to wait for the Claude Code extension to finish activating. */
const CLAUDE_READY_TIMEOUT_MS = 30_000
const CLAUDE_POLL_INTERVAL_MS = 400

/**
 * How long to keep looking for a restoring tab before opening a new one.
 *
 * A window that has just started restores its editors asynchronously, so a Claude
 * tab for the session may not be in `tabGroups` — or may not have its title yet —
 * at the moment this runs. Opening immediately is what produces a duplicate.
 */
const TAB_SETTLE_TIMEOUT_MS = 8_000
const TAB_POLL_INTERVAL_MS = 500

/** How long the tab API may take to report a just-revealed tab as active. */
const ACTIVE_TAB_TIMEOUT_MS = 1_500
const ACTIVE_TAB_POLL_MS = 50

/** Webview view type of a Claude Code conversation tab. */
const CLAUDE_PANEL_VIEW_TYPE = 'claudeVSCodePanel'

/** `openEditorAtIndex` acts on the active group, so the group is focused first. */
const GROUP_FOCUS_COMMANDS = [
  'workbench.action.focusFirstEditorGroup',
  'workbench.action.focusSecondEditorGroup',
  'workbench.action.focusThirdEditorGroup',
  'workbench.action.focusFourthEditorGroup',
  'workbench.action.focusFifthEditorGroup',
  'workbench.action.focusSixthEditorGroup',
  'workbench.action.focusSeventhEditorGroup',
  'workbench.action.focusEighthEditorGroup'
]

/**
 * Opens a recorded Claude session in the Claude Code extension.
 *
 * Two paths, because a session belongs to a folder:
 *
 * - The worktree is already open here → focus or open the session directly.
 * - It is not → park the request on disk, open the folder, and let the window
 *   that lands on it claim the request as it activates.
 *
 * The handoff avoids `vscode://Anthropic.claude-code/open?session=…`, which is
 * the documented-by-behaviour route from *outside* VS Code but cannot target a
 * particular window — VS Code delivers a URI to whichever window is active, so
 * using it here would race with the new window taking focus.
 */
export class ClaudeCodeLauncher {
  constructor(
    private readonly transcripts: ClaudeTranscriptVerifier,
    private readonly pending: PendingSessionStore,
    private readonly activity: ActivityReader,
    private readonly logger: Logger
  ) {}

  /**
   * `prompt`, when given, is typed into the resumed conversation's input, the
   * way `start` seeds a new one.
   */
  async open(sessionId: string, worktreePath: string, prompt?: string): Promise<void> {
    // Open where the session actually ran, which is not always the worktree it is
    // listed against — the worktree path is only a fallback.
    const recorded = await this.transcripts.workingDirectory(sessionId)
    const target = recorded ?? worktreePath
    if (recorded && recorded !== worktreePath) {
      this.logger.info(`session ${sessionId} ran in ${recorded}, not ${worktreePath}`)
    }

    return this.openIn(sessionId, target, prompt)
  }

  private async openIn(sessionId: string, worktreePath: string, prompt?: string): Promise<void> {
    this.logger.info(`open ${sessionId} for ${worktreePath}`)
    if (isFolderOpen(worktreePath, workspacePaths())) {
      await this.openHere(sessionId, 0, prompt)
      return
    }
    this.logger.info(`worktree not open here (${workspacePaths().join(', ') || 'no folders'}); parking request`)

    // The worktree is not open in this window. Park the request, open the
    // folder, and let the window that lands on it pick the request up.
    await this.pending.write({ sessionId, prompt, worktreePath, requestedAt: Date.now() })
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(worktreePath), {
      forceNewWindow: true
    })
  }

  /**
   * Starts a new conversation in a directory, seeded with a prompt.
   *
   * There is no session id yet — that is the point — so this cannot go through
   * `open`. It takes the same route otherwise: run here if the folder is open,
   * otherwise park the request and let the window that lands on it act.
   */
  async start(prompt: string, directory: string): Promise<void> {
    this.logger.info(`start new session in ${directory}`)
    if (isFolderOpen(directory, workspacePaths())) {
      await this.startHere(prompt)
      return
    }

    await this.pending.write({ prompt, worktreePath: directory, requestedAt: Date.now() })
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(directory), {
      forceNewWindow: true
    })
  }

  /**
   * Called on activation. If this window is the one a pending request was aimed
   * at, claim it and act on it.
   */
  async consumePending(): Promise<void> {
    const pending = await this.pending.claim(workspacePaths(), Date.now())
    if (!pending) {
      return
    }

    if (pending.sessionId === undefined) {
      if (pending.prompt !== undefined) {
        this.logger.info('claimed pending new-session request')
        await this.startHere(pending.prompt)
      }
      return
    }

    this.logger.info(`claimed pending session ${pending.sessionId}`)
    // This window is still restoring, so give its tabs time to appear.
    await this.openHere(pending.sessionId, TAB_SETTLE_TIMEOUT_MS, pending.prompt)
  }

  /**
   * Opens a new conversation seeded with `prompt`.
   *
   * `primaryEditor.open` takes `(sessionId, initialPrompt)`; passing no id is
   * what makes it a new conversation rather than a resumed one.
   */
  private async startHere(prompt: string): Promise<void> {
    if (!(await this.waitForClaudeCode())) {
      void vscode.window.showWarningMessage(
        'Claude Code did not become available, so no session could be started.'
      )
      return
    }
    await vscode.commands.executeCommand(OPEN_SESSION_COMMAND, undefined, prompt)
    await this.focusInput()
  }

  /**
   * The open command only types a seeded prompt in; nothing can send it on your
   * behalf. Putting the cursor in the box leaves Enter as the one key needed.
   * Best effort: a focus that fails changes nothing about the session.
   */
  private async focusInput(): Promise<void> {
    try {
      await vscode.commands.executeCommand(FOCUS_INPUT_COMMAND)
    } catch (error) {
      this.logger.info(`could not focus the Claude input: ${String(error)}`)
    }
  }

  /**
   * Focuses the input only once the tab with this title is the active one.
   * The focus command goes to Claude Code's current chat surface, which lags
   * the reveal; firing early puts the cursor in some other tab's input. With
   * no title to wait for, or none appearing, focus is left alone.
   */
  private async focusInputOf(title: string | undefined): Promise<void> {
    if (!title || !(await this.waitForActiveTab(title, ACTIVE_TAB_TIMEOUT_MS))) {
      this.logger.info('target tab not active; leaving focus where it is')
      return
    }
    await this.focusInput()
  }

  private async waitForActiveTab(title: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    const active = (): boolean => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab
      return tab !== undefined && isClaudeTab(tab) && tab === claudeTabTitled(title)
    }
    while (!active()) {
      if (Date.now() >= deadline) {
        return false
      }
      await delay(ACTIVE_TAB_POLL_MS)
    }
    return true
  }

  /** Opens (or focuses) a session whose worktree is open in this window. */
  private async openHere(sessionId: string, settleMs: number, prompt?: string): Promise<void> {
    // A freshly started window activates this extension alongside Claude Code,
    // so the command may not exist yet. Waiting beats silently dropping the
    // request, which is what checking once would do.
    if (!(await this.waitForClaudeCode())) {
      void vscode.window.showWarningMessage(
        'Claude Code did not become available, so the session could not be opened.'
      )
      return
    }

    const title = await this.transcripts.title(sessionId)
    this.logger.info(`tab title for session: ${title ?? '<none yet>'}`)

    if (prompt !== undefined) {
      await this.openWithPrompt(sessionId, title, settleMs, prompt)
      return
    }

    // Waiting looks only; focusing is tried once. Focusing on every poll moved
    // the editor focus on every poll, which showed as the focus ring hopping
    // between Claude tabs for the whole settle period whenever the check failed.
    if (title && (await this.waitForTab(title, settleMs)) && (await this.focusExistingTab(title))) {
      this.logger.info('focused an existing tab')
      return
    }

    // No prompt was typed in, so focus is left where Claude Code puts it. The
    // focus command does not take a session: in a window with several chat
    // tabs it lands on whichever was last used, which is not the one revealed.
    this.logger.info(`no existing tab found (${describeTabs()}); opening a new one`)
    await vscode.commands.executeCommand(OPEN_SESSION_COMMAND, sessionId)
  }

  /** True once a Claude tab with this label exists, or straight away if one does. */
  private async waitForTab(title: string, settleMs: number): Promise<boolean> {
    const deadline = Date.now() + settleMs
    while (!tabWithLabel(title)) {
      if (Date.now() >= deadline) {
        return false
      }
      await delay(TAB_POLL_INTERVAL_MS)
    }
    return true
  }

  private async waitForClaudeCode(): Promise<boolean> {
    const deadline = Date.now() + CLAUDE_READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (await this.claudeCodeAvailable()) {
        return true
      }
      await delay(CLAUDE_POLL_INTERVAL_MS)
    }
    return false
  }

  /**
   * Focuses an already-open tab for this session, returning false if there isn't
   * one (or it could not be focused, in which case opening normally is correct).
   *
   * Claude Code does dedupe by session — `createPanel` reveals an existing panel
   * from its `sessionPanels` map. But a panel restored after a window reload is
   * deserialized with no session id and only re-registers once its webview loads
   * and reports one, so a background tab is invisible to that map and a second
   * tab appears. This closes that window.
   *
   * The VS Code tab API exposes a tab's label but not which session it holds, so
   * the match is on the transcript's `ai-title` — which is exactly what the tab
   * is labelled.
   */
  /**
   * Claude Code types a prompt in only when it opens a tab for the session;
   * for one already open it drops the prompt, and no command types into an
   * open chat. An idle session's tab is therefore closed and the session
   * reopened with the prompt, which resumes it from its transcript. A busy
   * one would be cut off mid-turn by closing, so it gets the prompt on the
   * clipboard instead.
   */
  private async openWithPrompt(sessionId: string, title: string | undefined, settleMs: number, prompt: string): Promise<void> {
    const open = title && (await this.waitForTab(title, settleMs)) ? claudeTabTitled(title) : undefined
    if (open && title) {
      const { activity } = await this.activity.read(sessionId).catch(() => ({ activity: undefined }))
      if (activity?.label !== 'idle') {
        await this.copyForPasting(title, prompt, activity?.label)
        return
      }
      this.logger.info('session open and idle; reopening it with the prompt')
      await vscode.window.tabGroups.close(open, true)
      await this.waitForTabGone(title)
    }
    await vscode.commands.executeCommand(OPEN_SESSION_COMMAND, sessionId, prompt)
    await this.focusInputOf(title)
  }

  private async copyForPasting(title: string, prompt: string, activity: string | undefined): Promise<void> {
    await vscode.env.clipboard.writeText(prompt)
    if (await this.focusExistingTab(title)) {
      await this.focusInput()
    }
    this.logger.info(`session open and ${activity ?? 'in an unknown state'}; prompt copied for pasting`)
    void vscode.window.showInformationMessage(
      `"${title}" is ${activity ?? 'busy'}, so the instruction was not typed in. It is on the clipboard: paste it with ⌘V when the session is free.`
    )
  }

  private async waitForTabGone(title: string): Promise<void> {
    const deadline = Date.now() + ACTIVE_TAB_TIMEOUT_MS
    while (tabWithLabel(title) && Date.now() < deadline) {
      await delay(TAB_POLL_INTERVAL_MS)
    }
  }

  private async focusExistingTab(title: string): Promise<boolean> {
    for (const group of vscode.window.tabGroups.all) {
      const index = group.tabs.findIndex((tab) => tab === claudeTabTitled(title))
      if (index < 0) {
        continue
      }

      const tab = group.tabs[index]
      if (tab.isActive && group.isActive) {
        return true
      }

      const focusGroup = GROUP_FOCUS_COMMANDS[(group.viewColumn ?? 1) - 1]
      if (!focusGroup) {
        return false
      }

      try {
        await vscode.commands.executeCommand(focusGroup)
        // 0-based: VS Code registers openEditorAtIndex1 with index 0.
        await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index)
      } catch {
        return false
      }

      // Verify rather than assume — falling back to opening is better than
      // silently focusing nothing. The tab API catches up with the command a
      // moment later, so the check waits for it instead of reading stale state.
      return this.waitForActiveTab(title, ACTIVE_TAB_TIMEOUT_MS)
    }

    return false
  }

  private async claudeCodeAvailable(): Promise<boolean> {
    return (await vscode.commands.getCommands(true)).includes(OPEN_SESSION_COMMAND)
  }
}

function tabWithLabel(title: string): boolean {
  return claudeTabTitled(title) !== undefined
}

function claudeTabTitled(title: string): vscode.Tab | undefined {
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs.filter(isClaudeTab))
  const label = pickTabLabel(
    tabs.map((tab) => tab.label),
    title
  )
  const matching = tabs.filter((tab) => tab.label === label)
  return label !== undefined && matching.length === 1 ? matching[0] : undefined
}

function isClaudeTab(tab: vscode.Tab): boolean {
  return (
    tab.input instanceof vscode.TabInputWebview &&
    tab.input.viewType.includes(CLAUDE_PANEL_VIEW_TYPE)
  )
}

/** Claude tabs currently open, for diagnosing a duplicate. */
function describeTabs(): string {
  const labels = vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.filter(isClaudeTab).map((tab) => tab.label)
  )
  return labels.length ? `claude tabs: ${labels.join(' | ')}` : 'no claude tabs open'
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function workspacePaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath)
}
