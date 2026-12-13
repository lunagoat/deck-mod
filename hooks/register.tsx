import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Ask, RunRow, Snapshot } from '../types'

// One pane for every delegate (no tab per delegate: those got cramped, and their close marks moved as titles changed).
// Cards side by side while they fit, else a roster you click or number-key through with the selected one's output
// under it. Finished delegates get a wide [ ✕ dismiss ]; [ ⧉ window ] opens deck-view, the full-window viewer.
const PANE = 'deck'
const SETTINGS = 'deck-settings'
const MAX_MODELS = 300 // opencode alone lists hundreds; a Select needs them all to draw
let stateDir = '' // where deck keeps models.json and efforts.json, set at session.start
const SETTLE_TICKS = 3 // seconds a finished delegate sits unread before Claude is woken: batches, and lets a `wait` win
const MAX_WAKES = 10 // per session, so Claude and its delegates can't wake each other forever
const FRESH_MS = 15_000 // the MCP server rewrites its snapshot every second or so
const snapshot = atom({ plugin: 'deck', key: 'snapshot' } as const, null)
const filter = atom({ plugin: 'deck', key: 'filter' } as const, '') // narrows every model picker in Settings
const selected = atom({ plugin: 'deck', key: 'selected' } as const, 0) // the run shown in full in the list layout; 0: pick one
const confirming = atom({ plugin: 'deck', key: 'confirming' } as const, 0) // a run whose stop was pressed once
const layout = atom({ plugin: 'deck', key: 'layout' } as const, 'auto') // auto | cards | list
const notice = atom({ plugin: 'deck', key: 'notice' } as const, '') // what the last button did

const GLYPH: Record<string, string> = { running: '●', queued: '○', done: '✓', failed: '✗', killed: '■' }
const COLOR: Record<string, string> = { running: 'cyan', done: 'green', failed: 'red', killed: 'gray', queued: 'gray' }
const LIVE = ['running', 'queued']

// 'openai/gpt-5.1-codex' -> 'gpt-5.1-codex', and not so long it crowds a title
function short(model: string, max = 22): string {
  const m = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model
  return m.length > max ? m.slice(0, max - 1) + '…' : m
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, Math.max(0, max - 1)) + '…' : text
}

