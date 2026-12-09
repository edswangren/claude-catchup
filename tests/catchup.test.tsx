import { expect, test } from 'claude-code/testing'

import { clockTime, fit, oneLine, rebuild, span, tail } from '../hooks/register'

const PANE = {
  plugin: 'catchup',
  component: 'Pane',
  requestId: 'catchup',
  props: { title: 'Catch-up', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

const SURFACES = ['terminal', 'desktop'] as const

// The main conversation as the engine keeps it: `you` stores a row of the
// person's, `claude` one of Claude's. The mod reads it back by `last` and by
// `after` (a cursor row's id), as it does in a session.
const chat = (on: any) => {
  const rows: Record<string, unknown>[] = []
  on('session.messages', (_: unknown, e: { last?: number; after?: string }) => {
    if (e.last !== undefined) return { value: rows.slice(-e.last) as any }
    const i = rows.findIndex(row => row.uuid === e.after)
    return { value: (i < 0 ? [] : rows.slice(i + 1)) as any }
  })
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  return {
    you: (uuid: string, text: string, more: Record<string, unknown> = {}) => void rows.push({ role: 'user', text, uuid, toolUses: [], ...more }),
    claude: (uuid: string, text: string) => void rows.push({ role: 'assistant', text, uuid, toolUses: [] }),
  }
}

// The engine beneath the mod, for the events these tests raise.
const engine = (on: any) => {
  let now = Date.UTC(2026, 11, 2, 15, 0)
  on('clock.now', () => ({ value: (now += 60_000) }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('clock.after', () => ({ value: {} as any }))
}

const complete = (turnId: string, durationMs: number, reason: 'answer' | 'aborted' = 'answer') =>
  ({ turnId, durationMs, reason, isAborted: reason === 'aborted', answer: '' }) as const

test('an empty session says so', async $ => {
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ text: /Nothing yet/ })).toBeDefined()
    await ui.unmount()
  }
})

test("Claude's text is listed under its turn, timed when the turn ends", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  you('p1', 'fix it')
  await $.turn.start({ text: 'fix it', turnId: 't1' })
  claude('a1', 'Looking at the parser first.')
  claude('a2', 'Fixed: the off-by-one was in `split`.')
  await $.turn.complete(complete('t1', 38_000))
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ text: /Looking at the parser/ })).toBeDefined()
    expect(await ui.find({ text: /off-by-one/ })).toBeDefined()
    expect(await ui.find({ text: /38s/ })).toBeDefined()
    expect(await ui.find({ text: /1 turn · 2 replies/ })).toBeDefined()
    await ui.unmount()
  }
})

test('your message is the turn\'s row; each reply is one line under it', async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  you('p1', 'fix the login redirect')
  await $.prompt.submit({ text: 'fix the login redirect', origin: { kind: 'composer' }, wait: false })
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  claude('a1', '## Plan\n\n- **Looking** at the auth middleware first.\n- Then the callback.\n\nSECOND-PARAGRAPH-' + 'x'.repeat(200))
  await $.turn.complete(complete('t1', 252_000))
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ text: /fix the login redirect/ })).toBeDefined()
    expect(await ui.find({ text: /4m12s/ })).toBeDefined()
    const line = await ui.find({ text: /^Plan Looking at the auth middleware first\. .*…$/ })
    expect(line).toBeDefined()
    expect(await ui.find({ text: /x{100}/ })).toBeUndefined()
    await ui.unmount()
  }
})

test("text before a tool call shows as the call starts; the rest when the turn ends", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  on('tool.call', () => ({ result: {} }))
  you('p1', 'rename it')
  await $.turn.start({ text: 'rename it', turnId: 't1' })
  claude('a1', 'Before the edit: I will rename the field.')
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  const mid = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await mid.find({ text: /I will rename the field/ })).toBeDefined()
  await mid.unmount()
  you('r1', '', { toolResults: [{}] })
  claude('a2', 'All renamed; tests pass.')
  await $.turn.complete(complete('t1', 5_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /I will rename the field/ })).toBeDefined()
  expect(await ui.find({ text: /All renamed; tests pass/ })).toBeDefined()
  expect(await ui.find({ text: /1 turn · 2 replies/ })).toBeDefined()
  await ui.unmount()
})

