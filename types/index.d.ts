// One block of text Claude wrote: a row of the transcript.
export type Reply = {
  // The transcript row's id: what a press scrolls back to.
  uuid: string
  // The text, markdown, as Claude wrote it.
  text: string
}

// One turn of the conversation and the text Claude wrote in it.
export type Turn = {
  id: string
  // When it started, epoch ms; absent on turns rebuilt after a resume.
  at?: number
  // The person's message that started it: its row id (to jump to) and words.
  prompt?: { uuid?: string; text: string }
  replies: Reply[]
  // The last conversation row read for this turn: a catch-up reads on from it.
  cursor?: string
  // How long the turn took and how it ended, once it has.
  tookMs?: number
  ended?: 'answer' | 'aborted' | 'refusal' | 'error'
  // Later turns folded into this one because a message that wasn't the
  // person's started them (an agent's, a background task's): their ids, the
  // one still running, and when the last of them ended. tookMs counts them.
  runs?: string[]
  running?: string
  endedAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    catchup: { turns: Shaped<Turn[]> }
  }
}
