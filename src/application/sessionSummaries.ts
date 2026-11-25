import { Worktree } from '../domain/model'
import { DigestFocus, digestPrompt, extractDigest, SummaryRecord } from '../domain/sessionDigest'
import { SessionSummariser, SummaryStore, TranscriptReader } from './ports'

export type SummaryOutcome =
  | { readonly kind: 'summarised'; readonly record: SummaryRecord }
  | { readonly kind: 'cached'; readonly record: SummaryRecord }
  | { readonly kind: 'no-session' }
  | { readonly kind: 'no-transcript' }

/**
 * A plain-language note on where a worktree's session got to, written once
 * per change to its transcript and kept with the worktree.
 *
 * The summariser sees a digest of the transcript, never the transcript. A
 * summary is reused while the transcript is the same length it was when the
 * summary was written, so repeated asks cost nothing until the session moves.
 */
export class SessionSummaries {
  constructor(
    private readonly transcripts: TranscriptReader,
    private readonly summariser: SessionSummariser,
    private readonly store: SummaryStore,
    private readonly options: {
      readonly windowMs: () => number
      readonly focus?: (worktree: Worktree) => DigestFocus | undefined
      readonly home?: string
      readonly now?: () => number
    }
  ) {}

  async summarise(worktree: Worktree, force = false): Promise<SummaryOutcome> {
    const latest = worktree.claudeSessions[0]
    if (!latest) {
      return { kind: 'no-session' }
    }
    const transcript = await this.transcripts.transcript(latest.id)
    if (!transcript) {
      return { kind: 'no-transcript' }
    }

    const cached = worktree.metadataPath ? await this.store.read(worktree.metadataPath) : undefined
    if (
      !force &&
      cached &&
      cached.sessionId === latest.id &&
      cached.transcriptBytes === transcript.bytes
    ) {
      return { kind: 'cached', record: cached }
    }

    const now = (this.options.now ?? Date.now)()
    const digest = extractDigest(transcript.text, {
      sessionId: latest.id,
      since: now - this.options.windowMs(),
      focus: this.options.focus?.(worktree),
      home: this.options.home
    })
    const summary = await this.summariser.summarise(digestPrompt(digest))
    const record: SummaryRecord = {
      sessionId: latest.id,
      summary,
      writtenAt: new Date(now).toISOString(),
      ...(digest.to !== undefined && { coversTo: new Date(digest.to).toISOString() }),
      transcriptBytes: transcript.bytes
    }
    if (worktree.metadataPath) {
      await this.store.write(worktree.metadataPath, record)
    }
    return { kind: 'summarised', record }
  }
}
