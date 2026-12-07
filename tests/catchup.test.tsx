import { expect, test } from 'claude-code/testing'

import { blockText, clockTime, fit, oneLine, rebuild, span, tail } from '../hooks/register'

const PANE = {
  plugin: 'catchup',
  component: 'Pane',
  requestId: 'catchup',
  props: { title: 'Catch-up', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

const SURFACES = ['terminal', 'desktop'] as const

const reply = (uuid: string, text: string, agentId?: string) => ({
  door: 'response' as const,
  origin: { kind: 'model' as const, model: 'claude-opus-5-5' },
  uuid,
  agentId,
  message: { type: 'assistant' as const, role: 'assistant' as const, content: [{ type: 'text' as const, text }] },
})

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
  await $.turn.start({ text: 'fix it', turnId: 't1' })
  await $.session.append(reply('a1', 'Looking at the parser first.'))
  await $.session.append(reply('a2', 'Fixed: the off-by-one was in `split`.'))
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
  on('session.messages', (_: unknown, e: { last?: number }) => ({
    value: (e.last !== undefined ? [{ role: 'user', text: 'fix the login redirect', uuid: 'p1', toolUses: [] }] : []) as any,
  }))
  await $.turn.start({ text: 'fix the login redirect', turnId: 't1' })
  await $.session.append(reply('a1', '## Plan\n\n- **Looking** at the auth middleware first.\n- Then the callback.\n\nSECOND-PARAGRAPH-' + 'x'.repeat(200)))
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

test("a subagent's text and the person's messages are left out", async ($, on) => {
  engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.session.append(reply('s1', 'subagent chatter', 'agent-1'))
  await $.session.append({
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'my own words' }] },
  })
  await $.session.append(reply('a1', 'main reply'))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /main reply/ })).toBeDefined()
  expect(await ui.find({ text: /subagent chatter/ })).toBeUndefined()
  expect(await ui.find({ text: /my own words/ })).toBeUndefined()
  await ui.unmount()
})

test("text is caught up from the conversation when the append hook is passed by", async ($, on) => {
  engine(on)
  // No session.append reaches the mod: only the conversation, read by cursor.
  const rows: Record<string, unknown[]> = {
    p1: [
      { role: 'assistant', text: 'Before the edit: I will rename the field.', uuid: 'a1', toolUses: [] },
      { role: 'user', text: '', uuid: 'r1', toolUses: [], toolResults: [{}] },
    ],
    r1: [{ role: 'assistant', text: 'All renamed; tests pass.', uuid: 'a2', toolUses: [] }],
  }
  on('session.messages', (_: unknown, e: { last?: number; after?: string }) => ({
    value: (e.last !== undefined ? [{ role: 'user', text: 'rename it', uuid: 'p1', toolUses: [] }] : (rows[e.after ?? ''] ?? [])) as any,
  }))
  on('tool.call', () => ({ result: {} }))
  await $.turn.start({ text: 'rename it', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  const mid = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await mid.find({ text: /I will rename the field/ })).toBeDefined()
  await mid.unmount()
  await $.turn.complete(complete('t1', 5_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /I will rename the field/ })).toBeDefined()
  expect(await ui.find({ text: /All renamed; tests pass/ })).toBeDefined()
  expect(await ui.find({ text: /1 turn · 2 replies/ })).toBeDefined()
  await ui.unmount()
})

// A session where each message's row is the newest one when its turn starts.
const conversation = (on: any) => {
  let newest: unknown[] = []
  on('session.messages', (_: unknown, e: { last?: number }) => ({ value: (e.last !== undefined ? newest : []) as any }))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  return (uuid: string, text: string) => {
    newest = [{ role: 'user', text, uuid, toolUses: [] }]
  }
}

const AGENT_MESSAGE = '<agent-message from="a1cdb">The revised preview is ready.</agent-message>'

