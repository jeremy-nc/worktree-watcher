import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { DiskUsageReader } from '../application/ports'

const run = promisify(execFile)
const TIMEOUT_MS = 120_000

/**
 * Measures a folder with `du`, at the lowest priority so a walk through
 * build output never competes with the builds producing it.
 */
export class DuDiskUsage implements DiskUsageReader {
  async sizeOf(directory: string): Promise<number | undefined> {
    try {
      const { stdout } = await run('nice', ['-n', '19', 'du', '-sk', directory], { timeout: TIMEOUT_MS })
      const kilobytes = Number.parseInt(stdout.split('\t')[0], 10)
      return Number.isFinite(kilobytes) ? kilobytes * 1024 : undefined
    } catch (error) {
      // `du` exits non-zero when some file was unreadable but still prints the total.
      const stdout = (error as { stdout?: string }).stdout ?? ''
      const kilobytes = Number.parseInt(stdout.split('\t')[0], 10)
      return Number.isFinite(kilobytes) ? kilobytes * 1024 : undefined
    }
  }
}
