import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Activity, activityIn, commandDirectory, commandTag, parseActivity } from '../domain/activity'

const HOME = '/Users/dev'
const WORKTREE = '/Users/dev/Code/widget-service.worktrees/feature/ABC-1'

function entry(value: Record<string, unknown>): string {
  return JSON.stringify(value)
}

function bash(command: string, cwd = WORKTREE): string {
  return entry({
    type: 'assistant',
    cwd,
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] }
  })
}

const assistantTool = bash('ls')
const assistantText = entry({
  type: 'assistant',
  message: { content: [{ type: 'text' }] }
})
const askUserQuestion = entry({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name: 'AskUserQuestion' }] }
})
const userPrompt = entry({ type: 'user', message: { content: 'do the thing' } })
const toolResult = entry({
  type: 'user',
  message: { content: [{ type: 'tool_result' }] }
})

describe('parseActivity', () => {
  it('names the tool being run, and where', () => {
    assert.deepEqual(parseActivity(assistantTool, HOME), { label: 'running Bash', directory: WORKTREE })
  })

  it('names a recognised command instead of the tool', () => {
    assert.equal(parseActivity(bash('./gradlew detekt'), HOME)?.label, 'running detekt')
  })

  it('reports idle once the assistant has finished its turn', () => {
    assert.deepEqual(parseActivity(assistantText), { label: 'idle' })
  })

  it('reports a blocking tool as waiting for you, not as running', () => {
    assert.equal(parseActivity(askUserQuestion)?.label, 'waiting for you · AskUserQuestion')
  })

  it('still reports an ordinary tool as running', () => {
    const other = entry({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } })
    assert.deepEqual(parseActivity(other), { label: 'running Read' })
  })

  it('stops waiting for you once the answer comes back', () => {
    assert.equal(parseActivity([askUserQuestion, toolResult].join('\n'))?.label, 'working')
  })

  it('reports thinking after a prompt', () => {
    assert.equal(parseActivity(userPrompt)?.label, 'thinking')
  })

  it('reports working, with no directory, once a command has finished', () => {
    assert.deepEqual(parseActivity([bash('./gradlew detekt'), toolResult].join('\n'), HOME), { label: 'working' })
  })

  it('uses the last entry, not the first', () => {
    assert.equal(parseActivity([userPrompt, assistantTool].join('\n'))?.label, 'running Bash')
    assert.equal(parseActivity([assistantTool, assistantText].join('\n'))?.label, 'idle')
  })

  it('skips entries that carry no activity', () => {
    const transcript = [assistantTool, entry({ type: 'ai-title', aiTitle: 'x' }), entry({ type: 'mode' })]
    assert.equal(parseActivity(transcript.join('\n'))?.label, 'running Bash')
  })

  it('tolerates a tail that begins mid-line', () => {
    assert.equal(parseActivity(`{"type":"assist\n${assistantTool}`)?.label, 'running Bash')
  })

  it('tolerates a half-written final line from a live session', () => {
    assert.equal(parseActivity(`${assistantTool}\n{"type":"ass`)?.label, 'running Bash')
  })

  it('is undefined when nothing in the tail says anything', () => {
    assert.equal(parseActivity(entry({ type: 'mode' })), undefined)
    assert.equal(parseActivity(''), undefined)
  })
})

