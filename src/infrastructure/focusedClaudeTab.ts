import * as vscode from 'vscode'

import { Emitter } from '../application/emitter'
import { Disposable } from '../application/ports'
import { sessionForTabLabel } from '../domain/focusedSession'
import { isClaudeTab } from './claudeTabs'

/**
 * The session in the Claude tab you are looking at, read from VS Code's tabs.
 *
 * It is the active tab when that is a Claude chat. Moving to a file or to
 * this panel keeps it while the chat is still showing in its own group, so a
 * chat beside your code stays the focused session until another replaces it
 * or it is hidden. Claude chats in the sidebar are not visible to other
 * extensions, so only editor tabs count.
 */
export class FocusedClaudeTab implements Disposable {
  private readonly changed = new Emitter<string | undefined>()
  readonly onDidChange = this.changed.on.bind(this.changed)
  private readonly subscriptions: vscode.Disposable[] = []
  private label?: string
  private sessionId?: string
  private generation = 0
  private cachedTitles?: ReadonlyMap<string, string>

  constructor(private readonly titles: () => Promise<ReadonlyMap<string, string>>) {
    this.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(() => void this.update()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => void this.update())
    )
    void this.update()
  }

  get current(): string | undefined {
    return this.sessionId
  }

  /** Forgets the titles read so far, for when the sessions on disk change. */
  sessionsChanged(): void {
    this.cachedTitles = undefined
    void this.update()
  }

  private async update(): Promise<void> {
    const generation = ++this.generation
    const label = focusedClaudeLabel(this.label)
    const sessionId = label === undefined ? undefined : await this.sessionFor(label)
    if (generation !== this.generation) {
      return
    }
    this.label = label
    if (sessionId !== this.sessionId) {
      this.sessionId = sessionId
      this.changed.fire(sessionId)
    }
  }

  /**
   * Titles are read from whole transcripts, so they are kept between tab
   * switches and read again only when a label matches nothing known, which
   * is what a newly titled or renamed session looks like.
   */
  private async sessionFor(label: string): Promise<string | undefined> {
    const known = this.cachedTitles && sessionForTabLabel(label, this.cachedTitles)
    if (known) {
      return known
    }
    this.cachedTitles = await this.titles()
    return sessionForTabLabel(label, this.cachedTitles)
  }

  dispose(): void {
    this.subscriptions.forEach((subscription) => subscription.dispose())
    this.changed.dispose()
  }
}

function focusedClaudeLabel(previous: string | undefined): string | undefined {
  const active = vscode.window.tabGroups.activeTabGroup.activeTab
  if (active && isClaudeTab(active)) {
    return active.label
  }
  const stillShowing = vscode.window.tabGroups.all.some(
    (group) => group.activeTab !== undefined && isClaudeTab(group.activeTab) && group.activeTab.label === previous
  )
  return stillShowing ? previous : undefined
}
