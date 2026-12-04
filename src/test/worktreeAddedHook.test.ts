import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)

const HOOK = path.resolve(__dirname, '../../skills/worktree-watcher/hooks/worktree-added.py')
const SESSION = '89794aa4-8263-44d6-9797-92f4fd012727'

async function hook(payload: object): Promise<void> {
  const child = execFile('python3', [HOOK])
  child.stdin?.end(JSON.stringify(payload))
  await new Promise((resolve) => child.on('close', resolve))
}

async function sessionsOf(worktree: string): Promise<string> {
  const { stdout } = await run('git', ['-C', worktree, 'rev-parse', '--absolute-git-dir'])
  try {
    return await fs.readFile(path.join(stdout.trim(), 'worktree-watcher', 'claude-sessions'), 'utf8')
  } catch {
    return ''
  }
}

describe('the worktree-added hook', () => {
  let code: string
  let repository: string
  let worktree: string

  beforeEach(async () => {
    code = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ww-hook-')))
    repository = path.join(code, 'widget-service')
    worktree = path.join(code, 'widget-service.worktrees', 'fix', 'ABC-1')
    await run('git', ['init', '-q', '-b', 'main', repository])
    await run('git', ['-C', repository, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start'])
  })

  afterEach(async () => {
    await fs.rm(code, { recursive: true, force: true })
  })

  describe('after a plain git -C … worktree add', () => {
    beforeEach(async () => {
      const command = `git -C ${repository} worktree add --track -b fix/ABC-1 ${worktree} main`
      await run('sh', ['-c', command])
      await hook({ session_id: SESSION, cwd: code, tool_input: { command: `git -C ${repository} fetch origin && ${command}` } })
    })

    it('records the session in the new worktree', async () => {
      assert.match(await sessionsOf(worktree), new RegExp(`^${SESSION} \\d{4}-\\d\\d-\\d\\dT`))
    })
  })

  describe('after cd into the repository and a relative worktree add', () => {
    beforeEach(async () => {
      await run('sh', ['-c', `cd ${repository} && git worktree add -b fix/ABC-1 ../widget-service.worktrees/fix/ABC-1`])
      await hook({ session_id: SESSION, cwd: code, tool_input: { command: `cd ${repository} && git worktree add -b fix/ABC-1 ../widget-service.worktrees/fix/ABC-1` } })
    })

    it('resolves the path from where the command ran', async () => {
      assert.match(await sessionsOf(worktree), new RegExp(`^${SESSION} `))
    })
  })

  describe('when the session is already recorded, as after the skill ran', () => {
    beforeEach(async () => {
      const command = `git -C ${repository} worktree add -b fix/ABC-1 ${worktree}`
      await run('sh', ['-c', command])
      await hook({ session_id: SESSION, cwd: code, tool_input: { command } })
      await hook({ session_id: SESSION, cwd: code, tool_input: { command } })
    })

    it('does not add it twice', async () => {
      assert.equal((await sessionsOf(worktree)).trim().split('\n').length, 1)
    })
  })

  describe('for a worktree outside the .worktrees convention', () => {
    let elsewhere: string

    beforeEach(async () => {
      elsewhere = path.join(code, 'scratch-checkout')
      const command = `git -C ${repository} worktree add -b other ${elsewhere}`
      await run('sh', ['-c', command])
      await hook({ session_id: SESSION, cwd: code, tool_input: { command } })
    })

    it('leaves it alone', async () => {
      assert.equal(await sessionsOf(elsewhere), '')
    })
  })
})
