import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { BranchState, describeState, nextActionsPrompt, parseNextActions } from '../domain/nextActions'
import { extractDigest } from '../domain/sessionDigest'

const ACTION = { label: 'Mark #723 ready', why: 'Bots are done.', instruction: 'Mark #723 ready for review.' }

describe('parseNextActions', () => {
  it('reads a bare JSON array', () => {
    assert.deepEqual(parseNextActions(JSON.stringify([ACTION])), [ACTION])
  })

  it('reads one wrapped in a code fence or prose', () => {
    assert.deepEqual(parseNextActions('Here you go:\n```json\n' + JSON.stringify([ACTION]) + '\n```'), [ACTION])
  })

  it('drops entries without a label, and keeps at most three', () => {
    const answer = JSON.stringify([{ instruction: 'No label' }, ACTION, ACTION, ACTION, ACTION])
    assert.equal(parseNextActions(answer).length, 3)
  })

  it('keeps an action for the engineer alone, with no instruction to type', () => {
    assert.deepEqual(parseNextActions(JSON.stringify([{ label: 'Ask Ben to re-approve #724', why: 'It blocks #723.' }])), [
      { label: 'Ask Ben to re-approve #724', why: 'It blocks #723.' }
    ])
  })

  it('tolerates a missing reason', () => {
    assert.deepEqual(parseNextActions(JSON.stringify([{ label: 'Push', instruction: 'Push it.' }])), [
      { label: 'Push', why: '', instruction: 'Push it.' }
    ])
  })

  it('gives nothing for an answer that is not an array of actions', () => {
    assert.deepEqual(parseNextActions('I think you should push.'), [])
    assert.deepEqual(parseNextActions('[not json]'), [])
  })
})

describe('nextActionsPrompt', () => {
  let prompt: string

  beforeEach(() => {
    const state: BranchState = {
      dirtyFiles: 0,
      sync: { kind: 'no-remote-branch', unpushed: 2 },
      pullRequest: { number: 723, state: 'draft', checks: 'pending', review: 'review-required', botThreads: 1 },
      build: 'failure'
    }
    const transcript = JSON.stringify({
      type: 'user',
      timestamp: new Date(2026, 11, 4, 9).toISOString(),
      message: { content: 'prune the stale mappings' }
    })
    prompt = nextActionsPrompt(extractDigest(transcript, { sessionId: 's', since: 0 }), state)
  })

  it('asks for at most three actions as a JSON array', () => {
    assert.match(prompt, /between one and 3 next actions/)
    assert.match(prompt, /only a JSON array/)
  })

  it("gives the branch's state and the session's facts", () => {
    assert.match(prompt, /compared with the remote branch: the branch has never been pushed; 2 commits exist only here/)
    assert.match(prompt, /pull request #723: draft/)
    assert.match(prompt, /unresolved bot review threads: 1/)
    assert.match(prompt, /latest TeamCity build: failure/)
    assert.match(prompt, /"prune the stale mappings"/)
  })
})

describe('describeState', () => {
  it('says when there is no pull request and leaves out what is unknown', () => {
    assert.deepEqual(describeState({}), ['- no pull request'])
  })
})

