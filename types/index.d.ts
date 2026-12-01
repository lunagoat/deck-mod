export type Line = [kind: string, text: string]
export type RunRow = {
  id: number
  label: string
  agent: string
  status: string
  seconds: number
  parent: string | null
  top: boolean // started from the host itself, so the host is who waits for it
  reported: boolean // the host has already been handed its result
  waiting: string
  model: string
  effort: string
  tokens: number | null
  cost: number | null
  dismissed?: boolean // hidden from the pane and deck-view until shown again
  owner?: string // the Codex thread / agy conversation that started it
  cwd?: string
  title?: string
  ended?: number
  lines: Line[]
}
export type UsageWindow = { label: string; used: number; resetsAt: number | null }
export type AgentInfo = { model: string; effort: string; models: [id: string, description: string][]; efforts: string[] }
export type Ask = { id: number; run: number; label: string; tool: string; what: string; detail: string; always: boolean; age: number }
export type Snapshot = {
  pid: number
  ppid: number // the host process that started this server
  host?: 'claude' | 'codex' | 'agy'
  cwd: string
  updated: number
  sock?: string // the server's control socket, pressed through `ctl`
  ctl?: string // bin/deck-ctl
  view?: string // deck-view
  viewer?: boolean // a deck-view window is showing this session
  runs: RunRow[]
  usage: Record<string, { note: string; windows: UsageWindow[] }>
  agents: Record<string, AgentInfo>
  asks?: Ask[] // permission questions waiting for an answer outside a dialog
}

declare module 'claude-code' {
  interface PluginState {
    deck: {
      snapshot: Snapshot | null
      filter: string
      selected: number
      confirming: number
      layout: 'auto' | 'cards' | 'list'
      notice: string
    }
  }
}
