import { create } from 'zustand'
import type { TundraEvent } from '@shared/contracts/events'
import type {
  DiscoveredCLI,
  InputRequestEvent,
  KernelStatus,
  McpServerStatus,
  NotebookCell,
  NotebookDocument,
  PythonEnvironment,
  SessionSummary,
  SystemTelemetry,
  UvBootstrapStatus
} from '@shared/types'
import { applyPatch, type DocumentUpdate } from '@shared/doc-patch'
import { shareCells } from '@renderer/lib/share-cells'
import { duration } from '@renderer/lib/format'
import { useUiStore } from './ui-store'
import { useDisciplineStore } from './discipline-store'
import { diedOfMemory } from '@renderer/lib/run-health'
import { clearRuntime, recordRuntime, useRuntimeStore } from './runtime-store'

export interface Notice {
  id: number
  text: string
  action?: { label: string; run: () => void }
}

interface NotebookStore {
  doc: NotebookDocument | null
  cellsById: Map<string, NotebookCell>
  sessions: SessionSummary[]
  envs: PythonEnvironment[]
  uv: UvBootstrapStatus
  mcp: McpServerStatus
  telemetry: Record<string, SystemTelemetry>
  inputRequests: Record<string, InputRequestEvent>
  notices: Notice[]
  /** Bumped when a run finishes, for panels that read kernel memory. */
  runCount: number
  /** Agents found on this machine; null until looked for. */
  clis: DiscoveredCLI[] | null
  scanClis: () => Promise<void>
  setDoc: (doc: NotebookDocument) => void
  notify: (text: string, action?: Notice['action']) => void
  /** Good news: it leaves by itself. Problems stay until they are read. */
  inform: (text: string, action?: Notice['action']) => void
  dismiss: (id: number) => void
  clearInput: (sessionId: string) => void
}

let noticeId = 0

export const useNotebookStore = create<NotebookStore>((set, get) => ({
  doc: null,
  cellsById: new Map(),
  sessions: [],
  envs: [],
  uv: { ready: false, uvPath: null, stage: 'checking', message: 'Starting' },
  mcp: { running: false, url: null, port: null, connectedClients: 0 },
  telemetry: {},
  inputRequests: {},
  notices: [],
  runCount: 0,
  clis: null,
  scanClis: async () => {
    set({ clis: null })
    const found = await window.tundra.discoverClis().catch(() => [])
    set({ clis: found.filter((c) => c.available) })
  },
  setDoc: (next) =>
    set((s) => {
      // A slow full copy must not undo newer patches
      if (s.doc?.id === next.id && (s.doc.revision ?? 0) > (next.revision ?? 0)) return s
      const cells = shareCells(s.doc?.cells ?? [], next.cells)
      return { doc: { ...next, cells }, cellsById: new Map(cells.map((c) => [c.id, c])) }
    }),
  inform: (text, action) => {
    get().notify(text, action)
    const id = noticeId
    setTimeout(() => get().dismiss(id), 6000)
  },
  notify: (text, action) =>
    set((s) => ({
      notices: [...s.notices.filter((n) => n.text !== text), { id: ++noticeId, text, action }].slice(-3)
    })),
  dismiss: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
  clearInput: (sessionId) =>
    set((s) => {
      if (!s.inputRequests[sessionId]) return s
      const { [sessionId]: _, ...rest } = s.inputRequests
      return { inputRequests: rest }
    })
}))

/** An untouched untitled session is a stand-in, never shown as a notebook. */
export function isPlaceholder(s: SessionSummary | undefined): boolean {
  return !s || (s.filePath === null && !s.dirty)
}

export function activeSession(): SessionSummary | undefined {
  return useNotebookStore.getState().sessions.find((s) => s.isActive)
}

export function useActiveSession(): SessionSummary | undefined {
  return useNotebookStore((s) => s.sessions.find((x) => x.isActive))
}

/** For cells: the whole session object changes whenever anything about it does. */
export function useActiveSessionId(): string | undefined {
  return useNotebookStore((s) => s.sessions.find((x) => x.isActive)?.sessionId)
}

export function useKernelStatus(): KernelStatus {
  return useNotebookStore((s) => s.sessions.find((x) => x.isActive)?.kernelStatus ?? 'disconnected')
}

/** Panels read the kernel after a run; many short runs are one occasion. */
let bump: ReturnType<typeof setTimeout> | undefined
function bumpRuns(): void {
  bump ??= setTimeout(() => {
    bump = undefined
    useNotebookStore.setState((s) => ({ runCount: s.runCount + 1 }))
  }, 60)
}

const WORTH_SAYING_MS = 20_000

