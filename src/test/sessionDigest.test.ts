import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import {
  digestPrompt,
  extractDigest,
  nextStepOf,
  parseSummary,
  serialiseSummary,
  SessionDigest,
  summaryFooter,
  SummaryRecord
} from '../domain/sessionDigest'

const SESSION = 'c0ce034b-df8a-4aef-9aca-e7a6cf3906b2'
const CWD = '/Users/dev/Code/offline-data-sync.worktrees/feature/DOS-464'

function at(hour: number, minute = 0, day = 25): string {
  return new Date(2026, 10, day, hour, minute).toISOString()
}

function user(text: string, timestamp: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'user', timestamp, cwd: CWD, message: { content: text }, ...extra })
}
function assistantText(text: string, timestamp: string): string {
  return JSON.stringify({ type: 'assistant', timestamp, cwd: CWD, message: { content: [{ type: 'text', text }] } })
}
function tool(name: string, input: Record<string, unknown>, timestamp: string): string {
  return JSON.stringify({ type: 'assistant', timestamp, cwd: CWD, message: { content: [{ type: 'tool_use', name, input }] } })
}

const transcript = [
  JSON.stringify({ type: 'ai-title', aiTitle: 'Jev skill evaluation and DOS quickest wins' }),
  user('start from the runbook', at(9, 12, 24)),
  tool('Edit', { file_path: `${CWD}/alerts.tf` }, at(9, 30, 24)),
  user('self-healing for the eventarc DLQ alerts', at(9, 12)),
  user('<ide_opened_file>something.kt</ide_opened_file>', at(9, 13)),
  user('[Request interrupted by user]', at(9, 14)),
  JSON.stringify({ type: 'user', timestamp: at(9, 15), isMeta: true, message: { content: 'injected' } }),
  tool('Edit', { file_path: `${CWD}/dlq_subscription.tf` }, at(9, 40)),
  tool('Bash', { command: './gradlew detekt test', description: 'Run detekt and the tests' }, at(9, 41)),
  tool('Bash', { command: 'git push -u origin feature/DOS-464', description: 'Push the branch' }, at(10, 0)),
  tool('Bash', { command: 'gh pr create --draft --title "x"', description: 'Raise the draft PR' }, at(10, 5)),
  tool('Bash', { command: 'ls -la', description: 'List files' }, at(10, 6)),
  assistantText('Opened #438 as a draft.', at(10, 6)),
  user("there's a general comment on the PR", at(16, 12)),
  assistantText('Which way do you want to go? If it’s A, I’ll make the change.', at(16, 41)),
  '{"type":"assist'
].join('\n')

describe('extractDigest', () => {
  let digest: SessionDigest

  beforeEach(() => {
    digest = extractDigest(transcript, { sessionId: SESSION, since: new Date(2026, 10, 25).getTime() })
  })

  it("keeps your own prompts from the period, in your words, and nothing injected", () => {
    assert.deepEqual(
      digest.prompts.map((p) => p.text),
      ['self-healing for the eventarc DLQ alerts', "there's a general comment on the PR"]
    )
  })

  it('notes the commands worth noting, with what they were for, and skips the rest', () => {
    assert.deepEqual(
      digest.commands.map((c) => c.text),
      ['ran detekt + tests (Run detekt and the tests)', 'pushed (Push the branch)', 'opened a pull request (Raise the draft PR)']
    )
  })

  it('lists files edited in the period only', () => {
    assert.deepEqual(digest.filesEdited, [`${CWD}/dlq_subscription.tf`])
  })

  it('keeps the last things said and sees an open question', () => {
    assert.equal(digest.lastSaid.length, 2)
    assert.match(digest.lastSaid[1].text, /Which way do you want to go/)
    assert.equal(digest.openQuestion, true)
  })

  it('carries the title, the directory and the period', () => {
    assert.equal(digest.title, 'Jev skill evaluation and DOS quickest wins')
    assert.equal(digest.cwd, CWD)
    assert.equal(digest.from, new Date(2026, 10, 25, 9, 12).getTime())
    assert.equal(digest.to, new Date(2026, 10, 25, 16, 41).getTime())
  })
})

describe('extractDigest on a quiet day', () => {
  it('falls back to the last few prompts so the note is not empty', () => {
    const digest = extractDigest(transcript, { sessionId: SESSION, since: new Date(2026, 10, 27).getTime() })
    assert.equal(digest.prompts.length, 3)
    assert.equal(digest.commands.length, 0)
  })
})

describe('digestPrompt', () => {
  it('gives the model the facts with their times and asks for the ask first', () => {
    const prompt = digestPrompt(extractDigest(transcript, { sessionId: SESSION, since: new Date(2026, 10, 25).getTime() }))
    assert.match(prompt, /starting with "To continue:"/)
    assert.match(prompt, /Wed 25 Nov 4:41 pm: "Which way/)
    assert.match(prompt, /Wed 25 Nov 10:05 am: opened a pull request/)
    assert.match(prompt, /Open question to the engineer: yes/)
    assert.doesNotMatch(prompt, /ide_opened_file/)
  })
})

describe('summary records', () => {
  const record: SummaryRecord = {
    sessionId: SESSION,
    summary: 'Harry reviewed the change.\n\nTo continue: choose A or B.',
    writtenAt: '2026-11-26T09:31:00.000Z',
    coversTo: '2026-11-25T05:41:00.000Z',
    transcriptBytes: 5036875
  }

  it('round-trip through the file format', () => {
    assert.deepEqual(parseSummary(serialiseSummary(record)), record)
  })

  it('reject anything that is not one', () => {
    assert.equal(parseSummary('just text'), undefined)
    assert.equal(parseSummary('---\nwrittenAt: x\n---\nno session id'), undefined)
  })

  it('give the next step as one line, or the opening when the note lost its shape', () => {
    assert.equal(nextStepOf(record.summary), 'To continue: choose A or B.')
    assert.equal(nextStepOf('\n\nFirst.\nStill first.\n\nSecond.'), 'First. Still first.')
  })

  it('say when they were written and what they cover', () => {
    const now = Date.parse('2026-11-26T09:33:00.000Z')
    assert.match(summaryFooter(record, now), /^Written 2m ago · covers to /)
  })
})
