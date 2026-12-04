import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { NextActionJobs, NextActionsJob } from '../application/nextActionJobs'
import { Worktree } from '../domain/model'

const ANSWER = JSON.stringify([{ label: 'Push', why: 'Two commits wait.', instruction: 'Push the branch.' }])

function worktree(name: string, sessionId = `session-${name}`): Worktree {
  return {
    absolutePath: `/Users/dev/Code/x.worktrees/${name}`,
    folderPath: name,
    branch: name,
    isMain: false,
    claudeSessions: sessionId ? [{ id: sessionId }] : []
  }
}

/** A runner whose answers are released by the test, one per call, in order. */
class HeldRunner {
  readonly prompts: string[] = []
  private readonly pending: ((answer: string) => void)[] = []
  run(prompt: string): Promise<string> {
    this.prompts.push(prompt)
    return new Promise((resolve) => this.pending.push(resolve))
  }
  answer(index: number, text = ANSWER): void {
    this.pending[index](text)
  }
}

const transcripts = {
  async transcript(sessionId: string) {
    if (sessionId === 'missing') {
      return undefined
    }
    const text = JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: `work in ${sessionId}` } })
    return { text, bytes: text.length }
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('NextActionJobs', () => {
  let runner: HeldRunner
  let jobs: NextActionJobs

  beforeEach(() => {
    runner = new HeldRunner()
    jobs = new NextActionJobs(transcripts, runner, { windowMs: () => 86_400_000, concurrency: 2 })
  })

  describe('an ask that is answered', () => {
    let settled: NextActionsJob | undefined
    let whileRunning: NextActionsJob | undefined

    beforeEach(async () => {
      const asked = jobs.ask(worktree('a'), async () => ({ unpushedCommits: 2 }))
      whileRunning = jobs.get(worktree('a').absolutePath)
      await settle()
      runner.answer(0)
      settled = await asked
    })

    it('shows as running, then waits on the row with the actions and the session to send them to', () => {
      assert.deepEqual(whileRunning, { kind: 'running' })
      assert.equal(settled?.kind, 'ready')
      assert.deepEqual(jobs.get(worktree('a').absolutePath), settled)
      assert.equal((settled as { sessionId: string }).sessionId, 'session-a')
      assert.match(runner.prompts[0], /commits not pushed: 2/)
    })
  })

  describe('asking again before the first answer arrives', () => {
    let first: NextActionsJob | undefined
    let second: NextActionsJob | undefined

    beforeEach(async () => {
      const firstAsk = jobs.ask(worktree('a'), async () => ({}))
      await settle()
      const secondAsk = jobs.ask(worktree('a'), async () => ({}))
      await settle()
      runner.answer(1, JSON.stringify([{ label: 'Newer', instruction: 'Newer.' }]))
      second = await secondAsk
      runner.answer(0, JSON.stringify([{ label: 'Older', instruction: 'Older.' }]))
      first = await firstAsk
    })

    it('keeps the newest answer and drops the late older one', () => {
      assert.equal(first, undefined)
      assert.equal(second?.kind, 'ready')
      const job = jobs.get(worktree('a').absolutePath)
      assert.equal(job?.kind === 'ready' && job.actions[0].label, 'Newer')
    })
  })

  describe('three rows asked at once', () => {
    let startedBeforeAnyAnswer: number

    beforeEach(async () => {
      const asks = ['a', 'b', 'c'].map((name) => jobs.ask(worktree(name), async () => ({})))
      await settle()
      startedBeforeAnyAnswer = runner.prompts.length
      runner.answer(0)
      await asks[0]
      await settle()
      runner.answer(1)
      runner.answer(2)
      await Promise.all(asks)
    })

    it('runs two at a time and queues the third', () => {
      assert.equal(startedBeforeAnyAnswer, 2)
      assert.equal(runner.prompts.length, 3)
      assert.deepEqual(['a', 'b', 'c'].map((name) => jobs.get(worktree(name).absolutePath)?.kind), ['ready', 'ready', 'ready'])
    })
  })

  describe('a worktree with no session, a lost transcript, or an unusable answer', () => {
    let outcomes: (NextActionsJob | undefined)[]

    beforeEach(async () => {
      const unusable = jobs.ask(worktree('c'), async () => ({}))
      await settle()
      runner.answer(0, 'Push it, I reckon.')
      outcomes = [
        await jobs.ask(worktree('a', ''), async () => ({})),
        await jobs.ask(worktree('b', 'missing'), async () => ({})),
        await unusable
      ]
    })

    it('settles as failed with a reason', () => {
      assert.deepEqual(outcomes.map((job) => job?.kind), ['failed', 'failed', 'failed'])
    })
  })

  describe('clearing a row', () => {
    beforeEach(async () => {
      const asked = jobs.ask(worktree('a'), async () => ({}))
      await settle()
      runner.answer(0)
      await asked
      jobs.clear(worktree('a').absolutePath)
    })

    it('removes its answer', () => {
      assert.equal(jobs.get(worktree('a').absolutePath), undefined)
    })
  })
})