describe('parseActivity with a background command', () => {
  const started = entry({
    type: 'assistant',
    cwd: WORKTREE,
    message: {
      content: [
        { type: 'tool_use', id: 'toolu_bg1', name: 'Bash', input: { command: './gradlew test detekt', run_in_background: true } }
      ]
    }
  })
  const startedResult = entry({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_bg1', content: 'Command running in background with ID: bpxpceczb.' }] }
  })
  const prose = entry({ type: 'assistant', message: { content: [{ type: 'text', text: 'Tests are running in the background.' }] } })
  const finished = entry({
    type: 'user',
    message: { content: '<task-notification>\n<task-id>bpxpceczb</task-id>\n<tool-use-id>toolu_bg1</tool-use-id>\n<status>completed</status>\n</task-notification>' }
  })
  const stopped = entry({
    type: 'user',
    message: { content: [{ type: 'text', text: '<task-notification><tool-use-id>toolu_bg1</tool-use-id><status>stopped</status></task-notification>' }] }
  })

  it('keeps reporting the command while the session writes prose', () => {
    assert.deepEqual(parseActivity([started, startedResult, prose].join('\n'), HOME), {
      label: 'running detekt + tests',
      directory: WORKTREE
    })
  })

  it('lets go of it once its notification arrives, completed or stopped', () => {
    assert.equal(parseActivity([started, startedResult, prose, finished].join('\n'), HOME)?.label, 'thinking')
    assert.equal(parseActivity([started, startedResult, prose, stopped, assistantText].join('\n'), HOME)?.label, 'idle')
  })

  it('still puts a question to you ahead of it', () => {
    assert.equal(parseActivity([started, startedResult, askUserQuestion].join('\n'), HOME)?.label, 'waiting for you · AskUserQuestion')
  })
})

describe('commandTag', () => {
  it('recognises detekt, tests and builds', () => {
    assert.equal(commandTag('cd /x && ./gradlew detekt'), 'detekt')
    assert.equal(commandTag('npm test'), 'tests')
    assert.equal(commandTag('node --test out/test/*.test.js'), 'tests')
    assert.equal(commandTag('pytest -q'), 'tests')
    assert.equal(commandTag('./gradlew build'), 'build')
  })

  it('names at most two, in a fixed order', () => {
    assert.equal(commandTag('./gradlew test detekt build'), 'detekt + tests')
  })

  it('leaves everything else unnamed', () => {
    assert.equal(commandTag('git log --oneline -5 | head'), undefined)
    assert.equal(commandTag('ls latest/'), undefined)
  })
})

describe('commandDirectory', () => {
  it('takes a leading cd, with or without quotes or a subshell', () => {
    assert.equal(commandDirectory('cd /Users/dev/Code/upside && ./gradlew detekt', WORKTREE, HOME), '/Users/dev/Code/upside')
    assert.equal(commandDirectory('(cd "/Users/dev/Code/a b" && npm test)', WORKTREE, HOME), '/Users/dev/Code/a b')
  })

  it('expands a leading tilde and drops a trailing slash', () => {
    assert.equal(commandDirectory('cd ~/Code/upside/ && ls', WORKTREE, HOME), '/Users/dev/Code/upside')
  })

  it('takes git -C', () => {
    assert.equal(commandDirectory('git -C /Users/dev/Code/upside status', WORKTREE, HOME), '/Users/dev/Code/upside')
  })

  it("falls back to the session's directory, including for a relative cd", () => {
    assert.equal(commandDirectory('./gradlew detekt', WORKTREE, HOME), WORKTREE)
    assert.equal(commandDirectory('cd src && ls', WORKTREE, HOME), WORKTREE)
  })
})

describe('activityIn', () => {
  const here: Activity = { label: 'running detekt', at: 2, directory: WORKTREE }
  const beneath: Activity = { label: 'running tests', at: 3, directory: `${WORKTREE}/service` }
  const elsewhere: Activity = { label: 'running build', at: 9, directory: '/Users/dev/Code/upside' }
  const lookalike: Activity = { label: 'running build', at: 9, directory: `${WORKTREE}-two` }
  const noCommand: Activity = { label: 'thinking', at: 9 }

  it('finds the newest command running in or beneath the directory', () => {
    assert.equal(activityIn(WORKTREE, [here, beneath, elsewhere, lookalike, noCommand]), beneath)
  })

  it('finds nothing when no command runs there', () => {
    assert.equal(activityIn(WORKTREE, [elsewhere, lookalike, noCommand]), undefined)
  })
})
