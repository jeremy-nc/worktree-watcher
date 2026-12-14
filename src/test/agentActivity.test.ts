import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { ActivitySnapshot } from '../application/ports'
import { agentActivity, finishedBackgroundWork, parseActivity, withAgents } from '../domain/activity'
import { TranscriptActivityReader } from '../infrastructure/transcriptActivityReader'
import { TranscriptIndex } from '../infrastructure/transcriptIndex'

const WORKTREE = '/Users/dev/Code/reinz.worktrees/fix/CONN-1361'
const AGENT = 'ad0b72fc9b9fdbb90'
const TOOL_USE = 'toolu_01Dxwcg5yBkgJykhRzTGWpJc'

const line = (entry: object): string => JSON.stringify(entry)
const bash = (command: string, extra: object = {}): string =>
  line({ type: 'assistant', cwd: '/Users/dev/Code/alerts', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command, ...extra } }] } })
const said = (text: string): string => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const notice = `<task-notification> <task-id>${AGENT}</task-id> <tool-use-id>${TOOL_USE}</tool-use-id> <status>completed</status> </task-notification>`

describe('finishedBackgroundWork', () => {
  it('reads completion notices recorded as attachments and queue operations, not only user entries', () => {
    const finished = finishedBackgroundWork(
      [line({ type: 'attachment', attachment: { type: 'queued_command', prompt: notice } }), line({ type: 'queue-operation', content: notice })].join('\n')
    )
    assert.equal(finished.has(AGENT), true)
    assert.equal(finished.has(TOOL_USE), true)
  })

  it('reads the sender of a subagent hand-back', () => {
    const finished = finishedBackgroundWork(line({ type: 'user', message: { content: `Another Claude session sent a message: <agent-message from="${AGENT}"> report` } }))
    assert.equal(finished.has(AGENT), true)
  })
})

describe('agentActivity', () => {
  const busy = bash(`cd ${WORKTREE} && ./gradlew detekt`)

  it('reports a busy agent and the worktree its command runs in', () => {
    assert.deepEqual(agentActivity(busy, { agentId: AGENT }, new Set()), { label: 'running detekt', directory: WORKTREE })
  })

  it('reports nothing once the agent has written its closing message', () => {
    assert.equal(agentActivity([busy, said('I have delivered the report.')].join('\n'), { agentId: AGENT }, new Set()), undefined)
  })

  it('reports nothing once the parent was told the agent finished, by agent id or launch id', () => {
    assert.equal(agentActivity(busy, { agentId: AGENT }, new Set([AGENT])), undefined)
    assert.equal(agentActivity(busy, { agentId: AGENT, toolUseId: TOOL_USE }, new Set([TOOL_USE])), undefined)
  })
})

describe('parseActivity on a file edit', () => {
  it('belongs to the folder holding the file', () => {
    const edit = line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: `${WORKTREE}/src/Main.kt` } }] } })
    assert.deepEqual(parseActivity(edit), { label: 'running Edit', directory: `${WORKTREE}/src` })
  })
})

describe('withAgents', () => {
  const agent = { label: 'running detekt', at: 2000, directory: WORKTREE }

  it('turns an idle session with agents at work into a count of them', () => {
    assert.deepEqual(withAgents({ label: 'idle', at: 1000 }, [agent, { label: 'working', at: 3000 }]), { label: '2 agents working', at: 3000 })
    assert.deepEqual(withAgents(undefined, [agent]), { label: '1 agent working', at: 2000 })
  })

  it('leaves a session doing something itself as it is', () => {
    const thinking = { label: 'thinking', at: 1000 }
    assert.deepEqual(withAgents(thinking, [agent]), thinking)
  })

  it('leaves an idle session with no agents idle', () => {
    assert.deepEqual(withAgents({ label: 'idle', at: 1000 }, []), { label: 'idle', at: 1000 })
  })
})

describe('TranscriptActivityReader with subagents on disk', () => {
  const SESSION = '89794aa4-8263-44d6-9797-92f4fd012727'
  let projects: string
  let snapshot: ActivitySnapshot

  async function agentFile(id: string, lines: string[], ageMs: number, toolUseId?: string): Promise<void> {
    const directory = path.join(projects, '-Users-dev-Code-alerts', SESSION, 'subagents')
    await fs.mkdir(directory, { recursive: true })
    const file = path.join(directory, `agent-${id}.jsonl`)
    await fs.writeFile(file, lines.join('\n'))
    const when = new Date(Date.now() - ageMs)
    await fs.utimes(file, when, when)
    if (toolUseId) {
      await fs.writeFile(path.join(directory, `agent-${id}.meta.json`), JSON.stringify({ toolUseId, requestShape: 'background' }))
    }
  }

  beforeEach(async () => {
    projects = await fs.mkdtemp(path.join(os.tmpdir(), 'ww-agents-'))
    const sessionDirectory = path.join(projects, '-Users-dev-Code-alerts')
    await fs.mkdir(sessionDirectory, { recursive: true })
    await fs.writeFile(
      path.join(sessionDirectory, `${SESSION}.jsonl`),
      [line({ type: 'queue-operation', content: notice.replace(AGENT, 'aotherfinished1').replace(TOOL_USE, 'toolu_finished') }), said('Both agents are running.')].join('\n')
    )
    await agentFile('a1busy0000000001', [bash(`cd ${WORKTREE} && ./gradlew detekt`)], 60_000)
    await agentFile('a2done0000000002', [bash('ls'), said('Done.')], 60_000)
    await agentFile('aotherfinished1', [bash(`cd ${WORKTREE} && ./gradlew test`)], 60_000, 'toolu_finished')
    await agentFile('a3stale000000003', [bash(`cd ${WORKTREE} && ./gradlew build`)], 2 * 60 * 60 * 1000)
    snapshot = await new TranscriptActivityReader(new TranscriptIndex(projects)).read(SESSION)
  })

  afterEach(async () => {
    await fs.rm(projects, { recursive: true, force: true })
  })

  it('reports only the agent still at work, skipping finished, reported and long-quiet ones', () => {
    assert.equal(snapshot.activity?.label, 'idle')
    assert.deepEqual(snapshot.agents?.map((agent) => [agent.label, agent.directory]), [['running detekt', WORKTREE]])
  })

  it('names the subagents folder so it can be watched', () => {
    assert.equal(snapshot.agentsDirectory, path.join(projects, '-Users-dev-Code-alerts', SESSION, 'subagents'))
  })
})