function duration(s: number): string {
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

// Wrap to a width ourselves, so a card shows exactly its last rows instead of growing with long lines
function wrapText(text: string, width: number): string[] {
  const out: string[] = []
  for (const para of text.replace(/\t/g, '    ').split('\n')) {
    let rest = para
    if (!rest.trim()) { out.push(''); continue }
    while (rest.length > width) {
      let cut = rest.lastIndexOf(' ', width)
      if (cut < width / 3) cut = width
      out.push(rest.slice(0, cut).trimEnd())
      rest = rest.slice(cut).trimStart()
    }
    out.push(rest)
  }
  return out
}

function tail(r: RunRow, width: number, rows: number): [string, string][] {
  const out: [string, string][] = []
  r.lines.forEach(([kind, text], i) => {
    if (i === 0 && kind === 'text' && text.startsWith('── prompt: ')) return // already under the title
    for (const line of wrapText((kind === 'tool' ? '$ ' : '') + text, Math.max(10, width))) out.push([kind, line])
  })
  return out.slice(-Math.max(1, rows))
}

function promptOf(r: RunRow): string {
  const first = r.lines.find(([k, t]) => k === 'text' && t.startsWith('── '))?.[1] ?? ''
  const text = first ? first.slice(3) : r.title ?? ''
  return (text.startsWith('prompt: ') ? text.slice(8) : text).replace(/\s+/g, ' ')
}

// The settings pane writes the same two files the server reads before each run; empty means the agent's default.
async function choose($: EngineInterface, file: 'models' | 'efforts', agent: string, value: string) {
  const path = `${stateDir}/deck/${file}.json`
  let table: Record<string, string> = {}
  try { table = JSON.parse((await $.fs.read(path)) as string) } catch { /* none yet */ }
  if (value) table[agent] = value
  else delete table[agent]
  await $.fs.write(path, JSON.stringify(table, null, 1))
}

// A button in the pane presses the server's own control socket through bin/deck-ctl.
async function control($: EngineInterface, args: string[], done: string) {
  const snap = await read($, snapshot)
  if (!snap?.ctl || !snap.sock) return
  let text = done
  try {
    const r = await $.process.run(['python3', snap.ctl, snap.sock, ...args])
    const reply = JSON.parse(r.stdout || '{}') as { error?: string; text?: string }
    text = reply.error ?? reply.text ?? done
  } catch (err) {
    text = `deck: ${String(err)}`
  }
  await update($, notice, () => text)
}

function bar(used: number, width = 8): string {
  const filled = Math.max(0, Math.min(width, Math.round(used * width)))
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

function resets(at: number | null, now: number): string {
  if (!at) return ''
  const s = Math.max(0, at - now / 1000)
  return s >= 86400 ? ` ↻${Math.floor(s / 86400)}d` : s >= 3600 ? ` ↻${Math.floor(s / 3600)}h` : ` ↻${Math.ceil(s / 60)}m`
}

function summary(runs: RunRow[]): string | undefined {
  if (runs.length === 0) return undefined
  const asking = runs.filter(r => r.waiting).length
  const live = runs.filter(r => LIVE.includes(r.status))
  const tail = asking ? ` · ${asking} waiting for you` : ''
  return live.length
    ? `${live.map(r => r.label).join(', ')} running${tail}`
    : `${runs.length} delegate${runs.length > 1 ? 's' : ''} done${tail}`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'deck', description: 'Show the deck pane: every delegate, its output, usage' })
    await $.command.register({ name: 'deck-settings', description: 'Pick each agent\'s model and effort with the keyboard' })
    await $.command.register({ name: 'deck-window', description: 'Open deck-view, the full-window viewer, in a terminal' })

    const home = (await $.env.get('HOME')) ?? ''
    const state = (await $.env.get('XDG_STATE_HOME')) ?? `${home}/.local/state`
    stateDir = state
    const dir = `${state}/deck/live`
    // Several sessions can share a folder, each with a server numbering its delegates from 1: follow only ours,
    // the one started by this Claude Code process. If that can't be told, stay with the first snapshot picked.
    let ours = 0
    try {
      ours = Number((await $.process.run(['sh', '-c', 'echo $PPID'])).stdout.trim()) || 0
    } catch { /* fall back to following the first snapshot we see */ }
    let followed = 0
    let opened = false
    let hinted = false
    const waiting = new Map<number, number>() // finished, unread delegate id -> ticks seen so
    const woken = new Set<number>()
    let wakes = 0
    const seen = new Map<number, string>() // run id -> last status, to toast the changes

    const tick = async () => {
      let best: Snapshot | null = null
      try {
        const now = await $.clock.now()
        for (const f of await $.fs.list(dir)) {
          if (!f.name.endsWith('.json')) continue
          try {
            const snap = JSON.parse(await $.fs.read(`${dir}/${f.name}`) as string) as Snapshot
            const isMine = ours ? snap.ppid === ours : !followed || snap.pid === followed
            if (snap.cwd === e.cwd && isMine && now - snap.updated * 1000 < FRESH_MS && (!best || snap.updated > best.updated)) best = snap
          } catch { /* half-written or gone: the next tick will do */ }
        }
      } catch { /* no live folder yet */ }
      if (best && !ours) followed = best.pid
      await update($, snapshot, () => best)
      void $.ui.status(best ? summary(best.runs) : undefined)
      if (!best) return
      for (const r of best.runs) {
        const before = seen.get(r.id)
        seen.set(r.id, r.status)
        if (before && before !== r.status && r.status !== 'running') void $.ui.toast(`${r.label} ${r.status}`)
      }
      const unread = best.runs.filter(r => r.top && !r.reported && !woken.has(r.id) && !LIVE.includes(r.status))
      for (const id of [...waiting.keys()]) if (!unread.some(r => r.id === id)) waiting.delete(id)
      for (const r of unread) waiting.set(r.id, (waiting.get(r.id) ?? 0) + 1)
      if (unread.length > 0 && wakes < MAX_WAKES && unread.every(r => (waiting.get(r.id) ?? 0) >= SETTLE_TICKS)) {
        wakes++
        for (const r of unread) woken.add(r.id)
        const still = best.runs.filter(r => r.top && LIVE.includes(r.status)).map(r => r.label)
        const text =
          `[deck] ${unread.map(r => `${r.label} (${r.status})`).join(', ')} finished. ` +
          'Call the deck `poll` tool to read the result' + (unread.length > 1 ? 's' : '') + ' and carry on with the task. ' +
          (still.length ? `Still running: ${still.join(', ')}. ` : '') +
          'If you have already read these, ignore this message.'
        void $.prompt.submit({ text })
      }
      if (!opened && best.runs.length > 0) {
        opened = true
        const shown = await $.ui.open({ id: PANE, title: 'Deck' })
        if (!shown.isPlaced && !hinted) {
          hinted = true // unasked panes need a wide terminal; the command is always placed
          void $.ui.toast('deck: run /deck to see the delegates, or /deck-window for a window of their own')
        }
      }
    }
    $.clock.every(1000, () => void tick())

    return next(e)
  })

  // The Settings tab alone, holding the keyboard: Tab walks the fields, arrows and Enter pick, Esc gives it back.
  on('command.run', { command: 'deck-settings' }, async $ => {
    await $.ui.open({ id: SETTINGS, title: 'Settings', focus: true, closeOnEscape: true })
    return { text: 'Settings: Tab moves between fields, ↑/↓ and Enter choose, Esc returns to the prompt.' }
  })

  on('command.run', { command: 'deck' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Deck', focus: true })
    return { text: 'Deck pane: click a delegate or press its number; every finished one has its own dismiss button.' }
  })

  on('command.run', { command: 'deck-window' }, async $ => {
    await control($, ['view'], 'opening deck-view')
    return { text: (await read($, notice)) || 'deck-view: run it from a terminal with `deck-view` if no window appeared.' }
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const id = e.requestId ?? ''
    if (id === SETTINGS) {
      const { Select, Input } = $.ui.resolve(e) as unknown as { Select: any; Input: any } // not on every surface
      const snap = await read($, snapshot)
      const agents = Object.entries(snap?.agents ?? {})
      const typed = (await read($, filter)) ?? ''
      const needle = typed.trim().toLowerCase()
      const matches = (m: [string, string]) => !needle || `${m[0]} ${m[1]}`.toLowerCase().includes(needle)
      if (agents.length === 0) return <Text dimColor>No agents found yet (the deck server starts with the session).</Text>
      return (
        <Box flexDirection="column">
          <Text dimColor>Tab / Shift+Tab: next field · ↑ ↓ and Enter: choose · Esc: back to the prompt. Applies from each agent's next run.</Text>
          <Input
            key="filter"
            autoFocus
            label="filter models "
            value={typed}
            placeholder="type to narrow every model list"
            submitLabel="keep"
            onInput={(v: string) => void update($, filter, () => v)}
            onSubmit={(v: string) => void update($, filter, () => v)}
          />
          {agents.map(([name, a]) => (
            <Box flexDirection="column" marginTop={1}>
              <Text weight="bold">{name}</Text>
              {a.models.length > 0 ? (
                <Select
                  key={`model-${name}`}
                  label="model "
                  value={a.model}
                  options={[
                    { value: '', label: '(default)' },
                    ...(a.model ? [{ value: a.model }] : []), // the current choice stays pickable whatever the filter says
                    ...a.models.filter(m => m[0] !== a.model && matches(m)).slice(0, MAX_MODELS)
                      .map(([id, d]) => ({ value: id, label: d ? `${id} — ${d}` : id })),
                  ]}
                  onSelect={(v: string) => void choose($, 'models', name, v)}
                />
              ) : (
                <Input
                  key={`model-${name}`}
                  label="model "
                  value={a.model}
                  placeholder="(default) type an id, Enter saves"
                  onSubmit={(v: string) => void choose($, 'models', name, v.trim())}
                />
              )}
              {a.efforts.length > 0 && (
                <Select
                  key={`effort-${name}`}
                  label="effort "
                  value={a.effort}
                  options={[{ value: '', label: '(default)' }, ...a.efforts.map(x => ({ value: x }))]}
                  onSelect={(v: string) => void choose($, 'efforts', name, v)}
                />
              )}
            </Box>
          ))}
        </Box>
      )
    }
    if (id !== PANE) return next(e)

    const snap = await read($, snapshot)
    const cols = e.props.bodyColumns || e.viewport?.columns || 80
    const room = e.props.scroll?.bodyRows || e.viewport?.rows || 30
    // inline (above the prompt) the frame grows to fit the tree: leave the conversation most of the screen
    const rows = e.props.placement === 'inline' ? Math.min(room, Math.max(14, Math.floor((e.viewport?.rows ?? 40) * 0.6))) : room
    const all = snap?.runs ?? []
    const runs = all.filter(r => !r.dismissed)
    const hidden = all.length - runs.length
    const finished = runs.filter(r => !LIVE.includes(r.status))
    const asks: Ask[] = snap?.asks ?? []
    const ask = asks[0]
    const said = (await read($, notice)) ?? ''
    const stopping = (await read($, confirming)) ?? 0
    const mode = (await read($, layout)) ?? 'auto'

    if (e.props.placement === 'widget') { // the desktop's small form: a glance, no buttons
      return (
        <Box flexDirection="column">
          {runs.length === 0 ? <Text dimColor>No delegates</Text> : runs.map(r => (
            <Text color={COLOR[r.status]} wrap="truncate">{GLYPH[r.status] ?? '?'} {r.label} {r.status}{r.waiting ? ' ⚠' : ''}</Text>
          ))}
        </Box>
      )
    }

    const live = runs.filter(r => LIVE.includes(r.status)).length
    const counts = [live ? `● ${live} running` : '', finished.length ? `✓ ${finished.length} finished` : '',
      runs.some(r => r.waiting) ? `⚠ ${runs.filter(r => r.waiting).length} waiting for you` : ''].filter(Boolean).join('  ')
    const now = Date.now()
    const usage = Object.entries(snap?.usage ?? {})
      .filter(([name, u]) => u.windows.length > 0 && (name in (snap?.agents ?? {})))
      .map(([name, u]) => `${name} ${u.windows.slice(0, 2).map(w => `${w.label} ${bar(w.used)} ${Math.round(w.used * 100)}%${resets(w.resetsAt, now)}`).join(' ')}`)
      .join('   ')

    const header = (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text weight="bold" wrap="truncate">{counts || 'deck'}</Text>
          <Box flexDirection="row" gap={1}>
            {finished.length > 0 && (
              <Button key="clear" hotkey="c" onPress={() => control($, ['dismiss', 'finished'], `cleared ${finished.length} finished`)}>
                ✕ clear finished
              </Button>
            )}
            {hidden > 0 && (
              <Button key="unhide" dimColor onPress={() => control($, ['undismiss'], 'showing dismissed delegates again')}>
                ↺ {hidden} hidden
              </Button>
            )}
            <Button key="layout" dimColor hotkey="v" onPress={() => update($, layout, m => (m === 'auto' ? 'cards' : m === 'cards' ? 'list' : 'auto'))}>
              {mode === 'auto' ? '▦ auto' : mode === 'cards' ? '▦ cards' : '☰ list'}
            </Button>
            <Button key="window" dimColor hotkey="w" onPress={() => control($, ['view'], 'opening deck-view')}>⧉ window</Button>
            <Button key="models" dimColor hotkey="m" onPress={() => void $.ui.open({ id: SETTINGS, title: 'Settings', focus: true, closeOnEscape: true })}>
              ⚙ models
            </Button>
          </Box>
        </Box>
        {usage && <Text dimColor wrap="truncate">{usage}</Text>}
        {said && <Text color="magenta" wrap="truncate">{said}</Text>}
        {ask && (
          <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
            <Text color="yellow" weight="bold" wrap="truncate">
              ⚠ {ask.label} is asking for permission{asks.length > 1 ? ` (1 of ${asks.length})` : ''}: {ask.what}
            </Text>
            <Box flexDirection="row" gap={2}>
              <Button key={`allow-${ask.id}`} variant="primary" hotkey="a" onPress={() => control($, ['answer', String(ask.id), 'allow'], 'allowed')}>Allow</Button>
              {ask.always && (
                <Button key={`always-${ask.id}`} hotkey="l" onPress={() => control($, ['answer', String(ask.id), 'always'], 'allowed for the rest of this run')}>Always, this run</Button>
              )}
              <Button key={`deny-${ask.id}`} hotkey="d" onPress={() => control($, ['answer', String(ask.id), 'deny'], 'denied')}>Deny</Button>
            </Box>
          </Box>
        )}
      </Box>
    )

    if (!snap || runs.length === 0) {
      return (
        <Box flexDirection="column">
          {header}
          <Text dimColor>
            {all.length ? 'Every delegate is dismissed.' : 'No delegates yet. Ask Claude to delegate to codex, opencode, agy, copilot or grok.'}
          </Text>
        </Box>
      )
    }

    const actions = (r: RunRow) =>
      LIVE.includes(r.status) ? (
        stopping === r.id ? (
          <Box flexDirection="row" gap={1}>
            <Button key={`really-${r.id}`} variant="primary" onPress={async () => {
              await update($, confirming, () => 0)
              await control($, ['stop', String(r.id)], `stopped ${r.label}`)
            }}>■ really stop</Button>
            <Button key={`keep-${r.id}`} onPress={() => update($, confirming, () => 0)}>keep it</Button>
          </Box>
        ) : (
          <Button key={`stop-${r.id}`} dimColor onPress={() => update($, confirming, () => r.id)}>■ stop</Button>
        )
      ) : (
        <Button key={`dismiss-${r.id}`} variant="primary" onPress={() => control($, ['dismiss', String(r.id)], `dismissed ${r.label}`)}>
          ✕ dismiss
        </Button>
      )

    const title = (r: RunRow, room: number) => (
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={COLOR[r.status]} weight="bold" wrap="truncate">
          {clip(`${GLYPH[r.status] ?? '?'} ${r.label}${r.model ? ` · ${short(r.model, 24)}` : ''}${r.effort ? ` · ${r.effort}` : ''}`, room)}
        </Text>
        <Text color={COLOR[r.status]}>
          {r.tokens ? `${Math.round(r.tokens / 1000)}k tok · ` : ''}{r.cost ? `$${r.cost.toFixed(2)} · ` : ''}{r.status} {duration(r.seconds)}
        </Text>
      </Box>
    )

    const lines = (r: RunRow, width: number, count: number) =>
      tail(r, width, count).map(([kind, text]) => (
        <Text wrap="truncate" color={kind === 'error' ? 'red' : undefined} dimColor={kind !== 'text' && kind !== 'error'}>
          {text || ' '}
        </Text>
      ))

    const reserved = 2 + (usage ? 1 : 0) + (said ? 1 : 0) + (asks.length ? 4 : 0)
    const perRow = runs.length === 1 || cols < 100 ? 1 : 2
    const cardRows = Math.ceil(runs.length / perRow)
    const cardBody = Math.floor((rows - reserved) / cardRows) - 5 // border, title, prompt row
    const cards = mode === 'cards' || (mode === 'auto' && runs.length <= 4 && cols >= 70 && cardBody >= 4)

    if (cards) {
      const inner = Math.floor(cols / perRow) - 4
      const rowsOf: RunRow[][] = []
      for (let i = 0; i < runs.length; i += perRow) rowsOf.push(runs.slice(i, i + perRow))
      return (
        <Box flexDirection="column">
          {header}
          {rowsOf.map((group, gi) => (
            <Box key={`row-${gi}`} flexDirection="row">
              {group.map(r => (
                <Box key={`card-${r.id}`} flexDirection="column" borderStyle="round" paddingX={1}
                  borderColor={r.waiting ? 'yellow' : COLOR[r.status]} width={perRow === 1 || group.length === 1 ? '100%' : '50%'}>
                  {title(r, inner - 22)}
                  <Box flexDirection="row" justifyContent="space-between">
                    <Text dimColor wrap="truncate">{clip(promptOf(r), inner - 16)}</Text>
                    {actions(r)}
                  </Box>
                  {r.waiting && <Text color="yellow" wrap="truncate">⚠ waiting for your approval: {r.waiting}</Text>}
                  {lines(r, inner, Math.max(3, cardBody - (r.waiting ? 1 : 0)))}
                </Box>
              ))}
            </Box>
          ))}
        </Box>
      )
    }

    // list: a roster to click (or press 1-9 while the pane has the keys), the chosen one in full below
    const chosenId = (await read($, selected)) ?? 0
    const chosen = (runs.find(r => r.id === chosenId) ?? runs.find(r => r.waiting) ?? runs.find(r => LIVE.includes(r.status))
      ?? runs[runs.length - 1]) as RunRow // runs isn't empty here
    const roster = Math.min(runs.length, Math.max(3, Math.floor((rows - reserved) / 3)))
    const start = Math.max(0, Math.min(runs.indexOf(chosen) - Math.floor(roster / 2), runs.length - roster))
    const body = Math.max(4, rows - reserved - roster - 5)
    return (
      <Box flexDirection="column">
        {header}
        {runs.slice(start, start + roster).map(r => {
          const n = runs.indexOf(r) + 1
          const isChosen = r.id === chosen.id
          return (
            <Box key={`roster-${r.id}`} flexDirection="row" justifyContent="space-between">
              <Button key={`pick-${r.id}`} plain hotkey={n <= 9 ? String(n) : undefined} onPress={() => update($, selected, () => r.id)}>
                <Text color={COLOR[r.status]} weight={isChosen ? 'bold' : 'regular'}>{isChosen ? '▶ ' : '  '}{GLYPH[r.status] ?? '?'} {r.label}</Text>
                <Text dimColor> {r.waiting ? '⚠ needs your approval' : `${r.model ? short(r.model) + ' · ' : ''}${r.status} ${duration(r.seconds)}`}</Text>
              </Button>
              {!LIVE.includes(r.status) && !isChosen && (
                <Button key={`dismiss-row-${r.id}`} dimColor onPress={() => control($, ['dismiss', String(r.id)], `dismissed ${r.label}`)}>✕ dismiss</Button>
              )}
            </Box>
          )
        })}
        {start + roster < runs.length && <Text dimColor>  … {runs.length - start - roster} more (press a number or scroll)</Text>}
        <Box flexDirection="column" borderStyle="round" paddingX={1} borderColor={chosen.waiting ? 'yellow' : COLOR[chosen.status]}>
          {title(chosen, cols - 30)}
          <Box flexDirection="row" justifyContent="space-between">
            <Text dimColor wrap="truncate">{clip(promptOf(chosen), cols - 22)}</Text>
            {actions(chosen)}
          </Box>
          {chosen.waiting && <Text color="yellow" wrap="truncate">⚠ waiting for your approval: {chosen.waiting}</Text>}
          {lines(chosen, cols - 4, body)}
        </Box>
      </Box>
    )
  })
}
