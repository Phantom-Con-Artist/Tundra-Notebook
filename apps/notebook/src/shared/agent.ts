import type { CellType } from './types'

/** Agent runs, as the interface sees them. The event shapes come from Odrie's engine. */
export type AgentId = 'antigravity' | 'claude' | 'codex' | 'muse' | 'opencode' | 'grok'

/** `ask` can read the notebook; `edit` can change and run it. */
export type AgentMode = 'ask' | 'edit'

/** A model's name goes to a program's command line, so it can be neither an option nor two words. */
export const MODEL_ID = /^[A-Za-z0-9][\w.:/@+[\]-]{0,127}$/

export interface AgentModel {
  id: string
  name: string
}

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
  /** The agent's own session, to carry on in the next turn. */
  sessionId?: string
  startedAt: number
  finishedAt?: number
  usage?: UsageFields
}

/** A saved conversation, without its turns. */
export interface ChatInfo {
  id: string
  title: string
  /** Who answered last. */
  agentId: AgentId
  turns: number
  updatedAt: string
}

export interface ChatSave {
  chatId: string
  notebookId: string
  title: string
  agentId: AgentId
  turns: number
  thread: string
}

/** A chat is called by the first thing asked in it. */
export function titleOfChat(turns: Array<{ prompt: string }>): string {
  const first = turns.find((t) => t.prompt.trim())?.prompt.trim().replace(/\s+/g, ' ') ?? 'Read the notebook'
  return first.length <= 80 ? first : `${first.slice(0, 79)}…`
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
  /** Null: the agent's own default. */
  model: string | null
  mode: AgentMode
  prompt: string
  /** The first run in a thread: read the notebook, then ask or wait. */
  opening: boolean
  /** Earlier turns, newest last. */
  history: Array<{ prompt: string; answer: string; agentId: AgentId }>
  /** The cell the person is pointing at. */
  cellId: string | null
  /** The agent's own session from its last turn here. Then it already knows the history. */
  resume?: string | null
}
