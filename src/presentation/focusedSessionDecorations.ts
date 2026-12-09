import * as vscode from 'vscode'

/** Marks the panel's own row links, so the Explorer's view of the same folders is left alone. */
const ROW_QUERY = 'worktree-watcher'

export function rowUri(absolutePath: string): vscode.Uri {
  return vscode.Uri.file(absolutePath).with({ query: ROW_QUERY })
}

/**
 * A subtle mark on the rows of the session in the focused Claude tab: the
 * label takes the theme's highlight colour and a dot sits at the end.
 */
export class FocusedSessionDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri[]>()
  readonly onDidChangeFileDecorations = this.changed.event
  private highlighted = new Set<string>()

  highlight(paths: readonly string[]): void {
    const next = new Set(paths)
    const touched = [...this.highlighted, ...next].filter((path) => this.highlighted.has(path) !== next.has(path))
    this.highlighted = next
    if (touched.length > 0) {
      this.changed.fire(touched.map(rowUri))
    }
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.query !== ROW_QUERY || !this.highlighted.has(uri.fsPath)) {
      return undefined
    }
    return new vscode.FileDecoration('●', 'Worked on by the session in the focused Claude tab', new vscode.ThemeColor('list.highlightForeground'))
  }

  dispose(): void {
    this.changed.dispose()
  }
}
