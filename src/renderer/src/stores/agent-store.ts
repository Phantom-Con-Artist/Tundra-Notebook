import { create } from 'zustand'
import type { AgentActivity, AgentCellChange, AgentChange, AgentEvent, AgentId, AgentMode, AgentTurn, ToolItem, TurnBlock } from '@shared/agent'
import { foldBlocks, outcomeOf, trimBlocks } from '@renderer/lib/timeline'
import { useNotebookStore } from './notebook-store'
import { useUiStore } from './ui-store'

interface AgentStore {
  /** Conversations, by notebook. */
  threads: Record<string, AgentTurn[]>
  loaded: Set<string>
  agentId: AgentId | null
  mode: AgentMode
  withCell: boolean
  running: { runId: string; notebookId: string } | null
  /** What an agent is doing to each cell now; '' is the whole notebook. */
  touching: Record<string, { kind: AgentActivity['kind']; calls: number[]; since: number; who: string | null }>
  /** The agent in the terminal, if that is where it runs. */
  terminalAgent: string | null
  follow: boolean
  /** Show what agents changed inside the notebook itself. */
  showDiffs: boolean
  /** Text of each cell before agents touched it, until it is kept or undone. Null: the cell is new. By notebook and cell. */
  baselines: Map<string, string | null>
  load: (notebookId: string) => Promise<void>
  send: (agentId: AgentId, prompt: string) => Promise<void>
  cancel: () => void
  clear: (notebookId: string) => void
}

const MAX_TURNS = 40
const answerOf = (t: AgentTurn): string => t.blocks.map((b) => (b.kind === 'text' ? b.text : '')).join('\n').trim()

function save(notebookId: string): void {
  const turns = useAgentStore.getState().threads[notebookId] ?? []
  const kept = turns.slice(-MAX_TURNS).map((t) => ({ ...t, blocks: trimBlocks(t.blocks, 200, 1200) }))
  void window.tundra.agentSave(notebookId, JSON.stringify(kept)).catch(() => {})
}

export const useAgentStore = create<AgentStore>((set, get) => ({
  threads: {},
  loaded: new Set(),
  agentId: null,
  mode: 'edit',
  withCell: false,
  running: null,
  touching: {},
  terminalAgent: null,
  follow: true,
  showDiffs: true,
  baselines: new Map(),
  load: async (notebookId) => {
    if (get().loaded.has(notebookId)) return
    set((s) => ({ loaded: new Set(s.loaded).add(notebookId) }))
    const raw = await window.tundra.agentLoad(notebookId).catch(() => {
      // Try again next time it is opened
      set((s) => ({ loaded: new Set([...s.loaded].filter((x) => x !== notebookId)) }))
      return null
    })
    if (!raw || get().threads[notebookId]?.length) return
    try {
      const turns = (JSON.parse(raw) as AgentTurn[]).map((t) => (t.status === 'running' ? { ...t, status: 'stopped' as const } : t))
      set((s) => ({ threads: { ...s.threads, [notebookId]: turns } }))
    } catch {
      // An unreadable thread starts over
    }
  },
  send: async (agentId, prompt) => {
    const doc = useNotebookStore.getState().doc
    if (!doc || get().running) return
    const before = get().threads[doc.id] ?? []
    const runId = `run-${crypto.randomUUID()}`
    const turn: AgentTurn = { runId, agentId, mode: get().mode, prompt, blocks: [], status: 'running', startedAt: Date.now() }
    set((s) => ({ agentId, running: { runId, notebookId: doc.id }, threads: { ...s.threads, [doc.id]: [...before, turn] } }))
    try {
      await window.tundra.agentSend({
        runId,
        agentId,
        mode: get().mode,
        prompt,
        opening: !before.some((t) => t.agentId === agentId && t.status === 'done'),
        history: before.filter((t) => t.status !== 'error').slice(-8).map((t) => ({ prompt: t.prompt, answer: answerOf(t).slice(0, 4000), agentId: t.agentId })),
        cellId: get().withCell ? useUiStore.getState().selectedId : null
      })
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      apply({ type: 'error', run_id: runId, agent_id: agentId, message })
      apply({ type: 'finished', run_id: runId, agent_id: agentId, exit_code: -1, final_text: '', cancelled: false })
    }
  },
  cancel: () => {
    const run = get().running
    if (run) void window.tundra.agentCancel(run.runId)
  },
  clear: (notebookId) => {
    if (get().running?.notebookId === notebookId) return
    set((s) => ({ threads: { ...s.threads, [notebookId]: [] } }))
    save(notebookId)
  }
}))

