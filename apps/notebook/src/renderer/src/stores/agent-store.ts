import { create } from 'zustand'
import type { AgentActivity, AgentCellChange, AgentChange, AgentEvent, AgentId, AgentMode, AgentTurn, ChatInfo, ToolItem, TurnBlock } from '@shared/agent'
import { chosenModel } from '@renderer/lib/agent-models'
import { chatTitle } from '@renderer/lib/chats'
import { foldBlocks, outcomeOf, trimBlocks } from '@renderer/lib/timeline'
import { useNotebookStore } from './notebook-store'
import { useUiStore } from './ui-store'

interface AgentStore {
  /** The open conversation of each notebook. */
  threads: Record<string, AgentTurn[]>
  /** Which saved chat that is, by notebook. */
  chatIds: Record<string, string>
  /** Every saved chat of a notebook, newest first. */
  chats: Record<string, ChatInfo[]>
  loaded: Set<string>
  agentId: AgentId | null
  mode: AgentMode
  withCell: boolean
  running: { runId: string; notebookId: string } | null
  /** What an agent is doing to each cell now; '' is the whole notebook. */
  touching: Record<string, { kind: AgentActivity['kind']; calls: number[]; since: number; who: string | null; sessionId: string }>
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
  newChat: (notebookId: string) => void
  openChat: (notebookId: string, chatId: string) => Promise<void>
  renameChat: (notebookId: string, chatId: string, title: string) => Promise<void>
  deleteChat: (notebookId: string, chatId: string) => Promise<void>
}

const MAX_TURNS = 40
const answerOf = (t: AgentTurn): string => t.blocks.map((b) => (b.kind === 'text' ? b.text : '')).join('\n').trim()

const tell = (what: string) => (err: unknown): void => useNotebookStore.getState().notify(`${what} ${err instanceof Error ? err.message : String(err)}`)

async function refresh(notebookId: string): Promise<void> {
  const list = await window.tundra.agentChats(notebookId)
  useAgentStore.setState((s) => ({ chats: { ...s.chats, [notebookId]: list } }))
}

async function save(notebookId: string): Promise<void> {
  const { threads, chatIds } = useAgentStore.getState()
  const turns = threads[notebookId] ?? []
  const chatId = chatIds[notebookId]
  if (!chatId || !turns.length) return
  const kept = turns.slice(-MAX_TURNS).map((t) => ({ ...t, blocks: trimBlocks(t.blocks, 200, 1200) }))
  // Its name stays, also when its first turns are no longer kept
  const title = useAgentStore.getState().chats[notebookId]?.find((c) => c.id === chatId)?.title ?? chatTitle(turns)
  try {
    await window.tundra.agentSave({ chatId, notebookId, title, agentId: turns.at(-1)!.agentId, turns: kept.length, thread: JSON.stringify(kept) })
    await refresh(notebookId)
  } catch (err) {
    tell('This chat could not be saved.')(err)
  }
}

/** What was running when Tundra closed is not running now. */
const revive = (raw: string): AgentTurn[] => (JSON.parse(raw) as AgentTurn[]).map((t) => (t.status === 'running' ? { ...t, status: 'stopped' as const } : t))

