import { spawn } from 'node:child_process'

import { Logger, SessionSummariser } from '../application/ports'

/** A summary is a few thousand tokens in and a paragraph out; this is generous. */
const TIMEOUT_MS = 180_000

/**
 * Variables that mark a process as running inside another Claude session.
 * They reach the extension host only when VS Code was started from a Claude
 * session's terminal, and would then make every run look nested.
 */
const SESSION_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']

/**
 * Writes summaries with `claude -p`.
 *
 * Headless, with no session recorded and no tools: the prompt already holds
 * every fact, so the model has nothing to look up, and a run that left a
 * transcript behind would show up as a session of its own.
 */
export interface PrintOptions {
  /** `--model`; empty means the CLI's default. */
  readonly model: string
  /** `--effort`; empty means the CLI's default. */
  readonly effort: string
}

export class ClaudePrintSummariser implements SessionSummariser {
  constructor(
    private readonly options: () => PrintOptions,
    private readonly logger: Logger
  ) {}

  summarise(prompt: string): Promise<string> {
    const { model, effort } = this.options()
    const args = [
      '-p',
      '--no-session-persistence',
      '--output-format',
      'text',
      '--tools',
      '',
      ...(model.trim() ? ['--model', model.trim()] : []),
      ...(effort.trim() ? ['--effort', effort.trim()] : [])
    ]
    const env = { ...process.env }
    for (const name of SESSION_MARKERS) {
      delete env[name]
    }

    return new Promise((resolve, reject) => {
      const child = spawn('claude', args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error(`claude -p did not answer within ${TIMEOUT_MS / 1000}s`))
      }, TIMEOUT_MS)

      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
      child.on('error', (error) => {
        clearTimeout(timer)
        reject((error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('the claude command was not found on PATH') : error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) {
          this.logger.error(`claude -p exited with ${code}`, new Error(stderr.trim()))
          reject(new Error(stderr.trim() || `claude -p exited with ${code}`))
          return
        }
        resolve(stdout.trim())
      })
      child.stdin.end(prompt)
    })
  }
}