/** Changes seen before the agent's own log mentions the call that made them. */
let unclaimed: AgentChange[] = []
const sameTool = (item: ToolItem, tool: string): boolean => item.name.endsWith(tool) || Boolean(item.input?.includes(tool))

/** Put a change on the newest call that could have made it. */
function claim(blocks: TurnBlock[], change: AgentChange): TurnBlock[] | null {
  for (let b = blocks.length - 1; b >= 0; b--) {
    const block = blocks[b]
    if (block.kind !== 'work') continue
    for (let i = block.items.length - 1; i >= 0; i--) {
      const item = block.items[i]
      if (item.kind !== 'tool' || item.changes || !sameTool(item, change.tool)) continue
      const items = block.items.map((x, n) => (n === i ? { ...item, changes: change.changes } : x))
      return blocks.map((x, n) => (n === b ? { kind: 'work', items } : x))
    }
  }
  return null
}

/** Some agents never report a call by name; its change still gets a row. */
function ownRow(blocks: TurnBlock[], change: AgentChange, agentId: string, at: number): TurnBlock[] {
  const item: ToolItem = { kind: 'tool', id: `change-${at}-${Math.random().toString(36).slice(2, 7)}`, agentId, name: change.tool, status: 'done', startedAt: at, endedAt: at, changes: change.changes }
  const last = blocks.at(-1)
  return last?.kind === 'work' ? [...blocks.slice(0, -1), { kind: 'work', items: [...last.items, item] }] : [...blocks, { kind: 'work', items: [item] }]
}

function onChange(change: AgentChange): void {
  useAgentStore.setState((s) => {
    const baselines = new Map(s.baselines)
    for (const c of change.changes) {
      const key = baseKey(change.notebookId, c.cellId)
      if (c.kind === 'changed' && !baselines.has(key)) baselines.set(key, c.before)
      else if (c.kind === 'added') baselines.set(key, null)
      else if (c.kind === 'removed') baselines.delete(key)
    }
    return { baselines }
  })
  if (useAgentStore.getState().running?.notebookId === change.notebookId) {
    unclaimed.push(change)
    claimAll()
  }
}

function claimAll(last = false): void {
  const run = useAgentStore.getState().running
  if (!run || !unclaimed.length) return
  useAgentStore.setState((s) => ({
    threads: {
      ...s.threads,
      [run.notebookId]: (s.threads[run.notebookId] ?? []).map((t) => {
        if (t.runId !== run.runId) return t
        let blocks = t.blocks
        unclaimed = unclaimed.filter((change) => {
          const next = claim(blocks, change) ?? (last ? ownRow(blocks, change, t.agentId, Date.now()) : null)
          if (next) blocks = next
          return !next
        })
        return blocks === t.blocks ? t : { ...t, blocks }
      })
    }
  }))
}

/** Cell ids repeat across copies of a notebook. */
export const baseKey = (notebookId: string, cellId: string): string => `${notebookId}\n${cellId}`

/** Take the agent's text as yours: the diff goes away. */
export function keepChange(cellId?: string): void {
  useAgentStore.setState((s) => {
    const doc = useNotebookStore.getState().doc?.id ?? ''
    const baselines = new Map([...s.baselines].filter(([k]) => (cellId === undefined ? !k.startsWith(baseKey(doc, '')) : k !== baseKey(doc, cellId))))
    return { baselines }
  })
}

/** Put back the text from before agents touched this cell. The agent's text stays in its history. */
export async function undoChange(cellId: string): Promise<void> {
  const before = useAgentStore.getState().baselines.get(baseKey(useNotebookStore.getState().doc?.id ?? '', cellId))
  if (before === undefined) return
  try {
    if (before === null) await window.tundra.deleteCell(cellId)
    else {
      await window.tundra.checkpointCell(cellId)
      await window.tundra.updateCell(cellId, before)
    }
    keepChange(cellId)
  } catch (err) {
    useNotebookStore.getState().notify(String(err))
  }
}