export const useAgentStore = create<AgentStore>((set, get) => ({
  threads: {},
  chatIds: {},
  chats: {},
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
    try {
      await refresh(notebookId)
      const last = get().chats[notebookId]?.[0]
      // A message may have been sent in the meantime
      if (last && !get().chatIds[notebookId]) await get().openChat(notebookId, last.id)
    } catch {
      // Try again next time it is opened
      set((s) => ({ loaded: new Set([...s.loaded].filter((x) => x !== notebookId)) }))
    }
  },
  send: async (agentId, prompt) => {
    const doc = useNotebookStore.getState().doc
    if (!doc || get().running) return
    const before = get().threads[doc.id] ?? []
    const chatId = get().chatIds[doc.id] ?? crypto.randomUUID()
    const runId = `run-${crypto.randomUUID()}`
    const model = chosenModel(agentId)
    // Same agent answered last: carry on in its own session, so it is one conversation and not a new start
    const last = [...before].reverse().find((t) => t.status !== 'error')
    const resume = last && last.agentId === agentId && last.status === 'done' ? (last.sessionId ?? null) : null
    const turn: AgentTurn = { runId, agentId, model: model ?? undefined, mode: get().mode, prompt, blocks: [], status: 'running', startedAt: Date.now() }
    set((s) => ({
      agentId,
      running: { runId, notebookId: doc.id },
      threads: { ...s.threads, [doc.id]: [...before, turn] },
      chatIds: { ...s.chatIds, [doc.id]: chatId }
    }))
    // Quitting in the middle must not lose it
    void save(doc.id)
    try {
      await window.tundra.agentSend({
        runId,
        agentId,
        model,
        mode: get().mode,
        prompt,
        opening: !resume && !before.some((t) => t.agentId === agentId && t.status === 'done'),
        resume,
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
  newChat: (notebookId) => {
    if (get().running?.notebookId === notebookId) return
    set((s) => ({ threads: { ...s.threads, [notebookId]: [] }, chatIds: { ...s.chatIds, [notebookId]: crypto.randomUUID() } }))
  },
  openChat: async (notebookId, chatId) => {
    const before = get().chatIds[notebookId]
    if (before === chatId || get().running?.notebookId === notebookId) return
    try {
      const raw = await window.tundra.agentLoad(chatId)
      // The person may have gone elsewhere, or sent something, while it was read
      if (get().chatIds[notebookId] !== before || get().running?.notebookId === notebookId) return
      const turns = raw ? revive(raw) : []
      set((s) => ({ threads: { ...s.threads, [notebookId]: turns }, chatIds: { ...s.chatIds, [notebookId]: chatId }, agentId: turns.at(-1)?.agentId ?? s.agentId }))
    } catch (err) {
      tell('That chat could not be opened.')(err)
    }
  },
  renameChat: async (notebookId, chatId, title) => {
    try {
      await window.tundra.agentRenameChat(chatId, title)
      await refresh(notebookId)
    } catch (err) {
      tell('That chat could not be renamed.')(err)
    }
  },
  deleteChat: async (notebookId, chatId) => {
    const open = get().chatIds[notebookId] === chatId
    if (open && get().running?.notebookId === notebookId) return
    try {
      await window.tundra.agentDeleteChat(chatId)
      if (open) get().newChat(notebookId)
      await refresh(notebookId)
    } catch (err) {
      tell('That chat could not be deleted.')(err)
    }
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

/** The agent's own text of each cell it changed: Undo only puts back what is still the agent's. */
const agentText = new Map<string, string>()

function onChange(change: AgentChange): void {
  useAgentStore.setState((s) => {
    const baselines = new Map(s.baselines)
    for (const c of change.changes) {
      const key = baseKey(change.notebookId, c.cellId)
      // A change of type alone leaves the text as it was: nothing to show or undo
      if (c.kind === 'changed' && c.before === c.after) continue
      if (c.kind === 'changed' && !baselines.has(key)) baselines.set(key, c.before)
      else if (c.kind === 'added') baselines.set(key, null)
      else if (c.kind === 'removed') baselines.delete(key)
      if (c.kind === 'removed') agentText.delete(key)
      else agentText.set(key, c.after)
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
  const key = baseKey(useNotebookStore.getState().doc?.id ?? '', cellId)
  const before = useAgentStore.getState().baselines.get(key)
  if (before === undefined) return
  // Changed since the agent's edit: putting back the old text would throw that work away
  const now = useNotebookStore.getState().cellsById.get(cellId)?.source
  const theirs = agentText.get(key)
  if (theirs !== undefined && now !== undefined && now !== theirs) {
    useNotebookStore.getState().notify('This cell changed after the agent edited it, so Undo would replace that work. Its earlier versions are in History.')
    return
  }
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
        if (ev.type === 'session_info' && ev.session_id) next.sessionId = ev.session_id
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
    void save(run.notebookId)
  }
}

/** Long enough to be seen: a read takes a few milliseconds. */
const MIN_SHOWN_MS = 1400

function touch(a: AgentActivity): void {
  const key = a.cellId ?? ''
  if (a.phase === 'start') {
    useAgentStore.setState((s) => {
      const calls = [...(s.touching[key]?.calls ?? []), a.id]
      return { touching: { ...s.touching, [key]: { kind: a.kind, calls, since: Date.now(), who: s.running ? s.agentId : s.terminalAgent, sessionId: a.sessionId } } }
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
