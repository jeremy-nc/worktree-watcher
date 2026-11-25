import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { SessionSummaries, SummaryOutcome } from '../application/sessionSummaries'
import { Worktree } from '../domain/model'
import { SummaryRecord } from '../domain/sessionDigest'
import { FsSummaryStore } from '../infrastructure/fsSummaryStore'

const SESSION = 'c0ce034b-df8a-4aef-9aca-e7a6cf3906b2'
const NOW = new Date(2026, 10, 26, 9, 30).getTime()

function transcriptOf(lines: number): string {
  const entries = []
  for (let index = 0; index < lines; index++) {
    entries.push(JSON.stringify({ type: 'user', timestamp: new Date(2026, 10, 25, 9, index).toISOString(), message: { content: `prompt ${index}` } }))
  }
  return entries.join('\n')
}

class FakeReader {
  text = transcriptOf(3)
  async transcript(sessionId: string): Promise<{ text: string; bytes: number } | undefined> {
    return sessionId === SESSION ? { text: this.text, bytes: Buffer.byteLength(this.text) } : undefined
  }
}

class FakeSummariser {
  readonly prompts: string[] = []
  async summarise(prompt: string): Promise<string> {
    this.prompts.push(prompt)
    return `Nothing needed from you. Summary ${this.prompts.length}.`
  }
}

describe('SessionSummaries', () => {
  let metadataPath: string
  let reader: FakeReader
  let summariser: FakeSummariser
  let summaries: SessionSummaries
  let worktree: Worktree

  beforeEach(async () => {
    metadataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ww-summary-'))
    reader = new FakeReader()
    summariser = new FakeSummariser()
    summaries = new SessionSummaries(reader, summariser, new FsSummaryStore(), { windowMs: () => 36 * 3_600_000, now: () => NOW })
    worktree = {
      absolutePath: '/Users/dev/Code/x.worktrees/a',
      folderPath: 'a',
      branch: 'a',
      isMain: false,
      claudeSessions: [{ id: SESSION }],
      metadataPath
    }
  })

  afterEach(async () => {
    await fs.rm(metadataPath, { recursive: true, force: true })
  })

  describe('the first ask', () => {
    let outcome: SummaryOutcome

    beforeEach(async () => {
      outcome = await summaries.summarise(worktree)
    })

    it('writes a summary from a digest, with its times, and keeps it with the worktree', async () => {
      assert.equal(outcome.kind, 'summarised')
      const record = (outcome as { record: SummaryRecord }).record
      assert.equal(record.summary, 'Nothing needed from you. Summary 1.')
      assert.equal(record.writtenAt, new Date(NOW).toISOString())
      assert.equal(record.coversTo, new Date(2026, 10, 25, 9, 2).toISOString())
      assert.match(summariser.prompts[0], /prompt 2/)
      assert.doesNotMatch(summariser.prompts[0], /"type":"user"/)
      await fs.stat(path.join(metadataPath, 'worktree-watcher', 'summary.md'))
    })
  })

  describe('asking again while the transcript has not changed', () => {
    let outcome: SummaryOutcome

    beforeEach(async () => {
      await summaries.summarise(worktree)
      outcome = await summaries.summarise(worktree)
    })

    it('answers from the cache without calling the model', () => {
      assert.equal(outcome.kind, 'cached')
      assert.equal(summariser.prompts.length, 1)
    })
  })

  describe('asking again after the transcript has grown', () => {
    let outcome: SummaryOutcome

    beforeEach(async () => {
      await summaries.summarise(worktree)
      reader.text = transcriptOf(5)
      outcome = await summaries.summarise(worktree)
    })

    it('writes a new summary', () => {
      assert.equal(outcome.kind, 'summarised')
      assert.equal(summariser.prompts.length, 2)
    })
  })

  describe('asking for a fresh one', () => {
    let outcome: SummaryOutcome

    beforeEach(async () => {
      await summaries.summarise(worktree)
      outcome = await summaries.summarise(worktree, true)
    })

    it('ignores the cache', () => {
      assert.equal(outcome.kind, 'summarised')
      assert.equal(summariser.prompts.length, 2)
    })
  })

  describe('a worktree with no session, or whose transcript is gone', () => {
    it('says so instead of summarising', async () => {
      assert.deepEqual(await summaries.summarise({ ...worktree, claudeSessions: [] }), { kind: 'no-session' })
      assert.deepEqual(await summaries.summarise({ ...worktree, claudeSessions: [{ id: 'missing' }] }), { kind: 'no-transcript' })
      assert.equal(summariser.prompts.length, 0)
    })
  })
})