const AGENT_MESSAGE = '<agent-message from="a1cdb">The revised preview is ready.</agent-message>'

// Your first turn, typed: 30s, one reply.
const firstTurn = async ($: any, { you, claude }: ReturnType<typeof chat>) => {
  you('p1', 'draft the tickets')
  await $.prompt.submit({ text: 'draft the tickets', origin: { kind: 'composer' }, wait: false })
  await $.turn.start({ text: 'draft the tickets', turnId: 't1' })
  claude('a1', 'Part A is done. Part B is drafting.')
  await $.turn.complete(complete('t1', 30_000))
}

test("an agent's message doesn't take a row: Claude's answer to it stays under your message", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  await firstTurn($, { you, claude })

  // The engine says who sent it; the text carries no tag to go by.
  you('p2', 'Preview ready at /tmp/preview.html')
  await $.prompt.submit({ text: 'Preview ready at /tmp/preview.html', origin: { kind: 'peer-send-message' }, wait: false })
  await $.turn.start({ text: 'Preview ready at /tmp/preview.html', turnId: 't2' })
  claude('a2', 'The revised preview is back.')
  const mid = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await mid.find({ text: /working…/ })).toBeDefined()
  await mid.unmount()
  await $.turn.complete(complete('t2', 24_000))
  // A repeated completion counts once.
  await $.turn.complete(complete('t2', 24_000))

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ text: /Preview ready at/ })).toBeUndefined()
    expect(await ui.find({ text: /draft the tickets/ })).toBeDefined()
    expect(await ui.find({ text: /The revised preview is back/ })).toBeDefined()
    expect(await ui.find({ text: /1 turn · 2 replies · 54s working/ })).toBeDefined()
    await ui.unmount()
  }
})

test("a background task's notification doesn't take a row", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  await firstTurn($, { you, claude })
  const note = '<task-notification><status>completed</status></task-notification>'
  you('p2', note)
  await $.prompt.submit({ text: note, origin: { kind: 'task-notification' }, wait: false })
  await $.turn.start({ text: note, turnId: 't2' })
  claude('a2', 'The task finished.')
  await $.turn.complete(complete('t2', 4_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /task-notification/ })).toBeUndefined()
  expect(await ui.find({ text: /1 turn · 2 replies · 34s working/ })).toBeDefined()
  await ui.unmount()
})

test("a turn no message of yours started takes no row, whatever its text", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  await firstTurn($, { you, claude })
  // Nothing tells the mod who sent it: no submission, no tag.
  you('p2', 'looks like something you could have typed')
  await $.turn.start({ text: 'looks like something you could have typed', turnId: 't2' })
  claude('a2', 'Answering it.')
  await $.turn.complete(complete('t2', 5_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /could have typed/ })).toBeUndefined()
  expect(await ui.find({ text: /1 turn · 2 replies/ })).toBeDefined()
  await ui.unmount()
})

test("your ! command takes a row as you typed it; its output doesn't", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  await firstTurn($, { you, claude })
  // A ! command raises no prompt.submit: its rows are all there is.
  you('b1', '<bash-input> git push origin main</bash-input>')
  you('b2', '<bash-stdout>To https://github.com/x/y.git</bash-stdout><bash-stderr></bash-stderr>')
  await $.turn.start({ text: '<bash-stdout>To https://github.com/x/y.git</bash-stdout><bash-stderr></bash-stderr>', turnId: 't2' })
  claude('a2', 'Pushed.')
  await $.turn.complete(complete('t2', 3_000))
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ text: /^! git push origin main$/ })).toBeDefined()
    expect(await ui.find({ text: /bash-stdout|github\.com/ })).toBeUndefined()
    expect(await ui.find({ text: /2 turns · 2 replies/ })).toBeDefined()
    await ui.unmount()
  }
})

test("your message that never got its own turn doesn't name the next one", async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  await firstTurn($, { you, claude })
  // A slash command answered locally: yours, but no turn follows it.
  await $.prompt.submit({ text: '/catchup', origin: { kind: 'composer' }, wait: false })
  // Then a ! command starts one.
  you('b1', '<bash-input>ls</bash-input>')
  you('b2', '<bash-stdout>README.md</bash-stdout>')
  await $.turn.start({ text: '<bash-stdout>README.md</bash-stdout>', turnId: 't2' })
  await $.turn.complete(complete('t2', 2_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /^! ls$/ })).toBeDefined()
  expect(await ui.find({ text: /README/ })).toBeUndefined()
  await ui.unmount()
})

