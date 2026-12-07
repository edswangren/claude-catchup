import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptOrigin, Register } from 'claude-code'

import type { Reply, Turn } from '../types'

const PANE = 'catchup'
// The list keeps the newest this many turns; older ones fall off.
const MAX_TURNS = 100
// Turns this far apart get the pause shown between them.
const LONG_PAUSE = 10 * 60_000

// Bump the tag whenever Turn's fields change: a value an earlier version stored
// is then read as empty instead of being misread.
const turns = atom({ plugin: 'catchup', key: 'turns' } as const, [] as Turn[], { shape: 'turns-3' })

const save = ($: EngineInterface, change: (list: Turn[]) => Turn[]) =>
  update($, turns, list => change(list).slice(-MAX_TURNS))

// ---------- helpers (exported for tests) ----------

export const blockText = (content: readonly { type: string; text?: string }[]) =>
  content
    .map(block => (block.type === 'text' ? (block.text ?? '') : ''))
    .join('\n')
    .trim()

// A message as one plain line: markdown marks at line starts, emphasis and code
// ticks dropped, whitespace collapsed. A slash command reads as typed.
export const oneLine = (text: string) => {
  const name = text.match(/<command-name>\s*\/?([^<]*?)\s*<\/command-name>/)?.[1]
  if (name !== undefined) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? ''
    return `/${name.split(':').pop()} ${args}`.replace(/\s+/g, ' ').trim()
  }
  return text
    .split('\n')
    .map(line => line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/, ''))
    .join(' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Terminal cells a character takes: 2 for CJK and emoji, 0 for combining marks.
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u
const ZERO = /[\u0300-\u036F\u200B-\u200F\uFE00-\uFE0F]/u
const cellsOf = (ch: string) => (ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1)
export const cells = (text: string) => Array.from(text).reduce((sum, ch) => sum + cellsOf(ch), 0)

// Cut to `room` cells with an ellipsis.
export const fit = (text: string, room: number) => {
  const flat = text || '(no text)'
  if (cells(flat) <= room) return flat
  let out = ''
  let used = 0
  for (const ch of flat) {
    const w = cellsOf(ch)
    if (used + w > Math.max(0, room - 1)) break
    out += ch
    used += w
  }
  return out + '…'
}

// A pause between turns, as `25m` or `1h05m`.
export const pause = (ms: number) => {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

// 24-hour local time, as `09:05`.
export const clockTime = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// A duration, as `38s`, `4m12s` or `1h05m`.
export const span = (ms: number) => {
  const s = Math.round(ms / 1000)
  const m = Math.floor(s / 60)
  if (s < 60) return `${s}s`
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

// Whether a message is the person's own, by where the engine says it came
// from: typed, from Remote Control, an SDK host, a Slack ping, or a plugin
// sending it as theirs. An agent's, a background task's, another session's or
// a schedule's message is not.
export const isPersons = (origin: PromptOrigin) =>
  origin.kind === 'composer' ||
  origin.kind === 'bridge' ||
  origin.kind === 'sdk' ||
  origin.kind === 'slack-ping' ||
  (origin.kind === 'plugin' && origin.asUser === true)

// The tags a message that isn't the person's arrives wrapped in. Only the
// fallback: for a turn whose prompt.submit never reached the mod (another
// plugin passed it on past this one), and for a list rebuilt after a resume,
// where the rows don't say who sent them.
const FRAMED = /^\s*<(agent-message|task-notification|teammate-message)\b/
export const isFramed = (text: string) => FRAMED.test(text)

// The end of a turn's header: `working…` while it runs, then its length, after
// `✗` if it was interrupted or `!` if it ended on an error or refusal.
export const tail = (turn: Turn, isRunning: boolean) => {
  if (isRunning) return 'working…'
  if (turn.tookMs === undefined) return ''
  const mark = turn.ended === 'aborted' ? '✗ ' : turn.ended === 'error' || turn.ended === 'refusal' ? '! ' : ''
  return mark + span(turn.tookMs)
}

// After a resume the list is rebuilt from the conversation: Claude's text rows,
// grouped into turns at each message the person typed (a user row with text
// and no tool results, not wrapped as an agent's or a task's). Times aren't
// known for these.
type Row = { role: 'user' | 'assistant'; text: string; uuid?: string; toolResults?: readonly unknown[] }
export const rebuild = (rows: readonly Row[]): Turn[] => {
  const out: Turn[] = []
  for (const row of rows) {
    if (row.role === 'user') {
      if (row.text.trim() !== '' && (row.toolResults?.length ?? 0) === 0 && !isFramed(row.text)) {
        out.push({ id: `r-${row.uuid ?? out.length}`, prompt: { uuid: row.uuid, text: row.text }, replies: [] })
      }
      continue
    }
    if (row.text.trim() === '' || row.uuid === undefined) continue
    if (out.length === 0) out.push({ id: 'r-start', replies: [] })
    out[out.length - 1]!.replies.push({ uuid: row.uuid, text: row.text.trim() })
  }
  return out
}

// ---------- the list ----------

const addReply = async ($: EngineInterface, reply: Reply) => {
  await save($, list => {
    if (list.some(turn => turn.replies.some(one => one.uuid === reply.uuid))) return list
    const last = list.at(-1)
    // Text before any turn.start was heard (the mod loaded mid-turn) opens a turn of its own.
    if (last === undefined) return [{ id: `t-${reply.uuid}`, replies: [reply] }]
    return list.with(-1, { ...last, replies: [...last.replies, reply] })
  })
  // Show the new text: the whole of a short one, the top of a long one. Refused
  // while the pane is closed.
  scrollTo($, reply.uuid)
}

// Reads the rows written since the turn's cursor and adds any text of Claude's
// not listed yet. It doesn't rely on seeing each row as it's stored (an
// organization's plugin may pass that event on past this one), so it catches up
// whatever was missed, and moves the cursor on.
const catchUp = async ($: EngineInterface) => {
  const turn = (await read($, turns)).at(-1)
  if (turn?.cursor === undefined) return
  const rows = await $.session.messages({ after: turn.cursor })
  if ('deny' in rows || rows.length === 0) return
  const found = rows.flatMap(row =>
    row.role === 'assistant' && row.uuid !== undefined && row.text.trim() !== '' ? [{ uuid: row.uuid, text: row.text.trim() }] : [],
  )
  const cursor = rows.at(-1)?.uuid ?? turn.cursor
  await save($, list => {
    const i = list.findIndex(one => one.id === turn.id)
    const now = list[i]
    if (now === undefined) return list
    const fresh = found.filter(one => !now.replies.some(had => had.uuid === one.uuid))
    return list.with(i, { ...now, cursor, replies: [...now.replies, ...fresh] })
  })
  const newest = found.at(-1)
  if (newest !== undefined) scrollTo($, newest.uuid)
}

const scrollTo = ($: EngineInterface, uuid: string) =>
  $.clock.after(100, () => void $.ui.scroll({ in: PANE, to: { key: `r-${uuid}` }, block: 'nearest' }).catch(() => undefined))

export const register: Register = on => {
  // Whether each recent submission was the person's, by its text, as
  // prompt.submit heard it: turn.start doesn't say who sent its message.
  const heard = new Map<string, boolean>()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'catchup',
      description: 'Toggle a timeline of your messages and what Claude said back; press a line to jump to it',
    })
    const done = await next(e)
    // A resumed conversation: rebuild what it holds.
    if ((await read($, turns)).length === 0) {
      const rows = await $.session.messages({ last: 1000 })
      if (!('deny' in rows)) {
        const rebuilt = rebuild(rows)
        if (rebuilt.length > 0) await save($, () => rebuilt)
      }
    }
    return done
  })

  // /clear starts a new conversation, so the list starts over.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') await save($, () => [])
    return next(e)
  })

  on('command.run', { command: 'catchup' }, async $ => {
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
      await $.ui.close({ id: PANE })
      return { text: 'Closed the catch-up pane.' }
    }
    const opened = await $.ui.open({ id: PANE, title: 'Catch-up' })
    // Open at the newest text. The pane's body takes scrolls a moment after it
    // is placed, so try a few times.
    for (let tries = 0; opened.isPlaced && tries < 10; tries++) {
      if ((await $.ui.scroll({ in: PANE, to: 'end' })).deny === undefined) break
      await $.clock.sleep(20)
    }
    return { text: 'Opened the catch-up pane.' }
  })

  // Notes who sent each message, for turn.start. Changes nothing.
  on('prompt.submit', ($, e, next) => {
    heard.delete(e.text.trim())
    heard.set(e.text.trim(), isPersons(e.origin))
    for (const key of heard.keys()) if (heard.size > 20) heard.delete(key)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const at = await $.clock.now()
      // The newest row there is now is the message that started the turn: listed
      // as the turn's row, and where the catch-up reads on from. A failed read
      // costs only that, never the turn itself.
      const newest = await $.session.messages({ last: 1 }).catch(() => ({ deny: 'unread' }) as const)
      const row = 'deny' in newest ? undefined : newest.at(-1)
      const cursor = row?.uuid
      const isTyped = row?.role === 'user' && row.text.trim() !== '' && (row.toolResults?.length ?? 0) === 0
      const prompt = isTyped ? { uuid: row.uuid, text: row.text } : e.text.trim() !== '' ? { text: e.text } : undefined
      // Who sent it: the engine's word where prompt.submit heard it, else its tag.
      const said = heard.get(e.text.trim()) ?? (prompt === undefined ? undefined : heard.get(prompt.text.trim()))
      const isTheirs = prompt === undefined || (said ?? !isFramed(prompt.text))
      await save($, list => {
        if (list.some(turn => turn.id === e.turnId || turn.runs?.includes(e.turnId))) return list
        const last = list.at(-1)
        // A message that isn't the person's opens no row of its own: what Claude
        // says to it goes on under the person's last message.
        if (!isTheirs && last !== undefined) {
          return list.with(-1, { ...last, cursor: cursor ?? last.cursor, runs: [...(last.runs ?? []), e.turnId], running: e.turnId })
        }
        return [...list, { id: e.turnId, at, cursor, prompt: isTheirs ? prompt : undefined, replies: [] }]
      })
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Each text block Claude writes on the main conversation, once stored, with
  // the row id the transcript draws it under. Changes nothing.
  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    if (e.agentId !== undefined || e.door !== 'response' || stored.deny !== undefined) return stored
    if (stored.message.type !== 'assistant') return stored
    const text = blockText(stored.message.content)
    if (text !== '') await addReply($, { uuid: stored.uuid, text })
    return stored
  }).catch(($, e, next) => next(e))

  // Text Claude wrote before a tool call shows as the call starts, so it's in the
  // pane before that tool's output scrolls it away. One read of the new rows; a
  // failure never holds up the call.
  on('tool.call', async ($, e, next) => {
    if (e.agentId === undefined) await catchUp($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await catchUp($).catch(() => undefined)
      const endedAt = await $.clock.now()
      await save($, list => {
        const i = list.findIndex(turn => turn.id === e.turnId || turn.running === e.turnId)
        const turn = list[i]
        if (turn === undefined) return list
        // A folded run adds its time to the turn it joined.
        if (turn.running === e.turnId) {
          const { running: _, ...rest } = turn
          return list.with(i, { ...rest, tookMs: (turn.tookMs ?? 0) + e.durationMs, ended: e.reason, endedAt })
        }
        if (turn.tookMs !== undefined) return list
        return list.with(i, { ...turn, tookMs: e.durationMs, ended: e.reason, endedAt })
      })
    }
    return done
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const all = await read($, turns)
    const list = all.filter(turn => turn.prompt !== undefined || turn.replies.length > 0)
    if (list.length === 0) return <Text dimColor>Nothing yet. Your messages and Claude's replies list here.</Text>

    const columns = Math.max(16, e.props.bodyColumns)
    const newest = all.at(-1)
    const runningId = newest !== undefined && (newest.tookMs === undefined || newest.running !== undefined) ? newest.id : undefined
    const replies = list.reduce((sum, turn) => sum + turn.replies.length, 0)
    const working = list.reduce((sum, turn) => sum + (turn.tookMs ?? 0), 0)

    const jumpTo = (uuid: string | undefined) => async () => {
      if (uuid === undefined) return void $.ui.toast("That message isn't in the transcript to jump to.")
      const moved = await $.ui.scroll({ to: { requestId: uuid }, block: 'start' })
      if (moved.deny !== undefined) $.ui.toast(`Couldn't jump there: ${moved.deny}`)
    }

    const rows = list.flatMap((turn, t) => {
      const isLatest = t === list.length - 1
      const isRunning = turn.id === runningId
      // The turn's row: your message, the time on the left, how long it took on the right.
      const time = turn.at === undefined ? '--:--' : clockTime(turn.at)
      const end = tail(turn, isRunning)
      const label = fit(oneLine(turn.prompt?.text ?? '(no message)'), columns - 8 - (end === '' ? 0 : cells(end) + 3))
      const head = (
        <Box key={`p-${turn.id}`} flexDirection="row">
          <Text color={isLatest ? 'claude' : 'subtle'}>{`${time} ${isLatest ? '●' : '•'} `}</Text>
          <Button key={`bp-${turn.id}`} plain label={label} hover={{ color: 'claude' }} onPress={jumpTo(turn.prompt?.uuid ?? turn.replies[0]?.uuid)} />
          {end !== '' && <Text color="subtle">{` ${'·'.repeat(Math.max(1, columns - 8 - cells(label) - cells(end) - 2))} ${end}`}</Text>}
        </Box>
      )
      // Each piece of text Claude wrote in the turn, one line each.
      const branches = turn.replies.map((reply, r) => (
        <Box key={`r-${reply.uuid}`} flexDirection="row">
          <Text color="subtle">{r === turn.replies.length - 1 && !isRunning ? '      └─ ' : '      ├─ '}</Text>
          <Button key={`br-${reply.uuid}`} plain label={fit(oneLine(reply.text), columns - 9)} hover={{ color: 'claude' }} onPress={jumpTo(reply.uuid)} />
        </Box>
      ))
      if (t === 0) return [head, ...branches]
      // The rail between turns, with a long pause marked on it.
      const before = list[t - 1]!
      const idle = turn.at === undefined || before.at === undefined ? 0 : turn.at - (before.endedAt ?? before.at + (before.tookMs ?? 0))
      const rail = (
        <Box key={`g-${turn.id}`}>
          <Text color="subtle">{idle >= LONG_PAUSE ? `      ┆ ${pause(idle)}` : '      │'}</Text>
        </Box>
      )
      return [rail, head, ...branches]
    })

    return (
      // Docked, it fills the pane so the footer sits at the bottom under a short list.
      <Box flexDirection="column" minHeight={e.props.placement === 'dock' ? e.props.scroll.bodyRows : undefined}>
        {rows}
        <Box key="spacer" flexGrow={1} />
        <Box key="rule">
          <Text color="subtle">{'─'.repeat(columns)}</Text>
        </Box>
        <Box key="footer">
          <Text>
            <Text bold>{`${list.length} turn${list.length === 1 ? '' : 's'}`}</Text>
            <Text color="inactive">{` · ${replies} repl${replies === 1 ? 'y' : 'ies'}${working > 0 ? ` · ${span(working)} working` : ''}`}</Text>
          </Text>
        </Box>
      </Box>
    )
  })
}
