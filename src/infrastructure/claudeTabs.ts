import * as vscode from 'vscode'

const CLAUDE_PANEL_VIEW_TYPE = 'claudeVSCodePanel'

/** A Claude Code chat open as an editor tab. */
export function isClaudeTab(tab: vscode.Tab): boolean {
  return tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes(CLAUDE_PANEL_VIEW_TYPE)
}