test('a message you sent yourself keeps its row, whatever it looks like', async ($, on) => {
  engine(on)
  const { you, claude } = chat(on)
  await firstTurn($, { you, claude })
  you('p2', AGENT_MESSAGE)
  await $.prompt.submit({ text: AGENT_MESSAGE, origin: { kind: 'composer' }, wait: false })
  await $.turn.start({ text: AGENT_MESSAGE, turnId: 't2' })
  claude('a2', 'That is a pasted agent message.')
  await $.turn.complete(complete('t2', 5_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /agent-message/ })).toBeDefined()
  expect(await ui.find({ text: /2 turns · 2 replies/ })).toBeDefined()
  await ui.unmount()
})

test('a list an earlier version stored is read as empty, not misread', async ($, on) => {
  on('state.get', () => ({ value: { value: [{ text: 'old shape' }], version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /Nothing yet/ })).toBeDefined()
  await ui.unmount()
})

test('helpers', async () => {
  expect(clockTime(new Date(2026, 9, 6, 9, 5).getTime())).toBe('09:05')
  expect(span(38_400)).toBe('38s')
  expect(span(252_000)).toBe('4m12s')
  expect(tail({ id: 't', replies: [] }, true)).toBe('working…')
  expect(tail({ id: 't', replies: [], tookMs: 12_000, ended: 'aborted' }, false)).toBe('✗ 12s')

  const rebuilt = rebuild([
    { role: 'user', text: 'first ask', uuid: 'u1' },
    { role: 'assistant', text: 'checking', uuid: 'a1' },
    { role: 'user', text: '', uuid: 'tr', toolResults: [{}] },
    { role: 'assistant', text: 'done', uuid: 'a2' },
    { role: 'user', text: 'second ask', uuid: 'u2' },
    { role: 'assistant', text: 'ok', uuid: 'a3' },
  ])
  expect(rebuilt.map(turn => turn.replies.map(one => one.text))).toEqual([['checking', 'done'], ['ok']])
  expect(rebuilt.map(turn => turn.prompt?.text)).toEqual(['first ask', 'second ask'])

  // After a resume, rows don't say who sent them: anything wrapped in a tag
  // joins the turn before it, but for your ! command and your slash command.
  const resumed = rebuild([
    { role: 'user', text: 'first ask', uuid: 'u1' },
    { role: 'assistant', text: 'started the agent', uuid: 'a1' },
    { role: 'user', text: '<agent-message from="a1cdb">done</agent-message>', uuid: 'm1' },
    { role: 'assistant', text: 'the agent is back', uuid: 'a2' },
    { role: 'user', text: '\n<task-notification>\n<status>completed</status>\n</task-notification>', uuid: 'm2' },
    { role: 'assistant', text: 'the task finished', uuid: 'a3' },
    { role: 'user', text: '<bash-input>git push</bash-input>', uuid: 'b1' },
    { role: 'user', text: '<bash-stdout>To github</bash-stdout><bash-stderr></bash-stderr>', uuid: 'b2' },
    { role: 'assistant', text: 'pushed', uuid: 'a4' },
    { role: 'user', text: '<command-message>work-ticket</command-message>\n<command-name>/work-ticket</command-name>\n<command-args>P3A-1</command-args>', uuid: 'c1' },
    { role: 'assistant', text: 'working it', uuid: 'a5' },
  ])
  expect(resumed.map(turn => turn.replies.map(one => one.text))).toEqual([['started the agent', 'the agent is back', 'the task finished'], ['pushed'], ['working it']])
  expect(resumed.map(turn => oneLine(turn.prompt?.text ?? ''))).toEqual(['first ask', '! git push', '/work-ticket P3A-1'])

  expect(oneLine('<bash-input> echo hi </bash-input>')).toBe('! echo hi')
  expect(oneLine('# Title\n\n1. **bold** `code`\n> quoted')).toBe('Title bold code quoted')
  expect(oneLine('<command-name>/tools:review</command-name><command-args> the auth module </command-args>')).toBe('/review the auth module')
  expect(fit('fix the flaky crop test', 10)).toBe('fix the f…')
})