test("an agent's message doesn't take a row: Claude's answer to it stays under your message", async ($, on) => {
  engine(on)
  const posted = conversation(on)
  posted('p1', 'draft the tickets')
  await $.prompt.submit({ text: 'draft the tickets', origin: { kind: 'composer' }, wait: false })
  await $.turn.start({ text: 'draft the tickets', turnId: 't1' })
  await $.session.append(reply('a1', 'Part A is done. Part B is drafting.'))
  await $.turn.complete(complete('t1', 30_000))

  // The engine says who sent it; the text carries no tag to go by.
  posted('p2', 'Preview ready at /tmp/preview.html')
  await $.prompt.submit({ text: 'Preview ready at /tmp/preview.html', origin: { kind: 'peer-send-message' }, wait: false })
  await $.turn.start({ text: 'Preview ready at /tmp/preview.html', turnId: 't2' })
  await $.session.append(reply('a2', 'The revised preview is back.'))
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

test("an agent's message is told by its tag when the engine's word on it never reached the mod", async ($, on) => {
  engine(on)
  const posted = conversation(on)
  posted('p1', 'draft the tickets')
  await $.turn.start({ text: 'draft the tickets', turnId: 't1' })
  await $.session.append(reply('a1', 'Part A is done.'))
  await $.turn.complete(complete('t1', 30_000))
  posted('p2', AGENT_MESSAGE)
  await $.turn.start({ text: AGENT_MESSAGE, turnId: 't2' })
  await $.session.append(reply('a2', 'The revised preview is back.'))
  await $.turn.complete(complete('t2', 24_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /agent-message/ })).toBeUndefined()
  expect(await ui.find({ text: /1 turn · 2 replies/ })).toBeDefined()
  await ui.unmount()
})

test('a message you sent yourself keeps its row, whatever it looks like', async ($, on) => {
  engine(on)
  const posted = conversation(on)
  posted('p1', 'draft the tickets')
  await $.prompt.submit({ text: 'draft the tickets', origin: { kind: 'composer' }, wait: false })
  await $.turn.start({ text: 'draft the tickets', turnId: 't1' })
  await $.turn.complete(complete('t1', 30_000))
  posted('p2', AGENT_MESSAGE)
  await $.prompt.submit({ text: AGENT_MESSAGE, origin: { kind: 'composer' }, wait: false })
  await $.turn.start({ text: AGENT_MESSAGE, turnId: 't2' })
  await $.session.append(reply('a2', 'That is a pasted agent message.'))
  await $.turn.complete(complete('t2', 5_000))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /agent-message/ })).toBeDefined()
  expect(await ui.find({ text: /2 turns · 1 reply/ })).toBeDefined()
  await ui.unmount()
})

test('a list an earlier version stored is read as empty, not misread', async ($, on) => {
  on('state.get', () => ({ value: { value: [{ text: 'old shape' }], version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ text: /Nothing yet/ })).toBeDefined()
  await ui.unmount()
})

test('helpers', async () => {
  expect(blockText([{ type: 'thinking' }, { type: 'text', text: ' hi ' }])).toBe('hi')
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

  // After a resume, an agent's or a background task's message joins the turn before it.
  const resumed = rebuild([
    { role: 'user', text: 'first ask', uuid: 'u1' },
    { role: 'assistant', text: 'started the agent', uuid: 'a1' },
    { role: 'user', text: '<agent-message from="a1cdb">done</agent-message>', uuid: 'm1' },
    { role: 'assistant', text: 'the agent is back', uuid: 'a2' },
    { role: 'user', text: '\n<task-notification>\n<status>completed</status>\n</task-notification>', uuid: 'm2' },
    { role: 'assistant', text: 'the task finished', uuid: 'a3' },
  ])
  expect(resumed.map(turn => turn.replies.map(one => one.text))).toEqual([['started the agent', 'the agent is back', 'the task finished']])

  expect(oneLine('# Title\n\n1. **bold** `code`\n> quoted')).toBe('Title bold code quoted')
  expect(oneLine('<command-name>/tools:review</command-name><command-args> the auth module </command-args>')).toBe('/review the auth module')
  expect(fit('fix the flaky crop test', 10)).toBe('fix the f…')
})
