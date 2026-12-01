import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'deck',
  component: 'Pane',
  requestId: 'deck',
  props: { title: 'Deck', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('the pane explains itself while there are no delegates', async ($, on) => {
  on('command.register', () => ({ value: { command: 'deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /No delegates yet/ })).toBeTruthy()
  await ui.unmount()
})

test('a finished delegate wakes Claude once, after it has sat unread for a few seconds', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/h' })
  on('command.register', () => ({ value: { command: 'deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  const one = { id: 1, label: 'codex', agent: 'codex', status: 'done', seconds: 4, parent: null, top: true, reported: false,
    waiting: '', model: '', tokens: null, cost: null, lines: [] }
  const file = () => JSON.stringify({ pid: 1, ppid: 42, cwd: '/w', updated: clock.now() / 1000, runs: [one], usage: {} })
  on('fs.list', () => ({ value: [{ name: '1.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }))
  on('fs.read', () => ({ value: file() }))
  const sent: string[] = []
  on('process.run', () => ({ value: { exitCode: 0, stdout: '42\n', stderr: '' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => { sent.push(e.text); return { text: e.text } })

  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await clock.advance(2000)
  expect(sent.length).toBe(0) // still settling
  await clock.advance(5000)
  expect(sent.length).toBe(1)
  expect(sent[0]).toMatch(/codex \(done\) finished/)
  await clock.advance(10_000)
  expect(sent.length).toBe(1) // once per delegate

  one.id = 2
  one.reported = true
  await clock.advance(10_000)
  expect(sent.length).toBe(1) // already read: no wake
})

test('a second server in the same folder is ignored', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/h' })
  on('command.register', () => ({ value: { command: 'deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '42\n', stderr: '' } }))
  const status: (string | undefined)[] = []
  on('ui.status', (_, e) => { status.push(e.text); return { value: undefined } })
  on('ui.toast', () => ({ value: undefined }))
  const mk = (ppid: number, label: string) => JSON.stringify({ pid: ppid, ppid, cwd: '/w', updated: clock.now() / 1000 + 1, usage: {},
    runs: [{ id: 1, label, agent: label, status: 'running', seconds: 1, parent: null, top: true, reported: false, waiting: '', model: '', tokens: null, cost: null, lines: [] }] })
  on('fs.list', () => ({ value: ['a', 'b'].map(name => ({ name: name + '.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('a.json') ? mk(42, 'codex') : mk(99, 'intruder') }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await clock.advance(3000)
  expect(status.some(s => s?.includes('intruder'))).toBe(false)
  expect(status.some(s => s?.includes('codex'))).toBe(true)
})

test('the settings pane lists each agent and saves a model and an effort', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/h', XDG_STATE_HOME: '/s' })
  on('command.register', () => ({ value: { command: 'deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '42\n', stderr: '' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  const snap = { pid: 1, ppid: 42, cwd: '/w', updated: 0, runs: [], usage: {}, agents: {
    codex: { model: '', effort: '', models: [['gpt-a', 'A'], ['gpt-b', 'B']], efforts: ['low', 'high'] },
    copilot: { model: '', effort: '', models: [], efforts: [] } } }
  on('fs.list', () => ({ value: [{ name: '1.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }))
  const written: Record<string, string> = {}
  on('fs.read', (_, e) => e.path.endsWith('1.json')
    ? { value: JSON.stringify({ ...snap, updated: clock.now() / 1000 }) }
    : { value: written[e.path] ?? '{}' })
  on('fs.write', (_, e) => { written[e.path] = e.text; return { value: undefined } })

  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await clock.advance(2000)

  const ui = await $.ui.mount({ plugin: 'deck', component: 'Pane', requestId: 'deck-settings', surface: 'terminal',
    props: { title: 'Settings', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } })
  expect(await ui.find({ key: 'model-codex' })).toBeTruthy()
  expect(await ui.find({ key: 'model-copilot' })).toBeTruthy() // no model list: a text field
  await ui.input({ key: 'filter', text: 'gpt-b' })
  const opts = (await ui.find({ key: 'model-codex' }))
  expect(JSON.stringify(opts)).toContain('gpt-b')
  expect(JSON.stringify(opts)).not.toContain('gpt-a')
  await ui.select({ key: 'model-codex', value: 'gpt-b' })
  await ui.select({ key: 'effort-codex', value: 'high' })
  await ui.input({ key: 'model-copilot', text: 'gpt-5' })
  await ui.unmount()
  expect(JSON.parse(written['/s/deck/models.json'])).toEqual({ codex: 'gpt-b', copilot: 'gpt-5' })
  expect(JSON.parse(written['/s/deck/efforts.json'])).toEqual({ codex: 'high' })
})

const run = (id: number, label: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, label, agent: label, status, seconds: 42, parent: null, top: true, reported: false, waiting: '', model: '', effort: '',
  tokens: null, cost: null, dismissed: false, lines: [['text', `── prompt: task for ${label}`], ['text', `${label} says hello`]], ...extra })

async function live($: any, on: any, runs: unknown[], extra: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/h', XDG_STATE_HOME: '/s' })
  on('command.register', () => ({ value: { command: 'deck' } }))
  const opened: string[] = []
  on('ui.open', (_: unknown, e: { id: string }) => { opened.push(e.id); return { value: { isPlaced: true } } })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const ran: string[][] = []
  on('process.run', (_: unknown, e: { argv?: string[]; args?: string[] } & Record<string, unknown>) => {
    const argv = (e.argv ?? e.args ?? (e as unknown as { command: string[] }).command ?? []) as string[]
    ran.push(argv)
    return { value: { exitCode: 0, stdout: argv[0] === 'sh' ? '42\n' : '{"ok": true}', stderr: '' } }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [{ name: '1.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }))
  on('fs.read', () => ({ value: JSON.stringify({ pid: 1, ppid: 42, host: 'claude', cwd: '/w', updated: clock.now() / 1000, runs, usage: {},
    agents: {}, sock: '/run/deck.sock', ctl: '/p/daemon/bin/deck-ctl', asks: [], ...extra }) }))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
  await clock.advance(1500)
  const pane = (cols: number, rows: number) => $.ui.mount({ ...PANE, surface: 'terminal',
    props: { ...PANE.props, bodyColumns: cols, scroll: { offset: 0, bodyRows: rows } } })
  return { opened, ran, pane }
}

test('three delegates are cards; a finished one dismisses with one press, through deck-ctl', async ($, on) => {
  const { opened, ran, pane } = await live($, on, [run(1, 'codex', 'running'), run(2, 'agy', 'done'), run(3, 'copilot', 'failed')])
  expect(opened.filter(id => id !== 'deck')).toEqual([]) // one pane: no tab per delegate
  const ui = await pane(140, 50)
  for (const key of ['card-1', 'card-2', 'card-3']) expect(await ui.find({ key })).toBeTruthy()
  expect(await ui.find({ key: 'dismiss-1' })).toBeFalsy() // still running: it gets a stop button instead
  expect(await ui.find({ key: 'stop-1' })).toBeTruthy()
  await ui.press({ key: 'dismiss-2' })
  expect(ran.some(a => a.join(' ') === 'python3 /p/daemon/bin/deck-ctl /run/deck.sock dismiss 2')).toBe(true)
  await ui.press({ key: 'clear' })
  expect(ran.some(a => a.join(' ').endsWith('dismiss finished'))).toBe(true)
  await ui.unmount()
})

test('stop asks once more before it stops anything', async ($, on) => {
  const { ran, pane } = await live($, on, [run(1, 'codex', 'running')])
  const ui = await pane(140, 40)
  await ui.press({ key: 'stop-1' })
  expect(ran.some(a => a.includes('stop'))).toBe(false)
  await ui.press({ key: 'really-1' })
  expect(ran.some(a => a.join(' ').endsWith('stop 1'))).toBe(true)
  await ui.unmount()
})

test('six delegates become a roster: pick one by its row, the rest keep a dismiss button', async ($, on) => {
  const runs = ['codex', 'agy', 'copilot', 'opencode', 'gemini', 'qwen'].map((n, i) => run(i + 1, n, i % 2 ? 'done' : 'running'))
  const { pane } = await live($, on, runs)
  const ui = await pane(120, 40)
  expect(await ui.find({ key: 'card-1' })).toBeFalsy()
  expect(await ui.find({ key: 'pick-6' })).toBeTruthy()
  await ui.press({ key: 'pick-4' })
  expect(await ui.find({ type: 'Text', text: /opencode says hello/ })).toBeTruthy()
  expect(await ui.find({ key: 'dismiss-4' })).toBeTruthy() // the chosen one's big button
  expect(await ui.find({ key: 'dismiss-row-2' })).toBeTruthy()
  await ui.unmount()
})

test('a question waiting outside a dialog gets Allow and Deny buttons', async ($, on) => {
  const { ran, pane } = await live($, on, [run(1, 'agy', 'running', { waiting: 'Bash: rm -rf build' })],
    { asks: [{ id: 7, run: 1, label: 'agy', tool: 'Bash', what: 'Bash: rm -rf build', detail: 'rm -rf build', always: false, age: 1 }] })
  const ui = await pane(140, 40)
  expect(await ui.find({ key: 'always-7' })).toBeFalsy()
  await ui.press({ key: 'deny-7' })
  expect(ran.some(a => a.join(' ').endsWith('answer 7 deny'))).toBe(true)
  await ui.unmount()
})
