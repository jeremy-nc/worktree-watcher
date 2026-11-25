import { promises as fs } from 'node:fs'
import * as path from 'node:path'

import { SummaryStore } from '../application/ports'
import { parseSummary, serialiseSummary, SummaryRecord } from '../domain/sessionDigest'

/** Beside the other per-worktree files, so git removes it with the worktree. */
export const SUMMARY_FILE = 'worktree-watcher/summary.md'

export class FsSummaryStore implements SummaryStore {
  async read(metadataPath: string): Promise<SummaryRecord | undefined> {
    try {
      return parseSummary(await fs.readFile(path.join(metadataPath, SUMMARY_FILE), 'utf8'))
    } catch {
      return undefined
    }
  }

  async write(metadataPath: string, record: SummaryRecord): Promise<void> {
    const file = path.join(metadataPath, SUMMARY_FILE)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    await fs.writeFile(temporary, serialiseSummary(record), 'utf8')
    await fs.rename(temporary, file)
  }
}