/** Undo one call's change to one cell, only while the cell still holds it. */
export async function undoCellChange(c: AgentCellChange): Promise<boolean> {
  const now = useNotebookStore.getState().cellsById.get(c.cellId)
  try {
    if (c.kind === 'removed') {
      if (now) return false
      await window.tundra.recoverCell(c.cellId)
    } else if (!now || now.source !== c.after) return false
    else if (c.kind === 'added') await window.tundra.deleteCell(c.cellId)
    else {
      await window.tundra.checkpointCell(c.cellId)
      await window.tundra.updateCell(c.cellId, c.before)
    }
    const base = useAgentStore.getState().baselines.get(baseKey(useNotebookStore.getState().doc?.id ?? '', c.cellId))
    if (base === null || base === c.before) keepChange(c.cellId)
    return true
  } catch (err) {
    useNotebookStore.getState().notify(String(err))
    return false
  }
}

function apply(ev: AgentEvent): void {
  const run = useAgentStore.getState().running
  if (!run || run.runId !== ev.run_id) return
  const now = Date.now()
  useAgentStore.setState((s) => ({
    threads: {
      ...s.threads,
      [run.notebookId]: (s.threads[run.notebookId] ?? []).map((t) => {
        if (t.runId !== ev.run_id) return t
        const next: AgentTurn = { ...t, blocks: foldBlocks(t.blocks, ev, now) }
        if (ev.type === 'session_info' && ev.model) next.model = ev.model
        if (ev.type === 'usage') {
          const u = t.usage
          next.usage = {
            input_tokens: ev.input_tokens + (u?.input_tokens ?? 0),
            output_tokens: ev.output_tokens + (u?.output_tokens ?? 0),
            cache_read_tokens: ev.cache_read_tokens + (u?.cache_read_tokens ?? 0),
            cache_write_tokens: ev.cache_write_tokens + (u?.cache_write_tokens ?? 0),
            cost_usd: ev.cost_usd === null && !u?.cost_usd ? null : (ev.cost_usd ?? 0) + (u?.cost_usd ?? 0)
          }
        }
        if (ev.type === 'error') next.status = 'error'
        if (ev.type === 'finished') {
          next.status = outcomeOf(t.status, ev)
          next.finishedAt = now
        }
        return next
      })
    }
  }))
  claimAll(ev.type === 'finished')
  if (ev.type === 'finished') {
    unclaimed = []
    useAgentStore.setState({ running: null })
    save(run.notebookId)
  }
}

/** Long enough to be seen: a read takes a few milliseconds. */
const MIN_SHOWN_MS = 1400

function touch(a: AgentActivity): void {
  const key = a.cellId ?? ''
  if (a.phase === 'start') {
    useAgentStore.setState((s) => {
      const calls = [...(s.touching[key]?.calls ?? []), a.id]
      return { touching: { ...s.touching, [key]: { kind: a.kind, calls, since: Date.now(), who: s.running ? s.agentId : s.terminalAgent } } }
    })
    const ui = useUiStore.getState()
    // Follow the work, but never pull the page from under someone who is typing
    if (a.cellId && useAgentStore.getState().follow && ui.mode !== 'edit') {
      requestAnimationFrame(() => document.getElementById(`cell-${a.cellId}`)?.scrollIntoView({ block: 'nearest' }))
    }
    return
  }
  // One call may have touched two keys: the place it aimed at and the cell it made
  for (const [k, t] of Object.entries(useAgentStore.getState().touching)) {
    if (!t.calls.includes(a.id)) continue
    setTimeout(() => {
      useAgentStore.setState((s) => {
        const now = s.touching[k]
        if (!now) return s
        const calls = now.calls.filter((c) => c !== a.id)
        const { [k]: _, ...rest } = s.touching
        return { touching: calls.length ? { ...rest, [k]: { ...now, calls } } : rest }
      })
    }, Math.max(0, MIN_SHOWN_MS - (Date.now() - t.since)))
  }
}

export function connectAgents(): () => void {
  const offs = [window.tundra.onAgentEvent(apply), window.tundra.onAgentActivity(touch), window.tundra.onAgentChange(onChange)]
  return () => offs.forEach((off) => off())
}