/** Tell people about endings they cannot see. */
function announce(sessionId: string, cellId: string | null, status: string, ms: number): void {
  const { sessions, doc, inform, notify } = useNotebookStore.getState()
  const session = sessions.find((s) => s.sessionId === sessionId)
  if (!session || !cellId) return
  const name = session.name.replace(/\.ipynb$/, '')
  const number = session.isActive ? (doc?.cells.findIndex((c) => c.id === cellId) ?? -1) + 1 : 0
  const what = `${number ? `Cell ${number}` : 'A cell'} in ${name} ${status === 'ok' ? 'finished' : status === 'error' ? 'failed' : 'stopped'}`
  if (!document.hasFocus() && ms >= WORTH_SAYING_MS && status !== 'abort') {
    try {
      new Notification(what, { body: `After ${duration(ms)}.` }).onclick = () => window.focus()
    } catch {
      // No notifications on this system
    }
  }
  if (status !== 'error') return
  if (!session.isActive) {
    notify(`${what}.`, { label: 'Open', run: () => void window.tundra.switchSession(sessionId) })
    return
  }
  const el = document.getElementById(`cell-${cellId}`)
  const page = el?.closest('.page')?.getBoundingClientRect()
  const box = el?.getBoundingClientRect()
  const seen = Boolean(page && box && box.bottom > page.top + 20 && box.top < page.bottom - 20)
  if (number && !seen) inform(`Cell ${number} failed.`, { label: 'Show', run: () => useUiStore.getState().select(cellId) })
}

function applyEvent(event: TundraEvent): void {
  const { setState, getState } = useNotebookStore
  switch (event.type) {
    case 'kernel_telemetry':
      setState((s) => ({ telemetry: { ...s.telemetry, [event.sessionId]: event.telemetry } }))
      recordRuntime(event.sessionId, event.telemetry)
      break
    case 'kernel_input_request':
      setState((s) => ({
        inputRequests: { ...s.inputRequests, [event.sessionId]: event.request }
      }))
      break
    case 'execution_completed':
      getState().clearInput(event.sessionId)
      announce(event.sessionId, event.cellId ?? null, event.status, event.durationMs ?? 0)
      bumpRuns()
      break
    case 'kernel_restarted':
      setState((s) => ({ runCount: s.runCount + 1 }))
      clearRuntime(event.sessionId)
      break
    case 'kernel_died':
      setState((s) => ({ runCount: s.runCount + 1 }))
      getState().notify(`The kernel stopped. ${event.reason}${diedOfMemory(useRuntimeStore.getState().samples[event.sessionId] ?? [])}`, {
        label: 'Restart',
        // The notice may be about a notebook that is not in front any more
        run: () =>
          void window.tundra
            .switchSession(event.sessionId)
            .then(({ pythonPath }) => (pythonPath ? window.tundra.startKernel(pythonPath) : undefined))
            .catch((err) => getState().notify(String(err)))
      })
      break
    default:
      break
  }
}

async function refreshEnvs(): Promise<void> {
  const id = useNotebookStore.getState().doc?.id
  const envs = await window.tundra.discoverEnvs()
  if (useNotebookStore.getState().doc?.id === id) useNotebookStore.setState({ envs })
}

/** Subscribes first, then loads, so nothing that happens in between is lost. */
export function connect(): () => void {
  const { setState, getState } = useNotebookStore
  const setSnapshot = useDisciplineStore.getState().setSnapshot
  const api = window.tundra

  const applySessions = (sessions: SessionSummary[]): void => {
    setState({ sessions })
    for (const s of sessions) {
      if (s.kernelStatus === 'dead' || s.kernelStatus === 'disconnected') {
        getState().clearInput(s.sessionId)
      }
    }
  }

  let lastPlace = ''
  const applyUpdate = (update: DocumentUpdate): void => {
    const { doc, setDoc } = getState()
    if ('full' in update) return setDoc(update.full)
    const next = applyPatch(doc, update.patch)
    if (next) setState({ doc: next, cellsById: new Map(next.cells.map((c) => [c.id, c])) })
    else {
      // A slow answer must not replace a notebook opened meanwhile
      const wanted = doc?.id
      void api.getNotebook().then((full) => {
        const now = getState().doc?.id
        if (now === wanted || full.id === now) setDoc(full)
      })
    }
  }
  // Environments depend on the notebook's folder
  const offPlace = useNotebookStore.subscribe(({ doc, uv }) => {
    const place = `${doc?.id}\n${doc?.filePath}`
    if (place === lastPlace || !doc?.filePath || !uv.ready) return
    lastPlace = place
    void refreshEnvs()
  })

  let wasReady = false
  const offs = [
    offPlace,
    api.onNotebookUpdated(applyUpdate),
    api.onSessionsUpdated(applySessions),
    api.onTundraEvent(applyEvent),
    api.onDisciplineUpdated(setSnapshot),
    api.onTabStates((tabs) => useDisciplineStore.setState({ tabs })),
    api.onMcpStatus((mcp) => setState({ mcp })),
    api.onUvStatus((uv) => {
      setState({ uv })
      if (uv.ready && !wasReady) void refreshEnvs()
      wasReady = uv.ready
    })
  ]

  void (async () => {
    const [doc, sessions, uv, mcp, snapshot, tabs] = await Promise.all([
      api.getNotebook(),
      api.listSessions(),
      api.getUvStatus(),
      api.getMcpStatus(),
      api.getDiscipline(),
      api.getTabStates()
    ])
    if (!getState().doc) getState().setDoc(doc)
    if (!getState().sessions.length) applySessions(sessions)
    if (!useDisciplineStore.getState().snapshot) setSnapshot(snapshot)
    useDisciplineStore.setState((s) => ({ tabs: { ...tabs, ...s.tabs } }))
    void getState().scanClis()
    setState((s) => ({ uv: s.uv.stage === 'checking' ? uv : s.uv, mcp }))
    await refreshEnvs()
  })().catch((err) => getState().notify(String(err)))

  return () => offs.forEach((off) => off())
}

export { refreshEnvs }
