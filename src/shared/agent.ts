import type { CellType } from './types'

/** Agent runs, as the interface sees them. The event shapes come from Odrie's engine. */
export type AgentId = 'antigravity' | 'claude' | 'codex' | 'muse' | 'opencode' | 'grok'

/** `ask` can read the notebook; `edit` can change and run it. */
export type AgentMode = 'ask' | 'edit'

export interface UsageFields {
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_usd: number | null
}

type Of<T extends string, F = unknown> = { type: T; run_id: string; agent_id: string } & F

export type AgentEvent =
  | Of<'started'>
  | Of<'thinking', { text: string; duration_ms?: number | null }>
  | Of<'text_delta', { text: string }>
  | Of<'tool_call', { name: string; target: string; tool_id?: string | null; input?: string | null; description?: string | null }>
  | Of<'tool_result', { name: string; is_error: boolean; tool_id?: string | null; output?: string | null; duration_ms?: number | null }>
  | Of<'notice', { message: string }>
  | Of<'usage', UsageFields>
  | Of<'session_info', { model: string | null; session_id: string | null }>
  | Of<'error', { message: string }>
  | Of<'finished', { exit_code: number; final_text: string; cancelled: boolean }>

export interface ThoughtItem {
  kind: 'thought'
  id: string
  agentId: string
  text: string
  startedAt: number
  endedAt?: number
}

/** What one call did to one cell's text. */
export interface AgentCellChange {
  cellId: string
  kind: 'added' | 'removed' | 'changed' | 'moved'
  cellType: CellType
  /** Where the cell is, or was, counted from 1. */
  number: number
  before: string
  after: string
}

export interface AgentChange {
  sessionId: string
  notebookId: string
  tool: string
  changes: AgentCellChange[]
}

export interface ToolItem {
  kind: 'tool'
  id: string
  agentId: string
  toolId?: string
  name: string
  target?: string
  input?: string
  description?: string
  output?: string
  /** Cells this call changed, for the diff. */
  changes?: AgentCellChange[]
  status: 'running' | 'done' | 'error' | 'stopped'
  startedAt: number
  endedAt?: number
}

export interface NoteItem {
  kind: 'note'
  id: string
  text: string
  isError?: boolean
}

export type WorkItem = ThoughtItem | ToolItem | NoteItem
export type TurnBlock = { kind: 'text'; text: string } | { kind: 'work'; items: WorkItem[] }

export interface AgentTurn {
  runId: string
  agentId: AgentId
  model?: string
  mode: AgentMode
  /** Empty for the opening turn, when the agent reads the notebook by itself. */
  prompt: string
  blocks: TurnBlock[]
  status: 'running' | 'done' | 'error' | 'stopped'
  startedAt: number
  finishedAt?: number
  usage?: UsageFields
}

/** An agent touching the notebook, as it happens. `cellId` is null for the whole notebook. */
export interface AgentActivity {
  id: number
  sessionId: string
  cellId: string | null
  kind: 'reading' | 'editing' | 'adding' | 'deleting' | 'running'
  phase: 'start' | 'end'
}

export interface AgentSend {
  runId: string
  agentId: AgentId
  mode: AgentMode
  prompt: string
  /** The first run in a thread: read the notebook, then ask or wait. */
  opening: boolean
  /** Earlier turns, newest last. */
  history: Array<{ prompt: string; answer: string; agentId: AgentId }>
  /** The cell the person is pointing at. */
  cellId: string | null
}
