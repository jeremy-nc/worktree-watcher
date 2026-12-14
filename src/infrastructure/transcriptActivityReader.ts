import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { ActivityReader, ActivitySnapshot } from '../application/ports'
import { Activity, agentActivity, finishedBackgroundWork, parseActivity } from '../domain/activity'
import { TranscriptIndex } from './transcriptIndex'

/**
 * Only the end of a transcript matters, and they reach several megabytes — so
 * read a fixed tail rather than the file. A 7MB transcript then costs the same
 * as a 100KB one.
 */
const TAIL_BYTES = 64 * 1024

/**
 * A subagent not written to for this long is taken as gone. One that crashed
 * leaves a transcript that reads as mid-task forever; past this, it stops
 * counting as at work.
 */
const AGENT_QUIET_MS = 30 * 60 * 1000

const AGENT_FILE = /^agent-([0-9a-z]+)\.jsonl$/

export class TranscriptActivityReader implements ActivityReader {
  constructor(
    private readonly index: TranscriptIndex,
    private readonly now: () => number = Date.now
  ) {}

  async read(sessionId: string): Promise<ActivitySnapshot> {
    const file = await this.index.locate(sessionId)
    if (!file) {
      return {}
    }
    const directory = path.dirname(file)
    const tail = await readTail(file)
    if (!tail) {
      return { directory }
    }
    const parsed = parseActivity(tail.text, os.homedir())
    const agentsDirectory = path.join(directory, sessionId, 'subagents')
    const agents = await this.agents(agentsDirectory, finishedBackgroundWork(tail.text))
    return {
      directory,
      activity: parsed ? { ...parsed, at: tail.modifiedAt } : undefined,
      ...(agents && { agents: agents, agentsDirectory })
    }
  }

  /** Undefined when the session has never started a subagent. */
  private async agents(directory: string, finished: ReadonlySet<string>): Promise<Activity[] | undefined> {
    let names: string[]
    try {
      names = await fs.readdir(directory)
    } catch {
      return undefined
    }
    const agents = await Promise.all(
      names.map(async (name) => {
        const agentId = AGENT_FILE.exec(name)?.[1]
        if (!agentId) {
          return undefined
        }
        const file = path.join(directory, name)
        const stats = await fs.stat(file).catch(() => undefined)
        if (!stats || this.now() - stats.mtimeMs > AGENT_QUIET_MS) {
          return undefined
        }
        const tail = await readTail(file)
        if (!tail) {
          return undefined
        }
        const toolUseId = await readToolUseId(path.join(directory, `agent-${agentId}.meta.json`))
        const parsed = agentActivity(tail.text, { agentId, toolUseId }, finished, os.homedir())
        return parsed ? { ...parsed, at: tail.modifiedAt } : undefined
      })
    )
    return agents.filter((agent): agent is Activity => agent !== undefined)
  }
}

async function readTail(file: string): Promise<{ text: string; modifiedAt: number } | undefined> {
  let handle
  try {
    handle = await fs.open(file, 'r')
    const { size, mtimeMs } = await handle.stat()
    const start = Math.max(0, size - TAIL_BYTES)
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES))
    await handle.read(buffer, 0, buffer.length, start)
    return { text: buffer.toString('utf8'), modifiedAt: mtimeMs }
  } catch {
    return undefined
  } finally {
    await handle?.close()
  }
}

/** The launch's tool use id, which a completion notice in the parent names. */
async function readToolUseId(metaFile: string): Promise<string | undefined> {
  try {
    const meta = JSON.parse(await fs.readFile(metaFile, 'utf8')) as { toolUseId?: unknown }
    return typeof meta.toolUseId === 'string' ? meta.toolUseId : undefined
  } catch {
    return undefined
  }
}
